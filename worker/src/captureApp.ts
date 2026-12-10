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

  const ai = new GoogleGenAI({ apiKey });
  const model = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
  const imageModel = process.env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-lite-image';

  async function generateAndUploadStoryImage(visualPrompt: string, suffix: string): Promise<string | null> {
    try {
      const imgRes = await ai.models.generateContent({
        model: imageModel,
        contents: `Vertical 9:16 photorealistic cinematic movie still in Malaysia: ${visualPrompt}. Warm realistic lighting, authentic Malaysian look, strictly NO text, NO words, NO watermark.`,
        config: { responseModalities: ['IMAGE'] },
      });
      const part = imgRes.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData?.data);
      if (!part?.inlineData?.data) return null;
      const buf = Buffer.from(part.inlineData.data, 'base64');
      const storagePath = `${project.slug}/screens/${Date.now()}-${suffix}.jpg`;
      const { error: upErr } = await db.storage
        .from('videos')
        .upload(storagePath, buf, { contentType: 'image/jpeg', upsert: true });
      if (upErr) return null;
      return db.storage.from('videos').getPublicUrl(storagePath).data?.publicUrl ?? null;
    } catch (err) {
      console.warn(`Gagal jana imej cerita (${suffix}):`, err);
      return null;
    }
  }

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

  // Babak 1 & 4: Jana imej cerita AI sebenar mengikut prompt (peniaga stres -> peniaga berjaya)
  // Babak 2 & 3: Guna tangkapan skrin sebenar dari dalam aplikasi anda!
  const s0 = parsedScenes[0] ?? {};
  const s1 = parsedScenes[1] ?? {};
  const s2 = parsedScenes[2] ?? {};
  const s3 = parsedScenes[3] ?? {};

  const [storyImg1, storyImg4] = await Promise.all([
    generateAndUploadStoryImage(
      String(s0.visual_prompt || `Stressed young Malaysian online seller looking at phone beside messy parcels`),
      'story-babak1'
    ),
    generateAndUploadStoryImage(
      String(s3.visual_prompt || `Happy successful Malaysian entrepreneur smiling at phone sales notification in bright modern room`),
      'story-babak4'
    ),
  ]);

  const nowTs = Date.now();
  const scenes: StoryboardCard[] = [
    {
      id: `scene-${nowTs}-1`,
      title: String(s0.title || 'Babak 1: Hook Masalah (Imej Cerita AI)'),
      image_url: storyImg1 || uploadedUrls[0],
      narration_ms: String(s0.narration_ms || `Penat buat video TikTok tiap hari tapi jualan tetap tak masuk?`),
      visual_prompt: String(s0.visual_prompt || `Peniaga online Malaysia stres hadap telefon dan produk berselerak`),
      source: storyImg1 ? 'ai_image' : 'app_screenshot',
    },
    {
      id: `scene-${nowTs}-2`,
      title: String(s1.title || 'Babak 2: Paparan Utama Aplikasi'),
      image_url: uploadedUrls[0],
      narration_ms: String(s1.narration_ms || `Gunakan ${project.name}, semuanya tersusun dan pantas di satu tempat.`),
      visual_prompt: String(s1.visual_prompt || `Paparan skrin utama aplikasi ${project.name}`),
      source: 'app_screenshot',
    },
    {
      id: `scene-${nowTs}-3`,
      title: String(s2.title || 'Babak 3: Ciri & Penyelesaian Dalam App'),
      image_url: uploadedUrls[1] || uploadedUrls[0],
      narration_ms: String(s2.narration_ms || `Jimat masa setiap hari dan terus tingkatkan jualan tanpa pening kepala.`),
      visual_prompt: String(s2.visual_prompt || `Paparan modul dan ciri utama dalam ${project.name}`),
      source: 'app_screenshot',
    },
    {
      id: `scene-${nowTs}-4`,
      title: String(s3.title || 'Babak 4: Hasil & Ajakan Beli (Imej Cerita AI)'),
      image_url: storyImg4 || uploadedUrls[uploadedUrls.length - 1],
      narration_ms: String(s3.narration_ms || `Nak cuba sendiri hari ini? Klik pautan di bio sekarang!`),
      visual_prompt: String(s3.visual_prompt || `Peniaga Malaysia tersenyum puas melihat jualan masuk di telefon`),
      source: storyImg4 ? 'ai_image' : 'app_screenshot',
    },
  ];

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
