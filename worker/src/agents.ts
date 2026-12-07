import { db, getProject, getProjectProfile, upsertProjectProfile, audit, Task } from './db.js';
import { ask } from './llm.js';
import { fetchRecentPayments } from './toyyibpay.js';
import { NonRetryableError } from './errors.js';

export type Outcome = {
  result: Record<string, any>;
  approval?: { kind: 'onboarding' | 'content'; summary: string };
};

const SYSTEM_MS =
  'Anda ialah ahli pasukan pemasaran untuk pemilik app kecil di Malaysia. Jawab dalam Bahasa Melayu yang jelas dan ringkas. Jangan reka angka, harga, atau dakwaan yang tidak ada dalam bahan yang diberikan.';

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

  // Simpan profil dalam project_profiles supaya agent research & content mempunyai konteks sahih
  await upsertProjectProfile(p.id, text);

  return {
    result: { profile: text },
    approval: { kind: 'onboarding', summary: `Profil & idea untuk ${p.name}\n\n${text.slice(0, 2500)}` },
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
  const context = profile?.raw_profile
    ? `\n\nRujuk profil produk ini sahaja (jangan reka fakta di luar profil):\n${profile.raw_profile.slice(0, 2500)}`
    : '';

  const platforms = (p.target_platforms?.length ? p.target_platforms : ['tiktok']).join(', ');

  const text = await ask({
    projectId: p.id,
    agent: 'penulis-kandungan',
    system: SYSTEM_MS,
    user: `Tulis 3 caption pendek untuk platform (${platforms}) dan 1 skrip video 20 saat untuk "${p.name}". Elakkan dakwaan harga atau ciri yang tidak disahkan.${context}`,
    maxTokens: 1200,
  });
  return {
    result: { draft: text },
    approval: { kind: 'content', summary: `Draf kandungan (${platforms}): ${p.name}\n\n${text.slice(0, 2500)}` },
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

async function publish(t: Task): Promise<Outcome> {
  // Stub sengaja: jangan terbit tanpa adapter TikTok/sosial yang diuji (Fasa 2)
  await audit('worker', 'publish_blocked_no_adapter', t.project_id, { task_id: t.id });
  throw new NonRetryableError('Adapter media sosial (TikTok) belum disambung (Fasa 2)');
}

const handlers: Record<string, (t: Task) => Promise<Outcome>> = {
  onboard,
  research,
  content,
  payments_check: paymentsCheck,
  analyze,
  publish,
};

export async function runTask(t: Task): Promise<Outcome> {
  const h = handlers[t.kind];
  if (!h) throw new NonRetryableError(`Jenis tugas tidak dikenali: ${t.kind}`);
  return h(t);
}
