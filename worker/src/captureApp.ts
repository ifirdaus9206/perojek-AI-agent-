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

// Analisis mendalam butiran app (simpan teks sahaja, TIADA gambar app) & bina 2 babak cerita pendek 16 saat (watak Orang atau Kucing Lucu)
export async function captureAndAnalyzeApp(
  project: Project,
  characterStyle: 'human' | 'cat' = 'human'
): Promise<AppCaptureResult> {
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
      name: 'Cerita POV Harian (0% Jual di Awal)',
      rule: 'Mulakan macam video cerita/POV biasa rakyat Malaysia ("Korang pernah tak kena macam ni...", situasi lucu/relatable di kedai atau rumah). JANGAN sebut produk langsung dalam Babak 1 — baru selitkan penyelesaian secara santai macam kawan bercerita di Babak 2.',
    },
    {
      name: 'Fakta Mengejutkan & Rahsia Kedai',
      rule: 'Buka dengan pemerhatian menarik yang buat orang awam & peniaga ingin tahu ("Patutlah kedai sebelah selalu tutup awal tapi duit tetap masuk..."). Dedahkan rahsia secara halus di Babak 2 sahaja.',
    },
    {
      name: 'Drama Mini 2 Babak (Relatable)',
      rule: 'Cipta babak drama pendek yang menyentuh hati atau kelakar (suami isteri / peniaga / kawan lepak mamak). Tiada bunyi iklan langsung — Babak 2 baru sebut cara mudah selesaikan masalah itu secara santai.',
    },
    {
      name: 'Kesilapan Ramai Orang Tak Sedar',
      rule: 'Mulakan dengan tip berguna percuma untuk semua orang ("Ramai buat silap ni tiap hari tanpa sedar..."). Bagi nilai dahulu, baru selitkan sebutan ringkas di hujung Babak 2.',
    },
    {
      name: 'Pancing Komen & Debat Ringan (FYP Booster)',
      rule: 'Mulakan dengan situasi kontroversi ringan atau soalan yang buat penonton mahu komen ("Betul ke kerja keras sampai 2 pagi tu tanda rajin?"). Di hujung Babak 2, selitkan cara lebih bijak + ajak penonton komen pengalaman mereka.',
    },
  ];
  const chosenPsycho = PSYCHO_ANGLES[pastThemes.length % PSYCHO_ANGLES.length];

  const isCatMode = characterStyle === 'cat';

  // Giliran automatik Warna/Baka Kucing, Lokasi Luar/Dalam & Emosi + Gaya Zoom Kamera supaya SETIAP video segar & berbeza!
  const CAT_COLORS = [
    'fluffy black tuxedo cat with bright sharp yellow eyes',
    'chubby grey British Shorthair cat with round expressive amber eyes',
    'cute tricolor calico cat (white, orange, and black patches)',
    'sleek Siamese cat with striking bright blue eyes and dark ears',
    'plump orange tabby cat (Oyen) with dramatic facial expressions',
    'fluffy pure white cat with big expressive eyes',
    'playful black-and-white cow-patterned domestic cat',
  ];
  const LOCATIONS = [
    { label: 'Tepi Sawah Padi Hijau Malaysia', en: 'lush green Malaysian paddy field (sawah padi) at golden hour sunset with gentle breeze' },
    { label: 'Dalam Hutan Tropika / Tepi Sungai', en: 'lush Malaysian tropical rainforest by a clear jungle stream with natural sunlight through trees' },
    { label: 'Tengah Bandar Kuala Lumpur', en: 'bustling Kuala Lumpur city sidewalk with Malaysian street lights and urban skyline in background' },
    { label: 'Warung Kopi / Kedai Mamak Malaysia', en: 'lively Malaysian warung kopi / mamak stall table with teh tarik vibe' },
    { label: 'Pasar Malam / Pasar Pagi Malaysia', en: 'colorful Malaysian pasar malam / morning market walkway with warm glowing stalls' },
    { label: 'Tepi Pantai / Jeti Kayu Kampung', en: 'scenic Malaysian coastal wooden jetty by the beach with ocean breeze' },
    { label: 'Kaunter Kedai Runcit / Stor', en: 'cozy Malaysian sundry shop (kedai runcit) counter with stacked shelves' },
  ];
  const EMOTION_ARCS = [
    {
      label: 'Babak 1: Terkejut Melopong (Crash-Zoom) → Babak 2: Ceria Lega',
      b1Emotion: 'SHOCKED & WIDE-EYED (mouth agape, startled ears)',
      b1Camera: 'SUDDEN DRAMATIC FAST CRASH-ZOOM IN straight onto the shocked face (gaya terkejut!)',
      b2Emotion: 'CHEERFUL, HAPPY & PROUD (bright smiling eyes, relaxed joyful posture)',
      b2Camera: 'lively upbeat handheld camera pull-back with joyful energy',
    },
    {
      label: 'Babak 1: Marah Geram (Shaky Close-Up) → Babak 2: Ceria Gembira',
      b1Emotion: 'ANGRY & FURIOUS (furrowed brows, fierce scolding grumpy glare)',
      b1Camera: 'intense shaky handheld dramatic close-up zoom pushing into the angry face',
      b2Emotion: 'RELIEVED, CHEERFUL & SMILING (happy bright eyes, triumphant mood)',
      b2Camera: 'smooth energetic handheld pan revealing the happy relieved character',
    },
    {
      label: 'Babak 1: Sedih Murung (Slow Push-In) → Babak 2: Ceria Bersemangat',
      b1Emotion: 'SAD & HEARTBROKEN (big teary puppy eyes, drooping ears, dramatic sigh)',
      b1Camera: 'slow emotional cinematic zoom push-in toward the sad teary eyes',
      b2Emotion: 'EXCITED, CHEERFUL & ENERGETIC (ears perked up, beaming happy expression)',
      b2Camera: 'dynamic lively handheld zoom-out with bright uplifting lighting',
    },
  ];

  const seedIdx = pastThemes.length;
  const chosenCat = CAT_COLORS[seedIdx % CAT_COLORS.length];
  const chosenLoc = LOCATIONS[(seedIdx * 2 + 1) % LOCATIONS.length];
  const chosenArc = EMOTION_ARCS[seedIdx % EMOTION_ARCS.length];

  const visualRule = isCatMode
    ? `6. WATAK VISUAL WAJIB KUCING REALISTIK PELBAGAI WARNA, LOKASI & EMOSI + ZOOM KAMERA:
   - Warna/Baka Kucing Hari Ini (WAJIB GUNA INI, JANGAN ULANG WARNA LAMA): **${chosenCat}**
   - Lokasi Hari Ini (WAJIB GUNA LOKASI INI): **${chosenLoc.label} (${chosenLoc.en})**
   - Emosi & Gaya Kamera Babak 1: **${chosenArc.b1Emotion}** dengan **${chosenArc.b1Camera}**
   - Emosi & Gaya Kamera Babak 2: **${chosenArc.b2Emotion}** dengan **${chosenArc.b2Camera}**
   - visual_prompt mesti dalam bahasa Inggeris, gaya rakaman telefon pintar realistik 9:16 (100% real cat fur, BUKAN kartun, BUKAN 3D!), sertakan warna kucing, lokasi, emosi muka yang sangat jelas, dan arahan zoom kamera di atas (NO text, NO app UI, NO screenshots, NO watermark).`
    : `6. LOKASI & EMOSI + ZOOM KAMERA:
   - Lokasi Hari Ini: **${chosenLoc.label} (${chosenLoc.en})**
   - Emosi & Gaya Kamera Babak 1: **${chosenArc.b1Emotion}** dengan **${chosenArc.b1Camera}**
   - Emosi & Gaya Kamera Babak 2: **${chosenArc.b2Emotion}** dengan **${chosenArc.b2Camera}**
   - visual_prompt mesti dalam bahasa Inggeris, gaya POV realistik 9:16 berlatarbelakangkan Malaysia dengan ekspresi muka sangat kuat dan arahan zoom kamera di atas (NO text, NO app UI, NO screenshots).`;

  const prompt = `Anda ialah pengarah video pendek ORGANIK FYP TikTok Malaysia (16 saat, TEPAT 2 BABAK SAHAJA) — BUKAN iklan keras (*hard-sell*)!
Algoritma TikTok akan sekat video bawah 100 tontonan jika video kedengaran seperti iklan dari saat pertama. Gaya video MESTI penuh **KEJUTAN, EMOSI KUAT, & RASA INGIN TAHU** supaya penonton wajib tunggu sampai hujung — dan **promosi halus projek hanya masuk di hujung Babak 2 sahaja**!

APLIKASI YANG HENDAK DISELITKAN SECARA HALUS: "${project.name}" (${project.url})
GAYA FYP HARI INI: **${chosenPsycho.name}**
WATAK VISUAL DIPILIH: **${isCatMode ? `KUCING REALISTIK (${chosenCat}) di ${chosenLoc.label}` : `MANUSIA MALAYSIA di ${chosenLoc.label}`}**
ARKA EMOSI & KAMERA: **${chosenArc.label}**
ARAHAN GAYA: ${chosenPsycho.rule}

TEKS LAMAN WEB APLIKASI:
${visibleText || existing?.raw_profile || '(tiada teks)'}

INFO PAUTAN:
${playStoreNote}${avoidThemesText}

PERATURAN WAJIB ANTI-SEKAT TIKTOK & HOOK KEJUTAN:
1. TEPAT 2 BABAK SAHAJA. JANGAN tunjuk paparan skrin/interface aplikasi. Kedua-dua babak berlatarbelakangkan **${chosenLoc.label}**.
2. 100% BAHASA MALAYSIA TULEN gaya santai perbualan harian TikTok Malaysia (DILARANG perkataan Indonesia seperti bikin, banget, nggak, kamu, gue, dan DILARANG bahasa iklan kaku seperti "Dapatkan sekarang!", "Promosi hebat!").
3. **DILARANG KERAS** guna ayat pembuka klise seperti *"Kau percaya ke tidak kucing boleh bercakap?"*, *"Hai semua"*, atau *"Hari ini saya nak kongsi..."*! Terus **TERJUN MASUK KE DALAM KEJUTAN / RAHSIA / REAKSI EMOSI MENDADAK** dalam 2 saat pertama (contoh: *"Eh! Patutlah bos aku tiba-tiba tutup kedai awal hari ni, rupanya..."* atau *"Aku baru je nak mengamuk kat sini, sekali tengok..."*) supaya penonton terkejut & tunggu sampai habis!
4. Setiap babak (narration_ms) MESTI ditulis sebagai **DIALOG PERCAKAPAN LANGSUNG WATAK KEPADA KAMERA** (sekitar 12 hingga 16 patah perkataan, ~5–7 saat bila disebut) yang **100% selari dengan emosi Babak 1 & Babak 2 serta masalah sebenar yang diselesaikan oleh ${project.name}**.
5. **Babak 1 (~6s — HOOK KEJUTAN + EMOSI KUAT, 0% JUAL!)**: DILARANG sebut nama produk atau fzhab.online di Babak 1! Buat penonton terkejut, gelak, atau tertanya-tanya apa puncanya.
6. **Babak 2 (~6s — PENDEDAHAN HALUS + CERIA + PANCING KOMEN)**: Barulah dedahkan secara santai macam kongsi rahsia kawan (*"Rupa-rupanya guna ${project.name} kat fzhab.online je..."*) sambil emosi bertukar ceria/lega + akhiri dengan soalan pancing komen 1 perkataan!
${visualRule}

Pulangkan HANYA JSON sah tanpa markdown:
{
  "deep_summary": "Ringkasan mendalam 3-4 ayat Bahasa Malaysia tentang masalah yang diselesaikan oleh aplikasi ini, sasaran pengguna Malaysia, dan nilai utamanya.",
  "story_theme": "[${chosenPsycho.name}] Tajuk pendek tema cerita hari ini (5-8 patah perkataan)",
  "creative_idea": "Ringkasan strategi organik FYP (cerita dulu, promosi halus di hujung) dalam Bahasa Malaysia.",
  "scenes": [
    {"title":"Babak 1: Cerita / Hook Organik 0% Jual (8s)","narration_ms":"...","visual_prompt":"..."},
    {"title":"Babak 2: Selit Halus di Hujung & Pancing Komen (8s)","narration_ms":"...","visual_prompt":"..."}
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
    const emotionCue = idx === 0 ? chosenArc.b1Emotion : chosenArc.b2Emotion;
    const stylePrefix = isCatMode
      ? `Vertical 9:16 candid real-life smartphone photo of a realistic ${chosenCat} at ${chosenLoc.en}, showing ultra-expressive ${emotionCue} facial expression while looking directly at the camera: ${visualPrompt}. 100% photorealistic real cat fur, NOT cartoon, NOT 3D render, natural lighting matching ${chosenLoc.en}, strictly NO text, NO words, NO phone screen UI, NO app screenshot, NO watermark.`
      : `Vertical 9:16 photorealistic Malaysian short-film scene at ${chosenLoc.en}, showing expressive ${emotionCue} emotion looking toward the camera: ${visualPrompt}. Authentic Malaysian people and setting, natural cinematic lighting, strictly NO text, NO words, NO phone screen UI, NO app screenshot, NO watermark.`;
    const imgRes = await ai.models.generateContent({
      model: imageModel,
      contents: stylePrefix,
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
