import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { db, getProject, getProjectProfile, upsertProjectProfile, audit, Task } from './db.js';
import { ask } from './llm.js';
import { fetchRecentPayments } from './toyyibpay.js';
import { renderTikTokVideo } from './video.js';
import { captureAndAnalyzeApp } from './captureApp.js';
import { publishToTikTok } from './publishers/tiktok.js';
import { NonRetryableError } from './errors.js';

export type Outcome = {
  result: Record<string, any>;
  assetId?: string;
  approval?: { kind: 'onboarding' | 'content' | 'storyboard' | 'video'; summary: string };
};

const SYSTEM_MS =
  'Anda ialah ahli pasukan pemasaran di Malaysia. WAJIB jawab dalam Bahasa Malaysia tulen yang santai, jelas dan semula jadi (JANGAN guna perkataan Indonesia seperti "bikin", "banget", "kamu", "nggak", atau bahasa Inggeris penuh). Jangan reka angka, harga, atau dakwaan yang tidak ada dalam bahan yang diberikan.';

const MAX_HTML_BYTES = 2 * 1024 * 1024; // 2 MB

function assertSafePublicHttpsUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new NonRetryableError(`URL tidak sah: ${raw}`);
  }
  if (parsed.protocol !== 'https:') {
    throw new NonRetryableError(`Hanya URL https:// dibenarkan: ${raw}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    host === '::1' ||
    host === '0.0.0.0'
  ) {
    throw new NonRetryableError(`Akses ke alamat dalaman disekat (SSRF guard): ${host}`);
  }
  return parsed.toString();
}

async function safeFetchPageText(url: string): Promise<string> {
  const safeUrl = assertSafePublicHttpsUrl(url);
  const res = await fetch(safeUrl, {
    redirect: 'follow',
    signal: AbortSignal.timeout(10_000),
    headers: { 'User-Agent': 'HabAgentBot/1.0 (+https://vercel.app)' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);

  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_HTML_BYTES) {
      await reader.cancel();
      break;
    }
    chunks.push(value);
  }

  const html = Buffer.concat(chunks).toString('utf8');
  return html
    .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 6000);
}

// Agent Penyemak Dakwaan (Fasa 2): semak harga, jaminan, & ciri terhadap profil sahih
async function runClaimCheck(projectId: string, draft: string, profileText: string): Promise<string[]> {
  const check = await ask({
    projectId,
    agent: 'penyemak-dakwaan',
    system:
      'Anda ialah penyemak pematuhan kandungan. Bandingkan draf pemasaran dengan profil produk sahih. Senaraikan HANYA dakwaan berisiko (harga tidak sah, jaminan keterlaluan, ciri tiada dalam profil). Jika selamat sepenuhnya, balas tepat: TIADA_AMARAN',
    user: `PROFIL PRODUK SAHIH:\n${profileText.slice(0, 2000)}\n\nDRAF KANDUNGAN:\n${draft.slice(0, 2000)}`,
    maxTokens: 400,
  });

  if (check.includes('TIADA_AMARAN')) return [];
  return check
    .split('\n')
    .map((l) => l.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter(Boolean)
    .slice(0, 5);
}

async function onboard(t: Task): Promise<Outcome> {
  const p = await getProject(t.project_id);
  let page = '';
  try {
    page = await safeFetchPageText(p.url);
    if (!page) page = '(halaman kosong atau dirender sepenuhnya di pelayar)';
  } catch (err) {
    if (err instanceof NonRetryableError) throw err;
    page = '(halaman tidak dapat dibaca)';
  }

  const text = await ask({
    projectId: p.id,
    agent: 'penyelidik',
    system: SYSTEM_MS,
    user: `Analisis app "${p.name}" (${p.url}) dari teks halaman berikut:\n${page}\n\nKeluarkan:\n1) Ringkasan produk (3 ayat)\n2) Pelanggan sasaran\n3) 10 idea video pendek TikTok\n4) 5 strategi promosi`,
    maxTokens: 2000,
  });

  await upsertProjectProfile(p.id, text);

  return {
    result: { profile: text },
    approval: { kind: 'onboarding', summary: `Profil & idea untuk ${p.name}\n\n${text.slice(0, 2500)}` },
  };
}

// Semak semula URL web aplikasi secara berkala (esan ciri baharu / pelan langganan / harga)
// Hanya panggil AI untuk kemas kini profil jika kandungan laman web benar-benar berubah (jimat token)
async function siteSync(t: Task): Promise<Outcome> {
  const p = await getProject(t.project_id);
  const existing = await getProjectProfile(p.id);
  let page = '';
  try {
    page = await safeFetchPageText(p.url);
    if (!page) page = '(halaman kosong atau dirender sepenuhnya di pelayar)';
  } catch (err) {
    if (err instanceof NonRetryableError) throw err;
    page = '(halaman tidak dapat dibaca)';
  }

  const pageHash = crypto.createHash('sha256').update(page).digest('hex').slice(0, 16);
  const prevHash = existing?.verified_facts?.page_hash;

  if (prevHash && prevHash === pageHash && existing?.raw_profile) {
    return {
      result: {
        changed: false,
        synced_url: p.url,
        message: 'Tiada perubahan dikesan pada laman web — profil sedia ada dikekalkan.',
      },
    };
  }

  const updatedProfile = await ask({
    projectId: p.id,
    agent: 'penyelidik',
    system: SYSTEM_MS,
    user: `Kemas kini profil produk untuk "${p.name}" (${p.url}) berdasarkan kandungan laman web TERKINI di bawah.\n\nTumpukan perhatian khusus jika ada perubahan ciri baharu, harga, atau pelan pembayaran/langganan bulanan yang baru ditambah.\n\nPROFIL LAMA:\n${(existing?.raw_profile ?? '(tiada)').slice(0, 1500)}\n\nTEKS WEB TERKINI:\n${page}\n\nKeluarkan profil terkini yang ringkas dan tepat (ringkasan produk, ciri utama, status pembayaran/harga jika dinyatakan di laman web, dan pelanggan sasaran).`,
    maxTokens: 1500,
  });

  await db.from('project_profiles').upsert({
    project_id: p.id,
    raw_profile: updatedProfile,
    verified_facts: { ...(existing?.verified_facts ?? {}), page_hash: pageHash, last_checked: new Date().toISOString() },
    updated_at: new Date().toISOString(),
  });
  await audit('worker', 'site_sync_updated', p.id, { url: p.url, changed: true, page_hash: pageHash });

  return {
    result: { changed: true, profile: updatedProfile, synced_url: p.url },
  };
}

async function research(t: Task): Promise<Outcome> {
  const p = await getProject(t.project_id);
  const profile = await getProjectProfile(p.id);
  const context = profile?.raw_profile
    ? `\n\nProfil produk sedia ada:\n${profile.raw_profile.slice(0, 2000)}`
    : '';

  const text = await ask({
    projectId: p.id,
    agent: 'penyelidik',
    system: SYSTEM_MS,
    user: `Untuk app "${p.name}" (${p.url}), senaraikan 10 kata kunci carian dan 3 jenis kumpulan komuniti tempat pelanggan sasaran berkumpul. Jawab ringkas.${context}`,
    maxTokens: 800,
  });
  return { result: { research: text } };
}

async function content(t: Task): Promise<Outcome> {
  const p = await getProject(t.project_id);
  const profile = await getProjectProfile(p.id);
  const profileText = profile?.raw_profile ?? '';
  const context = profileText
    ? `\n\nRujuk profil produk ini sahaja (jangan reka fakta di luar profil):\n${profileText.slice(0, 2500)}`
    : '';

  const platforms = (p.target_platforms?.length ? p.target_platforms : ['tiktok']).join(', ');

  // Baca draf/sebab yang pernah DITOLAK oleh pemilik supaya AI tidak mengulang ayat yang sama
  const { data: rejectedRows } = await db
    .from('approvals')
    .select('summary, rejection_reason')
    .eq('project_id', p.id)
    .eq('kind', 'content')
    .eq('decision', 'rejected')
    .order('decided_at', { ascending: false })
    .limit(5);

  const avoidContext = rejectedRows?.length
    ? `\n\nPENTING — ELAKKAN MENGULANG AYAT ATAU SUDUT YANG PERNAH DITOLAK PEMILIK INI:\n${rejectedRows
        .map(
          (r, i) =>
            `${i + 1}) Sebab ditolak: ${r.rejection_reason || 'Tidak sesuai'}\n   Contoh ditolak: ${String(r.summary || '').slice(0, 300)}`
        )
        .join('\n')}`
    : '';

  const draft = await ask({
    projectId: p.id,
    agent: 'penulis-kandungan',
    system: SYSTEM_MS,
    user: `Tulis dalam format jelas:\nCAPTION:\n(1 caption menarik untuk ${platforms} dengan ajakan bertindak "Klik pautan di bio" atau layari ${p.url})\n\nSKRIP_VIDEO:\n(1 skrip suara latar 15-20 saat yang segar dan berbeza untuk video pendek TikTok "${p.name}").\n\nElakkan dakwaan harga atau ciri yang tidak disahkan.${context}${avoidContext}`,
    maxTokens: 1200,
  });

  // Jalankan Agent Penyemak Dakwaan (Fasa 2)
  const warnings = profileText ? await runClaimCheck(p.id, draft, profileText) : [];

  const captionMatch = draft.match(/CAPTION:\s*([\s\S]*?)(?=SKRIP_VIDEO:|$)/i);
  const scriptMatch = draft.match(/SKRIP_VIDEO:\s*([\s\S]*)$/i);
  const caption = (captionMatch?.[1] ?? draft).trim();
  const script = (scriptMatch?.[1] ?? draft).trim();

  // Simpan dalam content_assets supaya video_gen & publish boleh menggunakannya
  const { data: asset } = await db
    .from('content_assets')
    .insert({
      project_id: p.id,
      task_id: t.id,
      platform: p.target_platforms?.[0] ?? 'tiktok',
      caption,
      script,
      claim_warnings: warnings,
      status: 'draft',
    })
    .select('id')
    .single();

  const warningHeader = warnings.length
    ? `⚠️ AMARAN PENYEMAK DAKWAAN:\n${warnings.map((w) => `- ${w}`).join('\n')}\n\n`
    : '✅ Semakan dakwaan: Tiada amaran.\n\n';

  return {
    result: { draft, caption, script, warnings, asset_id: asset?.id ?? null },
    assetId: asset?.id,
    approval: {
      kind: 'content',
      summary: `${warningHeader}Draf (${platforms}): ${p.name}\n\n${draft.slice(0, 2400)}`,
    },
  };
}

// PC Studio: Ambil gambar skrin dalam app + analisis visual mendalam + idea cerita + minta kelulusan sebelum jadi video
async function captureApp(t: Task): Promise<Outcome> {
  const p = await getProject(t.project_id);
  const characterStyle: 'human' | 'cat' = t.payload?.character_style === 'cat' ? 'cat' : 'human';
  const captured = await captureAndAnalyzeApp(p, characterStyle);
  await audit('worker', 'app_captured_storyboard', p.id, {
    scenes_count: captured.scenes.length,
    character_style: characterStyle,
    url: p.url,
  });

  const sceneLines = captured.scenes
    .map(
      (s, i) =>
        `Babak ${i + 1} (${s.title}):\n- Skrip BM: ${s.narration_ms}\n- Prompt: ${s.visual_prompt}\n- Gambar: ${s.image_url}`
    )
    .join('\n\n');

  return {
    result: {
      deep_summary: captured.deep_summary,
      creative_idea: captured.creative_idea,
      scenes_count: captured.scenes.length,
      scenes: captured.scenes,
      captured_at: captured.captured_at,
    },
    approval: {
      kind: 'storyboard',
      summary: `IDEA CERITA VIDEO 16s · 2 BABAK (${p.name}):\n${captured.creative_idea}\n\nANALISIS PRODUK:\n${captured.deep_summary}\n\nSUSUNAN 2 BABAK:\n${sceneLines}`,
    },
  };
}

// Kajian & Penyelidikan Kapsyen Organik + Hashtag Algoritma FYP Luas (1-2 Perniagaan Sahaja + 6-7 Popular/Hiburan!)
async function researchViralPostPack(
  p: { id: string; name: string; url: string },
  script: string,
  isCatVideo = false
): Promise<string> {
  const catHint = isCatVideo
    ? 'VIDEO INI MENAMPILKAN WATAK KUCING LUCU REALISTIK (OYEN / KUCING RUMAH MALAYSIA)! Wajib guna hashtag komuniti kucing & hiburan jutaan tontonan seperti #oyen #kucinglucu #kucingmalaysia #catsoftiktok #lawakmalaysia #hiburanmalaysia #kelakar supaya algoritma TikTok hantar video ini ke jutaan penonton hiburan/kucing — BUKAN kolam iklan kecil!'
    : 'VIDEO INI MENAMPILKAN CERITA HARIAN / POV REALISTIK MALAYSIA! Wajib guna hashtag hiburan, POV & gaya hidup jutaan tontonan seperti #hiburanmalaysia #kelakar #povmalaysia #realitihidup #ceritaviral #malaysiatrending #lawakmalaysia supaya algoritma TikTok hantar video ini ke kolam penonton umum yang luas!';

  try {
    const raw = await ask({
      projectId: p.id,
      agent: 'pakar-viral',
      system: SYSTEM_MS,
      user: `Anda ialah pakar algoritma FYP TikTok Malaysia yang tahu cara MEMECAH SEKATAN 100 TONTONAN secara organik & 100% patuh Garis Panduan Komuniti TikTok.
Kaji skrip video bagi projek "${p.name}" di bawah, kemudian hasilkan PAKEJ POS supaya algoritma TikTok mengklasifikasikan video ini sebagai **HIBURAN / CERITA ORGANIK** (bukan iklan bisnes!) dan membuka capaian tontonan yang jauh lebih luas:

${catHint}

SKRIP VIDEO:
${script.slice(0, 800)}

PERATURAN WAJIB PECAH SEKATAN ALGORITMA TIKTOK:
- DILARANG KERAS meletakkan URL (https://..., .online, .com) dalam kapsyen!
- DILARANG KERAS guna bahasa iklan keras / FOMO / scam ("senang buat duit", "untung lumayan", "cepat klik link di bio", "sebelum menyesal", "mata lebam", "terkedek-kedek")!
- DILARANG ulang senarai hashtag bisnes tepu (#usahawanmalaysia #peniagamalaysia #tipniaga #bisnesmalaysia #usahawankecil) sekaligus kerana ia buat algoritma TikTok mengurung video dalam kolam iklan <100 views!

ARAHAN WAJIB:
1. "psycho_caption": Tulis kapsyen SANGAT PENDEK (1–2 baris santai & lucu) dalam 100% BAHASA MALAYSIA TULEN gaya kawan sembang + akhiri dengan 1 SOALAN MUDAH JAWAB 1 PERKATAAN untuk pancing komen pantas (contoh: "Korang pernah kena macam ni ke? Jawab YA atau TIDAK kat komen! 😂"). 0% bunyi iklan!
2. "viral_score": Skor kajian potensi tontonan luas daripada 1 hingga 10 (nombor bulat 1-10).
3. "review_note": Ulasan ringkas 1-2 ayat Bahasa Malaysia kenapa nisbah hashtag hiburan luas + soalan komen ini membantu algoritma membuka tontonan lebih besar.
4. "hashtags_business": **HANYA 1 atau 2 hashtag perniagaan/kerja yang santai sahaja** (maksimum 2, contoh: #kisahkedai #kerjaharian atau #rezeki #usahawanmuda — JANGAN lebih dari 2!).
5. "hashtags_general": **TEPAT 6 hingga 7 hashtag POPULAR / HIBURAN / VIRAL MALAYSIA yang segar & relevan dengan isi video** (untuk kucing: #oyen #kucinglucu #kucingmalaysia #catsoftiktok #lawakmalaysia #hiburanmalaysia #kelakar; untuk cerita umum: #hiburanmalaysia #kelakar #povmalaysia #realitihidup #ceritaviral #malaysiatrending #lawakmalaysia).

Pulangkan HANYA JSON sah tanpa markdown:
{"psycho_caption":"...","viral_score":9,"review_note":"...","hashtags_business":["#..."],"hashtags_general":["#..."]}`,
      maxTokens: 700,
    });

    const cleaned = raw.replace(/```json|```/gi, '').trim();
    const parsed = JSON.parse(cleaned);
    const score = Math.max(1, Math.min(10, Math.round(Number(parsed?.viral_score) || 8)));
    const review = String(parsed?.review_note || 'Nisbah 1-2 tag kerja + 6-7 tag hiburan popular membantu algoritma TikTok buka capaian FYP lebih luas.').trim();
    // Penapis keselamatan automatik: buang sebarang URL https:// atau perkataan sensitif penapis TikTok
    const cap = String(parsed?.psycho_caption || '')
      .replace(/https?:\/\/\S+/gi, '')
      .replace(/\bfzhab\.online\b/gi, '')
      .replace(/\b(mata lebam|senang buat duit|terkedek-kedek|sebelum menyesal|cepat klik)\b/gi, '')
      .replace(/\s{2,}/g, ' ')
      .trim();
    const defaultBiz = isCatVideo ? ['#kerjaharian'] : ['#kisahkedai', '#kerjaharian'];
    const defaultGen = isCatVideo
      ? ['#oyen', '#kucinglucu', '#kucingmalaysia', '#catsoftiktok', '#lawakmalaysia', '#hiburanmalaysia', '#kelakar']
      : ['#hiburanmalaysia', '#kelakar', '#povmalaysia', '#realitihidup', '#ceritaviral', '#malaysiatrending', '#lawakmalaysia'];
    const bizTags: string[] = Array.isArray(parsed?.hashtags_business)
      ? parsed.hashtags_business.map((h: any) => String(h).trim()).filter((h: string) => h.startsWith('#')).slice(0, 2)
      : defaultBiz;
    const genTags: string[] = Array.isArray(parsed?.hashtags_general)
      ? parsed.hashtags_general.map((h: any) => String(h).trim()).filter((h: string) => h.startsWith('#')).slice(0, 7)
      : defaultGen;

    const finalBiz = bizTags.length ? bizTags : defaultBiz;
    const finalGen = genTags.length >= 4 ? genTags : defaultGen;

    if (cap) {
      return `${cap}\n\n${[...finalGen, ...finalBiz].join(' ')}\n\n[SKOR_VIRAL:${score}/10]\n[ULASAN:${review}]\n[TAG_BISNES:${finalBiz.join(' ')}]\n[TAG_CAMPURAN:${finalGen.join(' ')}]`;
    }
  } catch (err) {
    console.warn('Kajian kapsyen viral guna sandaran:', err);
  }

  const fbBiz = isCatVideo ? ['#kerjaharian'] : ['#kisahkedai'];
  const fbGen = isCatVideo
    ? ['#oyen', '#kucinglucu', '#kucingmalaysia', '#catsoftiktok', '#lawakmalaysia', '#hiburanmalaysia', '#kelakar']
    : ['#hiburanmalaysia', '#kelakar', '#povmalaysia', '#realitihidup', '#ceritaviral', '#malaysiatrending', '#lawakmalaysia'];
  const fbCap = isCatVideo
    ? 'Perangai Oyen bila kerja bertimbun memang tak boleh bawa bincang 😂 Kucing korang pun macam ni ke? Jawab YA atau TIDAK kat komen!'
    : 'Siapa kat sini selalu rasa hari macam tak cukup 24 jam? 😂 Jawab YA atau TIDAK kat komen!';

  return `${fbCap}\n\n${[...fbGen, ...fbBiz].join(' ')}\n\n[SKOR_VIRAL:9/10]\n[ULASAN:Nisbah 1 tag santai + 7 tag hiburan popular Malaysia supaya algoritma TikTok hantar video ke kolam penonton luas, bukan kolam iklan kecil.]\n[TAG_BISNES:${fbBiz.join(' ')}]\n[TAG_CAMPURAN:${fbGen.join(' ')}]`;
}

// PC Studio Video (WORKER_ROLE=pc-video): render MP4 1080x1920 di PC & muat naik untuk pratonton
async function videoGen(t: Task): Promise<Outcome> {
  const p = await getProject(t.project_id);
  const assetId = String(t.payload?.asset_id ?? '');
  const customScenes = Array.isArray(t.payload?.custom_scenes) ? t.payload.custom_scenes : undefined;

  let script = String(t.payload?.script ?? '');
  let caption = String(t.payload?.caption ?? '');

  if (assetId) {
    const { data: asset } = await db.from('content_assets').select('*').eq('id', assetId).maybeSingle();
    if (asset) {
      script = asset.script || script;
      caption = asset.caption || caption;
    }
  }
  if (!script && !customScenes?.length) {
    throw new NonRetryableError('Skrip video atau papan cerita kosong — tidak dapat render');
  }

  const finalScript = script || customScenes!.map((s: any) => s.narration_ms).join(' ');
  const combinedVisualText = (customScenes ?? []).map((s: any) => String(s.visual_prompt || '')).join(' ') + ' ' + finalScript;
  const isCatVideo = /\b(cat|cats|tabby|oyen|kucing|feline|kitten)\b/i.test(combinedVisualText);
  const [rendered, researchedCaption] = await Promise.all([
    renderTikTokVideo({
      project: p,
      script: finalScript,
      assetId: assetId || t.id,
      customScenes,
    }),
    researchViralPostPack(p, finalScript, isCatVideo),
  ]);

  caption = researchedCaption || caption;

  if (assetId) {
    await db
      .from('content_assets')
      .update({
        video_url: rendered.publicUrl,
        caption,
        status: 'video_ready',
        updated_at: new Date().toISOString(),
      })
      .eq('id', assetId);
  }

  const previewLine = rendered.publicUrl
    ? `Pratonton video: ${rendered.publicUrl}`
    : `Fail tempatan di PC: ${rendered.localPath} (cipta bucket 'videos' awam di Supabase Storage untuk pratonton terus di dashboard)`;

  return {
    result: { local_path: rendered.localPath, video_url: rendered.publicUrl, asset_id: assetId || null },
    assetId: assetId || undefined,
    approval: {
      kind: 'video',
      summary: `Video TikTok siap untuk ${p.name}\n${previewLine}\n\nCaption:\n${caption.slice(0, 600)}`,
    },
  };
}

async function paymentsCheck(t: Task): Promise<Outcome> {
  const p = await getProject(t.project_id);
  const rows = await fetchRecentPayments(p);
  const total = rows.reduce((s, r) => s + Number(r.amount ?? 0), 0);
  await db.from('payments_snapshot').insert({ project_id: p.id, tx_count: rows.length, total_amount: total });
  return { result: { tx_count: rows.length, total_amount: total } };
}

async function analyze(t: Task): Promise<Outcome> {
  const p = await getProject(t.project_id);
  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const { data: recent } = await db
    .from('tasks')
    .select('kind, status')
    .eq('project_id', p.id)
    .gte('created_at', since);
  const summary = (recent ?? []).reduce<Record<string, number>>((acc, r) => {
    const k = `${r.kind}:${r.status}`;
    acc[k] = (acc[k] ?? 0) + 1;
    return acc;
  }, {});
  return { result: { last_24h: summary } };
}

// PC Studio: Susun video + imej babak + kapsyen yang diluluskan ke dalam folder projek mengikut Hari 1, Hari 2, ...
async function archiveDay(t: Task): Promise<Outcome> {
  const p = await getProject(t.project_id);
  const dayNum = Number(t.payload?.day_number ?? 1);
  const videoUrl = String(t.payload?.video_url ?? '');
  const imageUrls: string[] = Array.isArray(t.payload?.image_urls) ? t.payload.image_urls : [];
  const caption = String(t.payload?.caption ?? '');
  const script = String(t.payload?.script ?? '');

  const dayDir = path.resolve(process.cwd(), 'output', 'projects', p.slug, `Hari-${dayNum}`);
  await fs.mkdir(dayDir, { recursive: true });

  const savedFiles: string[] = [];

  if (videoUrl && videoUrl.startsWith('https://')) {
    const res = await fetch(videoUrl, { signal: AbortSignal.timeout(30_000) });
    if (res.ok) {
      const vp = path.join(dayDir, `Hari-${dayNum}-video.mp4`);
      await fs.writeFile(vp, Buffer.from(await res.arrayBuffer()));
      savedFiles.push(vp);
    }
  }

  for (let i = 0; i < imageUrls.length; i++) {
    const imgUrl = imageUrls[i];
    if (!imgUrl?.startsWith('https://')) continue;
    const res = await fetch(imgUrl, { signal: AbortSignal.timeout(20_000) }).catch(() => null);
    if (res?.ok) {
      const ip = path.join(dayDir, `Hari-${dayNum}-babak-${i + 1}.jpg`);
      await fs.writeFile(ip, Buffer.from(await res.arrayBuffer()));
      savedFiles.push(ip);
    }
  }

  const infoPath = path.join(dayDir, `Hari-${dayNum}-kapsyen.txt`);
  await fs.writeFile(
    infoPath,
    `PROJEK: ${p.name} (${p.slug})\nHARI: Hari ${dayNum}\nPAUTAN: ${p.url}\nTARIKH: ${new Date().toLocaleString('ms-MY', { timeZone: 'Asia/Kuala_Lumpur' })}\n\nKAPSYEN:\n${caption}\n\nSKRIP:\n${script}\n`,
    'utf8'
  );
  savedFiles.push(infoPath);

  await audit('worker', 'day_archived', p.id, { day_number: dayNum, folder: dayDir, files_count: savedFiles.length });
  return { result: { day_number: dayNum, folder: dayDir, files: savedFiles } };
}

async function publish(t: Task): Promise<Outcome> {
  const p = await getProject(t.project_id);
  const assetId = String(t.payload?.asset_id ?? '');

  let caption = String(t.payload?.caption ?? '');
  let videoUrl = String(t.payload?.video_url ?? '');

  if (assetId) {
    const { data: asset } = await db.from('content_assets').select('*').eq('id', assetId).maybeSingle();
    if (asset) {
      caption = asset.caption || caption;
      videoUrl = asset.video_url || videoUrl;
    }
  }

  const published = await publishToTikTok({
    project: p,
    caption,
    videoUrl,
    mode: process.env.TIKTOK_PUBLISH_MODE === 'direct_post' ? 'direct_post' : 'inbox_draft',
  });

  if (assetId) {
    await db
      .from('content_assets')
      .update({
        external_post_id: published.publishId,
        status: 'published',
        updated_at: new Date().toISOString(),
      })
      .eq('id', assetId);
  }

  await audit('worker', 'tiktok_published', p.id, {
    task_id: t.id,
    asset_id: assetId || null,
    publish_id: published.publishId,
    mode: published.mode,
  });

  return { result: { platform: 'tiktok', publish_id: published.publishId, mode: published.mode } };
}

const handlers: Record<string, (t: Task) => Promise<Outcome>> = {
  onboard,
  site_sync: siteSync,
  capture_app: captureApp,
  archive_day: archiveDay,
  research,
  content,
  video_gen: videoGen,
  payments_check: paymentsCheck,
  analyze,
  publish,
};

export async function runTask(t: Task): Promise<Outcome> {
  const h = handlers[t.kind];
  if (!h) throw new NonRetryableError(`Jenis tugas tidak dikenali: ${t.kind}`);
  return h(t);
}
