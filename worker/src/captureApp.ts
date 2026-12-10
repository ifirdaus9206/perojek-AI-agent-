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
  creative_idea: string;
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
  const imageParts: Array<{ inlineData: { mimeType: string; data: string } }> = [];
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
      imageParts.push({ inlineData: { mimeType: 'image/png', data: buf.toString('base64') } });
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

  const prompt = `Anda ialah pakar produk dan pengarah iklan video cerita pendek TikTok untuk PASARAN MALAYSIA.
LIHAT 4 GAMBAR SKRIN SEBENAR APLIKASI "${project.name}" (${project.url}) yang dilampirkan bersama teks laman web di bawah.

TEKS SEBENAR DALAM APLIKASI:
${visibleText || '(tiada teks dikesan)'}

TUGAS ANDA:
1. Buat ANALISIS MENDALAM berdasarkan apa yang anda NAMPAK dalam gambar skrin + teks aplikasi.
2. Bina SATU IDEA CERITA VIDEO KREATIF (konsep cerita menarik untuk tangkap pembeli Malaysia berdasarkan gambar app ini).
3. Sediakan 4 babak cerita (1 babak untuk setiap gambar skrin 1 hingga 4) lengkap dengan skrip suara Bahasa Malaysia tulen dan prompt arahan visual.

PERATURAN WAJIB:
- 100% BAHASA MALAYSIA TULEN (dilarang perkataan Indonesia seperti bikin, banget, nggak, kamu, gue).
- Setiap babak (narration_ms) mesti pendek, bertenaga & santai (8-13 patah perkataan) untuk suara latar TikTok.
- Babak 1: Hook masalah pelanggan Malaysia.
- Babak 2: Tunjuk ciri utama yang kelihatan dalam gambar app.
- Babak 3: Tunjuk bagaimana app ini jimat masa / tambah jualan.
- Babak 4: Ajakan bertindak kuat ("Cuba sekarang, klik pautan di bio!").

Pulangkan HANYA JSON sah tanpa markdown:
{
  "deep_summary": "Analisis mendalam 3-4 ayat dalam Bahasa Malaysia berdasarkan gambar & teks app.",
  "creative_idea": "Idea cerita video TikTok kreatif 2-3 ayat khas untuk pasaran Malaysia berdasarkan gambar app ini.",
  "scenes": [
    {"title":"Babak 1: Hook Masalah","narration_ms":"...","visual_prompt":"..."},
    {"title":"Babak 2: Ciri Utama Dalam Gambar","narration_ms":"...","visual_prompt":"..."},
    {"title":"Babak 3: Penyelesaian & Hasil","narration_ms":"...","visual_prompt":"..."},
    {"title":"Babak 4: Ajakan Beli / Cuba","narration_ms":"...","visual_prompt":"..."}
  ]
}`;

  const res = await ai.models.generateContent({
    model,
    contents: [
      {
        role: 'user',
        parts: [{ text: prompt }, ...imageParts],
      },
    ],
    config: { maxOutputTokens: 1800 },
  });

  const raw = (res.text ?? '').replace(/```json|```/gi, '').trim();
  let deepSummary = `Analisis aplikasi ${project.name}: ${visibleText.slice(0, 400)}`;
  let creativeIdea = `Idea cerita pendek TikTok 4 babak menonjolkan paparan sebenar ${project.name} untuk membantu peniaga Malaysia jimat masa dan naikkan jualan.`;
  let parsedScenes: Array<{ title?: string; narration_ms?: string; visual_prompt?: string }> = [];

  try {
    const parsed = JSON.parse(raw);
    if (parsed?.deep_summary) deepSummary = String(parsed.deep_summary);
    if (parsed?.creative_idea) creativeIdea = String(parsed.creative_idea);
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
    creative_idea: creativeIdea,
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
