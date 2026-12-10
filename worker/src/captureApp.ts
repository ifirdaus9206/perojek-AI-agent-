import { chromium } from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs/promises';
import { GoogleGenAI } from '@google/genai';
import { db, Project } from './db.js';
import { NonRetryableError } from './errors.js';

export type StoryboardCard = {
  id: string;
  title: string;
  image_url: string;
  narration_ms: string;
  visual_prompt: string;
  source: 'app_screenshot' | 'ai_image';
};

export type AppCaptureResult = {
  deep_summary: string;
  scenes: StoryboardCard[];
  captured_at: string;
};

// Buka pautan app dengan Playwright, ambil 4 gambar skrin dalam app + analisis mendalam dengan Gemini
export async function captureAndAnalyzeApp(project: Project): Promise<AppCaptureResult> {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new NonRetryableError('Env GEMINI_API_KEY belum ditetapkan di PC worker/.env');
  }

  let browser = null;
  for (const channel of ['msedge', 'chrome'] as const) {
    try {
      browser = await chromium.launch({ headless: true, channel });
      break;
    } catch {
      // cuba pelayar seterusnya
    }
  }
  if (!browser) {
    throw new NonRetryableError('Microsoft Edge atau Google Chrome tidak dijumpai untuk ambil gambar app');
  }

  const tmpDir = path.resolve(process.cwd(), 'output', `cap-${project.slug}-${Date.now()}`);
  await fs.mkdir(tmpDir, { recursive: true });

  const uploadedUrls: string[] = [];
  let visibleText = '';

  try {
    const context = await browser.newContext({
      viewport: { width: 540, height: 960 },
      deviceScaleFactor: 2,
    });
    const page = await context.newPage();
    await page.goto(project.url, { waitUntil: 'networkidle', timeout: 20_000 }).catch(async () => {
      await page.goto(project.url, { waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
    });
    await page.waitForTimeout(1500);

    // Ekstrak teks sebenar yang sudah dirender dalam DOM (berfungsi walaupun SPA/React!)
    visibleText = await page
      .evaluate(() => (document.body?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 6000))
      .catch(() => '');

    const totalHeight = await page.evaluate(() => Math.max(document.body?.scrollHeight || 960, 960)).catch(() => 960);
    const scrollTargets = [
      0,
      Math.round(totalHeight * 0.3),
      Math.round(totalHeight * 0.6),
      Math.max(0, totalHeight - 960),
    ];

    const stamp = Date.now();
    for (let i = 0; i < scrollTargets.length; i++) {
      await page.evaluate((y) => window.scrollTo({ top: y, behavior: 'instant' }), scrollTargets[i]).catch(() => {});
      await page.waitForTimeout(600);
      const localPng = path.join(tmpDir, `screen-${i + 1}.png`);
      await page.screenshot({ path: localPng, fullPage: false });

      const buf = await fs.readFile(localPng);
      const storagePath = `${project.slug}/screens/${stamp}-${i + 1}.png`;
      const { error: upErr } = await db.storage
        .from('videos')
        .upload(storagePath, buf, { contentType: 'image/png', upsert: true });

      if (!upErr) {
        const { data } = db.storage.from('videos').getPublicUrl(storagePath);
        if (data?.publicUrl) uploadedUrls.push(data.publicUrl);
      }
    }

    await context.close();
  } finally {
    await browser.close().catch(() => {});
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }

  if (!uploadedUrls.length) {
    throw new NonRetryableError('Gagal muat naik gambar skrin app ke bucket Supabase Storage "videos"');
  }

  // Analisis mendalam fungsi app & bina cadangan 4 babak cerita Bahasa Malaysia untuk setiap gambar
  const ai = new GoogleGenAI({ apiKey });
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';

  const prompt = `Anda ialah pakar produk dan pengarah iklan TikTok pasaran MALAYSIA.
Lakukan ANALISIS MENDALAM untuk aplikasi "${project.name}" (${project.url}) berdasarkan teks laman web sebenar di bawah, kemudian bina cadangan 4 babak cerita Bahasa Malaysia tulen yang sepadan dengan 4 tangkapan skrin aplikasi.

TEKS SEBENAR DALAM APLIKASI:
${visibleText || '(tiada teks dikesan)'}

PERATURAN WAJIB:
- 100% BAHASA MALAYSIA TULEN (dilarang perkataan Indonesia seperti bikin, banget, nggak, kamu, gue).
- Setiap babak (narration_ms) mesti pendek (8-13 patah perkataan) untuk suara latar TikTok yang menangkap pembeli.
- Babak 1: Hook masalah pelanggan Malaysia.
- Babak 2: Tunjuk ciri utama dalam aplikasi.
- Babak 3: Tunjuk kelebihan / bagaimana ia jimat masa atau selesai masalah.
- Babak 4: Ajakan bertindak ("Cuba sekarang, klik pautan di bio!").

Pulangkan HANYA JSON sah tanpa markdown:
{
  "deep_summary": "Analisis mendalam 4-5 ayat dalam Bahasa Malaysia: apa fungsi app ini, siapa sasaran, masalah diselesaikan, dan status bayaran/ciri terkini.",
  "scenes": [
    {"title":"Babak 1: Hook Masalah","narration_ms":"...","visual_prompt":"..."},
    {"title":"Babak 2: Ciri Utama App","narration_ms":"...","visual_prompt":"..."},
    {"title":"Babak 3: Cara Guna & Hasil","narration_ms":"...","visual_prompt":"..."},
    {"title":"Babak 4: Ajakan Cuba / Beli","narration_ms":"...","visual_prompt":"..."}
  ]
}`;

  const res = await ai.models.generateContent({
    model,
    contents: prompt,
    config: { maxOutputTokens: 1600 },
  });

  const raw = (res.text ?? '').replace(/```json|```/gi, '').trim();
  let deepSummary = `Analisis aplikasi ${project.name}: ${visibleText.slice(0, 400)}`;
  let parsedScenes: Array<{ title?: string; narration_ms?: string; visual_prompt?: string }> = [];

  try {
    const parsed = JSON.parse(raw);
    if (parsed?.deep_summary) deepSummary = String(parsed.deep_summary);
    if (Array.isArray(parsed?.scenes)) parsedScenes = parsed.scenes;
  } catch {
    // guna fallback
  }

  const scenes: StoryboardCard[] = uploadedUrls.map((imgUrl, idx) => {
    const s = parsedScenes[idx] ?? {};
    return {
      id: `scene-${Date.now()}-${idx + 1}`,
      title: String(s.title || `Babak ${idx + 1}`),
      image_url: imgUrl,
      narration_ms: String(
        s.narration_ms ||
          (idx === 0
            ? `Penat hadapi masalah bisnes setiap hari? Cuba ${project.name} sekarang!`
            : idx === uploadedUrls.length - 1
              ? `Mudah, pantas dan terus siap. Klik pautan di bio sekarang!`
              : `Tengok paparan sebenar ${project.name} yang bantu selesaikan kerja anda.`)
      ),
      visual_prompt: String(s.visual_prompt || `Paparan skrin ${idx + 1} aplikasi ${project.name}`),
      source: 'app_screenshot',
    };
  });

  const result: AppCaptureResult = {
    deep_summary: deepSummary,
    scenes,
    captured_at: new Date().toISOString(),
  };

  // Simpan terus ke project_profiles (verified_facts.storyboard + raw_profile)
  const { data: existing } = await db
    .from('project_profiles')
    .select('verified_facts')
    .eq('project_id', project.id)
    .maybeSingle();

  await db.from('project_profiles').upsert({
    project_id: project.id,
    raw_profile: deepSummary,
    verified_facts: {
      ...(existing?.verified_facts ?? {}),
      storyboard: result,
    },
    updated_at: new Date().toISOString(),
  });

  return result;
}
