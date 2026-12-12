import { chromium } from 'playwright-core';
import { GoogleGenAI } from '@google/genai';
import { db, Project } from './db.js';
import { NonRetryableError } from './errors.js';

export type StoryboardCard = {
  id: string;
  title: string;
  image_url: string;
  narration_ms: string;
  visual_prompt: string;
  source: 'ai_image';
};

export type AppCaptureResult = {
  deep_summary: string;
  creative_idea: string;
  story_theme: string;
  play_store_url: string | null;
  scenes: StoryboardCard[];
  captured_at: string;
};

// Baca teks penuh laman web app (termasuk SPA) & kesan pautan Google Play Store TANPA menyimpan gambar skrin app
async function deepReadAppText(url: string): Promise<{ visibleText: string; playStoreUrl: string | null }> {
  let playStoreUrl: string | null = url.includes('play.google.com') ? url : null;
  let visibleText = '';

  let browser = null;
  for (const channel of ['msedge', 'chrome'] as const) {
    try {
      browser = await chromium.launch({ headless: true, channel });
      break;
    } catch {
      // cuba pelayar seterusnya
    }
  }

  if (browser) {
    try {
      const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await context.newPage();
      await page.goto(url, { waitUntil: 'networkidle', timeout: 20_000 }).catch(async () => {
        await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
      });
      await page.waitForTimeout(1200);

      visibleText = await page
        .evaluate(() => (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 6000))
        .catch(() => '');

      if (!playStoreUrl) {
        playStoreUrl = await page
          .evaluate(() => {
            const links = Array.from(document.querySelectorAll('a[href]')).map((a) => (a as HTMLAnchorElement).href);
            return links.find((h) => h.includes('play.google.com/store/apps')) ?? null;
          })
          .catch(() => null);
      }
      await context.close();
    } finally {
      await browser.close().catch(() => {});
    }
  } else {
    try {
      const html = await (await fetch(url, { signal: AbortSignal.timeout(12_000) })).text();
      visibleText = html
        .replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 6000);
      if (!playStoreUrl) {
        const m = html.match(/https:\/\/play\.google\.com\/store\/apps\/details\?id=[^\s"'<>]+/i);
        if (m) playStoreUrl = m[0];
      }
    } catch {
      visibleText = '';
    }
  }

  return { visibleText, playStoreUrl };
}

// Analisis mendalam butiran app (simpan teks sahaja, TIADA gambar app) & bina 4 imej cerita pendek 16 saat yang BERBEZA setiap hari
export async function captureAndAnalyzeApp(project: Project): Promise<AppCaptureResult> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new NonRetryableError('Env GEMINI_API_KEY belum ditetapkan di PC worker/.env');
  }

  const { visibleText, playStoreUrl } = await deepReadAppText(project.url);

  const { data: existing } = await db
    .from('project_profiles')
    .select('raw_profile, verified_facts')
    .eq('project_id', project.id)
    .maybeSingle();

  const pastThemes: string[] = Array.isArray((existing?.verified_facts as any)?.past_themes)
    ? (existing!.verified_facts as any).past_themes.slice(-10)
    : [];
  const pastScripts: string[] = Array.isArray((existing?.verified_facts as any)?.past_scripts)
    ? (existing!.verified_facts as any).past_scripts.slice(-10)
    : [];

  const ai = new GoogleGenAI({ apiKey });
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const imageModel = process.env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-lite-image';

  const avoidThemesText =
    pastThemes.length || pastScripts.length
      ? `\n\nTEMA & AYAT YANG SUDAH DIGUNAKAN SEBELUM INI (WAJIB CIPTA WATAK, LOKASI, MASALAH, AYAT & IMEJ YANG 100% BERLAINAN — JANGAN ULANG!):\n${[
          ...pastThemes.map((t, i) => `Tema ${i + 1}: ${t}`),
          ...pastScripts.map((s, i) => `Ayat lepas ${i + 1}: ${s}`),
        ].join('\n')}`
      : '';

  const playStoreNote = playStoreUrl
    ? `Aplikasi ini tersedia di Google Play Store (${playStoreUrl}) dan di fzhab.online. Babak 2 mesti sebut "Dapatkan di Google Play atau klik fzhab.online di bio sekarang!".`
    : `Aplikasi ini ialah aplikasi web di fzhab.online (${project.url}). Babak 2 mesti ajak penonton klik fzhab.online di bio / hujung video sekarang!`;

  const PSYCHO_ANGLES = [
    {
      name: 'Sentap Realiti (Pain Mirror)',
      rule: 'Mulakan dengan soalan/kenyataan pedas yang buat peniaga Malaysia terasa "eh, ni memang aku!" dalam 2 saat pertama (contoh: bukan produk tak laku, tapi cara lama yang makan masa).',
    },
    {
      name: 'Rugi Senyap (Loss Aversion)',
      rule: 'Fokus pada kerugian senyap setiap hari bila tangguh — duit jualan & masa bersama keluarga terlepas ke kedai pesaing tanpa sedar.',
    },
    {
      name: 'FOMO Pesaing (Social Comparison)',
      rule: 'Bandingkan peniaga yang masih buat kerja manual sampai lewat malam dengan pesaing yang sudah guna AI senyap-senyap untuk kaut order lebih laju.',
    },
    {
      name: 'Rahsia Terbongkar (Curiosity Gap)',
      rule: 'Guna gaya pendedahan rahsia ("Patutlah kedai sebelah order tak berhenti, rupa-rupanya...") supaya penonton wajib tonton sampai habis.',
    },
    {
      name: 'Hentikan Scroll (Pattern Interrupt)',
      rule: 'Mulakan dengan amaran/cabaran berani 3 patah perkataan yang paksa ibu jari berhenti scroll, kemudian bongkar masalah utama peniaga.',
    },
    {
      name: 'Transformasi Emosi Pantas (Instant Relief)',
      rule: 'Tunjuk kontras emosi mendadak — Babak 1 stres melampau/hampir putus asa, Babak 2 rasa lega luar biasa bila semuanya siap dalam beberapa minit.',
    },
    {
      name: 'Bukti Sosial Malaysia (Trust & Action)',
      rule: 'Guna nada mesra & meyakinkan bahawa peniaga Malaysia lain sudah beralih ke cara pintar di fzhab.online — giliran penonton pula cuba hari ini.',
    },
  ];
  const chosenPsycho = PSYCHO_ANGLES[pastThemes.length % PSYCHO_ANGLES.length];

  const prompt = `Anda ialah pakar PSIKOLOGI PEMASARAN & pengarah filem iklan pendek TikTok (16 saat, TEPAT 2 BABAK SAHAJA) untuk PASARAN MALAYSIA.
Lakukan ANALISIS MENDALAM butiran aplikasi "${project.name}" (${project.url}) berdasarkan teks laman web di bawah, kemudian bina SATU CERITA PENDEK REALISTIK **2 BABAK** (jumlah ~16 saat, ~8 saat setiap babak) menggunakan teknik PSIKO TARIK PEMBELI — TANPA MENUNJUKKAN SKRIN ATAU GAMBAR APLIKASI!

TEKNIK PSIKOLOGI WAJIB HARI INI: **${chosenPsycho.name}**
ARAHAN PSIKOLOGI: ${chosenPsycho.rule}

TEKS LAMAN WEB APLIKASI:
${visibleText || existing?.raw_profile || '(tiada teks)'}

INFO PAUTAN:
${playStoreNote}${avoidThemesText}

PERATURAN WAJIB:
1. TEPAT 2 BABAK SAHAJA (bukan 4 babak). JANGAN tunjuk paparan skrin/interface aplikasi dalam mana-mana babak. Kedua-dua babak ialah **imej cerita filem pendek manusia/situasi sebenar di Malaysia**.
2. 100% BAHASA MALAYSIA TULEN gaya santai, sentap, dan menyentuh emosi rakyat Malaysia (DILARANG perkataan Indonesia seperti bikin, banget, nggak, kamu, gue).
3. Setiap babak (narration_ms) MESTI sekitar 15 hingga 20 patah perkataan (~7–8 saat bila disebut, jadi 2 babak = ~16 saat padat & laju!).
4. Babak 1 (~8s — Hook Psiko Sentap → Konflik & Tekanan): Terus serang titik sakit emosi penonton dalam 2 saat pertama menggunakan teknik **${chosenPsycho.name}** sehingga mereka tidak mampu scroll lalu!
5. Babak 2 (~8s — Detik Lega & Transformasi → CTA Mendesak ke fzhab.online): Watak beralih kepada jalan pintar (${project.name}), nampak perubahan emosi lega & jualan naik, diakhiri ajakan tegas untuk klik **fzhab.online** di bio / hujung video sekarang!
6. visual_prompt mesti dalam bahasa Inggeris, gaya filem sinematik realistik 9:16 berlatarbelakangkan Malaysia dengan ekspresi muka emosi yang sangat kuat (NO text, NO app UI, NO screenshots).

Pulangkan HANYA JSON sah tanpa markdown:
{
  "deep_summary": "Ringkasan mendalam 3-4 ayat Bahasa Malaysia tentang masalah yang diselesaikan oleh aplikasi ini, sasaran pengguna Malaysia, dan nilai utamanya.",
  "story_theme": "[${chosenPsycho.name}] Tajuk pendek tema cerita hari ini (5-8 patah perkataan)",
  "creative_idea": "Ringkasan strategi psiko & jalan cerita pendek 16 saat (2 babak) hari ini dalam Bahasa Malaysia.",
  "scenes": [
    {"title":"Babak 1: Hook Psiko & Konflik Tekanan (8s)","narration_ms":"...","visual_prompt":"..."},
    {"title":"Babak 2: Detik Lega & Ajakan fzhab.online (8s)","narration_ms":"...","visual_prompt":"..."}
  ]
}`;

  const res = await ai.models.generateContent({
    model,
    contents: prompt,
    config: { maxOutputTokens: 1600 },
  });

  const raw = (res.text ?? '').replace(/```json|```/gi, '').trim();
  let deepSummary = existing?.raw_profile || `Aplikasi ${project.name} membantu menyelesaikan masalah harian peniaga dan affiliate di Malaysia.`;
  let storyTheme = `Cerita peniaga Malaysia ${new Date().toISOString().slice(0, 10)}`;
  let creativeIdea = `Cerita pendek 16 saat tentang peniaga affiliate Malaysia yang mengatasi masalah harian dan menaikkan jualan dengan mudah.`;
  let parsedScenes: Array<{ title?: string; narration_ms?: string; visual_prompt?: string }> = [];

  try {
    const parsed = JSON.parse(raw);
    if (parsed?.deep_summary) deepSummary = String(parsed.deep_summary);
    if (parsed?.story_theme) storyTheme = String(parsed.story_theme);
    if (parsed?.creative_idea) creativeIdea = String(parsed.creative_idea);
    if (Array.isArray(parsed?.scenes)) parsedScenes = parsed.scenes;
  } catch {
    // guna fallback
  }

  const fallbackScenes = [
    {
      title: 'Babak 1: Hook Masalah & Konflik Tekanan (8s)',
      narration_ms: 'Penat buat konten tiap malam tapi jualan tetap perlahan? Masa habis fikir skrip, stok bertimbun, kepala makin serabut seorang diri.',
      visual_prompt: 'Vertical 9:16 photorealistic cinematic film still of a tired stressed young Malaysian online seller sitting at a desk surrounded by parcels and notes late at night, warm moody lamp lighting, no text',
    },
    {
      title: 'Babak 2: Detik Penyelesaian & Hasil Kejayaan (8s)',
      narration_ms: playStoreUrl
        ? `Nasib baik ada ${project.name}, kerja terus pantas dan pesanan makin laju masuk! Muat turun di Google Play sekarang.`
        : `Nasib baik ada ${project.name}, kerja terus pantas dan pesanan makin laju masuk! Tekan pautan di hujung video sekarang.`,
      visual_prompt: 'Vertical 9:16 photorealistic cinematic film still of a happy relieved Malaysian entrepreneur smiling while packing orders cheerfully in bright morning sunlight, realistic movie look, no text',
    },
  ];

  const finalSceneInputs = [0, 1].map((i) => ({
    title: String(parsedScenes[i]?.title || fallbackScenes[i].title),
    narration_ms: String(parsedScenes[i]?.narration_ms || fallbackScenes[i].narration_ms),
    visual_prompt: String(parsedScenes[i]?.visual_prompt || fallbackScenes[i].visual_prompt),
  }));

  async function generateAndUploadStoryImage(visualPrompt: string, idx: number): Promise<string> {
    const imgRes = await ai.models.generateContent({
      model: imageModel,
      contents: `Vertical 9:16 photorealistic Malaysian short-film scene: ${visualPrompt}. Authentic Malaysian people and setting, cinematic warm lighting, strictly NO text, NO words, NO phone screen UI, NO app screenshot, NO watermark.`,
      config: { responseModalities: ['IMAGE'] },
    });
    const part = imgRes.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData?.data);
    if (!part?.inlineData?.data) {
      throw new Error(`Gagal jana imej cerita untuk Babak ${idx + 1}`);
    }
    const buf = Buffer.from(part.inlineData.data, 'base64');
    const storagePath = `${project.slug}/stories/${Date.now()}-babak${idx + 1}.jpg`;
    const { error: upErr } = await db.storage
      .from('videos')
      .upload(storagePath, buf, { contentType: 'image/jpeg', upsert: true });
    if (upErr) throw new Error(`Gagal muat naik imej Babak ${idx + 1}: ${upErr.message}`);
    const publicUrl = db.storage.from('videos').getPublicUrl(storagePath).data?.publicUrl;
    if (!publicUrl) throw new Error(`URL awam imej Babak ${idx + 1} kosong`);
    return publicUrl;
  }

  // Jana kesemua 4 imej cerita filem pendek (TIADA gambar skrin app)
  const imageUrls = await Promise.all(
    finalSceneInputs.map((s, idx) => generateAndUploadStoryImage(s.visual_prompt, idx))
  );

  const nowTs = Date.now();
  const scenes: StoryboardCard[] = finalSceneInputs.map((s, idx) => ({
    id: `story-${nowTs}-${idx + 1}`,
    title: s.title,
    image_url: imageUrls[idx],
    narration_ms: s.narration_ms,
    visual_prompt: s.visual_prompt,
    source: 'ai_image',
  }));

  const result: AppCaptureResult = {
    deep_summary: deepSummary,
    creative_idea: creativeIdea,
    story_theme: storyTheme,
    play_store_url: playStoreUrl,
    scenes,
    captured_at: new Date().toISOString(),
  };

  const nextThemes = [...pastThemes, storyTheme].slice(-14);
  const nextScripts = [
    ...pastScripts,
    ...scenes.map((s) => s.narration_ms).filter(Boolean),
  ].slice(-20);

  await db.from('project_profiles').upsert({
    project_id: project.id,
    raw_profile: deepSummary,
    verified_facts: {
      ...(existing?.verified_facts ?? {}),
      play_store_url: playStoreUrl,
      past_themes: nextThemes,
      past_scripts: nextScripts,
      storyboard: result,
    },
    updated_at: new Date().toISOString(),
  });

  return result;
}
