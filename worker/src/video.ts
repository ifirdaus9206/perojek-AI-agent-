import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { db, getProjectProfile, Project } from './db.js';
import { NonRetryableError } from './errors.js';
import { fetchPexelsPortraitVideo } from './pexels.js';

const execFileAsync = promisify(execFile);

const STORY_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-lite-image';
const VIDEO_MODEL = process.env.GEMINI_VIDEO_MODEL || 'gemini-omni-1.2-flash';
const TTS_MODEL = process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-lite-tts';
// Mod lalai: 'omni-jimat' = 100% VIDEO AI BERGERAK SEBENAR (Gemini Omni 1.2 Flash 360p x 4s/babak — jimat ~75%-85% kos berbanding 720p 10s!)
// Pilihan lain: 'omni-hd' (720p penuh), 'hybrid' (4s video AI pada Babak 1 sahaja), atau 'jimat' (imej/Pexels sahaja)
const VIDEO_ENGINE = (process.env.VIDEO_ENGINE || 'omni-jimat').toLowerCase();
const PUBLIC_HUB_URL = (process.env.PUBLIC_HUB_URL || 'https://fzhab.online').trim();

type StoryScene = {
  narration_ms: string;
  pexels_query: string;
  visual_prompt: string;
  image_url?: string;
  is_app_demo?: boolean;
};

function getAi(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new NonRetryableError('Env GEMINI_API_KEY belum ditetapkan di PC worker/.env');
  }
  return new GoogleGenAI({ apiKey });
}

function getOmniVideoAi(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new NonRetryableError('Env GEMINI_API_KEY belum ditetapkan di PC worker/.env');
  }
  return new GoogleGenAI({ apiKey, apiVersion: 'v1beta' });
}

// Semak sama ada fail video mempunyai trek audio tersendiri (suara watak bercakap lip-sync daripada Gemini Omni)
async function hasAudioStream(filePath: string): Promise<boolean> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-select_streams', 'a', '-show_entries', 'stream=codec_type', '-of', 'csv=p=0', filePath],
      { timeout: 10_000 }
    );
    return stdout.trim().length > 0;
  } catch {
    return false;
  }
}

// Jana klip VIDEO AI WATAK BERCAKAP (lip-sync terus dari imej!) menggunakan Gemini Omni 1.2 Flash
async function generateAiVideoClip(
  visualPrompt: string,
  narrationMs: string,
  durationSec: number,
  outMp4Path: string,
  firstFrameImgPath?: string,
  resolution: '360p' | '720p' = '360p'
): Promise<boolean> {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) return false;
    const omniAi = getOmniVideoAi();

    const spokenLine = narrationMs.replace(/["*#`]/g, '').replace(/\s+/g, ' ').trim();
    const clampedSec = Math.max(5, Math.min(9, Math.ceil(durationSec)));
    const inputParts: any[] = [];

    // Kesan emosi & gaya zoom kamera dinamik daripada visualPrompt (terkejut -> crash-zoom, marah -> shaky close-up, sedih -> slow push-in, ceria -> lively pull-back)
    const vpLower = (visualPrompt || '').toLowerCase();
    let cameraMotion = 'Dynamic expressive handheld smartphone camera movement with subtle dramatic zoom matching the speaker emotion.';
    if (/(shock|startl|surpris|terkejut|crash-zoom|wide-eyed|agape)/i.test(vpLower)) {
      cameraMotion = 'SUDDEN DRAMATIC FAST CRASH-ZOOM IN straight onto the character shocked wide-eyed face at the start of the clip, then slight startled handheld shake!';
    } else if (/(angry|furious|grumpy|scold|marah|shaky)/i.test(vpLower)) {
      cameraMotion = 'Intense handheld shaky close-up zoom pushing slightly closer as the angry character fiercely scolds the camera!';
    } else if (/(sad|teary|heartbroken|cry|sedih|push-in)/i.test(vpLower)) {
      cameraMotion = 'Slow emotional cinematic zoom push-in focusing closely on the sad teary eyes as the character speaks softly.';
    } else if (/(happy|cheerful|smiling|excited|relieved|ceria|pull-back)/i.test(vpLower)) {
      cameraMotion = 'Lively energetic handheld camera slight zoom-out and upbeat pan matching the joyful cheerful mood!';
    }

    let promptText = `Single unbroken handheld smartphone video shot, no scene cuts. ${cameraMotion} ${visualPrompt || 'Realistic vertical 9:16 Malaysian scene'}. The main character in the scene looks directly at the camera and speaks aloud expressively with realistic synchronized mouth movement, lip-sync, natural head gestures, and lively facial expressions, saying clearly in natural Bahasa Malaysia: "${spokenLine}". The voice comes directly from the character on screen talking to the viewer. Strictly NO background narrator, NO on-screen text, NO subtitles, NO watermark.`;

    if (firstFrameImgPath) {
      try {
        const uploaded = await omniAi.files.upload({
          file: firstFrameImgPath,
          config: { mimeType: 'image/jpeg' },
        });
        if (uploaded?.uri) {
          inputParts.push({
            type: 'image',
            uri: uploaded.uri,
            mime_type: uploaded.mimeType || 'image/jpeg',
          });
          promptText = `Use this exact image as the starting frame and bring the character in the image to life. ${promptText}`;
        }
      } catch (upErr) {
        console.warn('Muat naik first-frame dilangkau, terus guna text-to-video:', upErr);
      }
    }

    inputParts.push({ type: 'text', text: promptText });

    const inter: any = await (omniAi.interactions as any).create({
      model: VIDEO_MODEL,
      input: inputParts,
      response_format: {
        type: 'video',
        delivery: 'uri',
        aspect_ratio: '9:16',
        duration: `${clampedSec}s`,
        resolution: process.env.GEMINI_VIDEO_RES || resolution,
      },
    });

    const uri: string | undefined = inter?.output_video?.uri;
    if (!uri) return false;

    const dlUrl = uri.includes('alt=media') ? uri : `${uri}${uri.includes('?') ? '&' : '?'}alt=media`;
    const r = await fetch(dlUrl, {
      headers: { 'x-goog-api-key': apiKey },
      signal: AbortSignal.timeout(90_000),
    });
    if (!r.ok) return false;

    const buf = Buffer.from(await r.arrayBuffer());
    if (buf.byteLength < 20_000) return false;
    await fs.writeFile(outMp4Path, buf);
    return true;
  } catch (err) {
    console.warn('Gagal jana video bergerak Gemini Omni 1.2 Flash (guna sandaran):', err);
    return false;
  }
}

async function checkFfmpeg(): Promise<void> {
  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 5000 });
  } catch {
    throw new NonRetryableError(
      'FFmpeg tidak dijumpai di PC ini. Sila pasang melalui PowerShell: winget install Gyan.FFmpeg'
    );
  }
}

async function getAudioDurationSec(audioPath: string): Promise<number> {
  try {
    const { stdout } = await execFileAsync(
      'ffprobe',
      ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', audioPath],
      { timeout: 10_000 }
    );
    const sec = Number.parseFloat(stdout.trim());
    if (Number.isFinite(sec) && sec > 0.6) return Math.min(sec + 0.35, 11);
  } catch {
    // fallback
  }
  return 4.5;
}

function escapeDrawtext(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%')
    .replace(/,/g, '\\,');
}

// Pecahkan ayat Bahasa Malaysia kepada sari kata dinamik 3-4 patah perkataan gaya TikTok
function buildDynamicSubtitleFilters(
  narration: string,
  durationSec: number,
  fontArg: string
): string[] {
  const words = narration.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (!words.length) return [];

  const chunks: string[] = [];
  for (let i = 0; i < words.length; i += 3) {
    chunks.push(words.slice(i, i + 3).join(' '));
  }

  const slot = durationSec / chunks.length;
  const filters: string[] = [];

  chunks.forEach((chunk, idx) => {
    const start = (idx * slot).toFixed(2);
    const end = ((idx + 1) * slot).toFixed(2);
    const safe = escapeDrawtext(chunk.toUpperCase());
    const enable = `between(t\\,${start}\\,${end})`;
    filters.push(
      `drawbox=x=70:y=1380:w=940:h=130:color=black@0.65:t=fill:enable='${enable}'`,
      `drawtext=${fontArg}text='${safe}':fontcolor=#facc15:fontsize=56:borderw=4:bordercolor=black:x=(w-text_w)/2:y=1418:enable='${enable}'`
    );
  });

  return filters;
}

// 1. Papan Cerita Filem Pendek Pasaran Malaysia (4 Babak — Tangkap Pembeli TikTok)
async function buildStoryboard(ai: GoogleGenAI, project: Project, script: string): Promise<StoryScene[]> {
  const prompt = `Anda ialah pengarah iklan video cerita pendek TikTok untuk PASARAN MALAYSIA.
Tukarkan skrip di bawah menjadi cerita mini 4 babak yang menyentuh emosi & mendorong orang Malaysia untuk mencuba/membeli aplikasi "${project.name}" (${project.url}).

SKRIP ASAL:
${script.slice(0, 1500)}

PERATURAN WAJIB:
- Mesti 100% BAHASA MALAYSIA TULEN gaya santai & mesra TikTok Malaysia (contoh: "penat", "buat", "sangat", "tak", "korang", "jimat masa", "terus siap", "klik pautan di bio").
- DILARANG KERAS guna perkataan Indonesia (bikin, banget, nggak, kamu, gue, cuan, keren) atau ayat Inggeris penuh.
- Setiap babak mesti pendek & bertenaga (8 hingga 13 patah perkataan sahaja, ~4 saat disebut).
- Babak 1 (Hook Sentap): Masalah harian yang buat peniaga/pengguna Malaysia berhenti scroll.
- Babak 2 (Konflik Realiti): Kesan rugi masa/duit bila terus guna cara lama.
- Babak 3 (Demo Aplikasi Sebenar — set is_app_demo: true): Tunjuk aplikasi "${project.name}" selesaikan masalah dalam beberapa saat!
- Babak 4 (Hasil & CTA Beli): Rasa lega + ajakan kuat "Nak cuba sekarang? Klik pautan di bio!"
- pexels_query: 2-3 perkataan Inggeris untuk cari klip video bergerak (cth: "stressed asian entrepreneur", "busy small business", "happy entrepreneur phone").
- visual_prompt: arahan imej filem sinematik 9:16 latar Malaysia (Inggeris, NO text).

Pulangkan HANYA JSON array tepat 4 objek tanpa markdown:
[{"narration_ms":"...","pexels_query":"...","visual_prompt":"...","is_app_demo":false}]`;

  const res = await ai.models.generateContent({
    model: STORY_MODEL,
    contents: prompt,
    config: { maxOutputTokens: 1200 },
  });

  const raw = (res.text ?? '').replace(/```json|```/gi, '').trim();
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length >= 2) {
      return parsed.slice(0, 4).map((s: any, idx: number) => ({
        narration_ms: String(s.narration_ms || '').trim(),
        pexels_query: String(s.pexels_query || 'small business owner smartphone').trim(),
        visual_prompt: String(s.visual_prompt || '').trim(),
        is_app_demo: idx === 2 || Boolean(s.is_app_demo),
      }));
    }
  } catch {
    // fallback
  }

  return [
    {
      narration_ms: `Penat buat kerja bisnes sampai lewat malam tapi hasil masih perlahan?`,
      pexels_query: 'tired entrepreneur laptop night',
      visual_prompt: 'Vertical 9:16 cinematic film still of a tired young Malaysian entrepreneur at a laptop late at night, warm moody lighting, no text',
      is_app_demo: false,
    },
    {
      narration_ms: `Ramai peniaga kita buang masa berjam-jam sangkut pada masalah yang sama.`,
      pexels_query: 'stressed business owner desk',
      visual_prompt: 'Vertical 9:16 cinematic film still of a stressed Malaysian shop owner looking at cluttered notes and smartphone, realistic movie look, no text',
      is_app_demo: false,
    },
    {
      narration_ms: `Tengok macam mana ${project.name} terus susun dan selesaikan dalam beberapa saat!`,
      pexels_query: 'person using mobile app',
      visual_prompt: 'Vertical 9:16 cinematic close-up of a Malaysian user smiling while holding a modern smartphone in a bright cafe, no text',
      is_app_demo: true,
    },
    {
      narration_ms: `Kerja makin senang, jualan pun lebih lancar. Klik pautan di bio sekarang!`,
      pexels_query: 'happy successful entrepreneur smiling',
      visual_prompt: 'Vertical 9:16 cinematic film still of a happy confident Malaysian entrepreneur smiling with success at their workspace, warm sunlight, no text',
      is_app_demo: false,
    },
  ];
}

// 2. Fallback imej sinematik 9:16 menggunakan Gemini Image (jika tiada PEXELS_API_KEY)
async function generateSceneImage(ai: GoogleGenAI, visualPrompt: string, imgPath: string): Promise<boolean> {
  try {
    const res = await ai.models.generateContent({
      model: IMAGE_MODEL,
      contents: `${visualPrompt}. Vertical 9:16 aspect ratio, photorealistic movie frame, Malaysian setting, strictly NO text, NO letters, NO watermark.`,
      config: { responseModalities: ['IMAGE'] },
    });
    const part = res.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData?.data);
    if (!part?.inlineData?.data) return false;
    await fs.writeFile(imgPath, Buffer.from(part.inlineData.data, 'base64'));
    return true;
  } catch (err) {
    console.warn('Gagal jana imej babak:', err);
    return false;
  }
}

// 3. Suara latar Bahasa Malaysia semula jadi (Gemini TTS v1beta — BACA TEPAT AYAT SAHAJA, TIADA MERAPU)
async function generateMalayTts(ai: GoogleGenAI, narrationMs: string, wavPath: string): Promise<boolean> {
  try {
    const cleanText = narrationMs.replace(/["*#`]/g, '').replace(/\s+/g, ' ').trim();
    const ttsAi = getOmniVideoAi();
    const res = await ttsAi.models.generateContent({
      model: TTS_MODEL,
      contents: cleanText,
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: process.env.GEMINI_TTS_VOICE || 'Kore' },
          },
        },
      },
    });
    const part = res.candidates?.[0]?.content?.parts?.find((p: any) => p.inlineData?.data);
    if (!part?.inlineData?.data) return false;

    const rawBuf = Buffer.from(part.inlineData.data, 'base64');
    const mime = String(part.inlineData.mimeType || '').toLowerCase();

    if (mime.includes('wav')) {
      await fs.writeFile(wavPath, rawBuf);
    } else {
      const pcmPath = `${wavPath}.pcm`;
      await fs.writeFile(pcmPath, rawBuf);
      await execFileAsync(
        'ffmpeg',
        ['-y', '-f', 's16le', '-ar', '24000', '-ac', '1', '-i', pcmPath, wavPath],
        { timeout: 15_000 }
      );
      await fs.unlink(pcmPath).catch(() => {});
    }
    return true;
  } catch (err) {
    console.warn('Gagal jana suara latar Gemini TTS:', err);
    return false;
  }
}

export async function renderTikTokVideo(opts: {
  project: Project;
  script: string;
  assetId: string;
  customScenes?: Array<{ image_url?: string; narration_ms: string; visual_prompt?: string }>;
}): Promise<{ localPath: string; publicUrl: string | null }> {
  await checkFfmpeg();
  const ai = getAi();

  const outDir = path.resolve(process.cwd(), 'output');
  const tmpDir = path.join(outDir, `tmp-${opts.project.slug}-${Date.now()}`);
  await fs.mkdir(tmpDir, { recursive: true });

  const stamp = Date.now();
  const baseName = `${opts.project.slug}-${stamp}`;
  const rawConcatMp4 = path.join(tmpDir, 'concat-raw.mp4');
  const finalMp4 = path.join(outDir, `${baseName}.mp4`);
  const fontArg = process.platform === 'win32' ? "fontfile='C\\:/Windows/Fonts/segoeuib.ttf':" : '';
  const bgmPath = path.resolve(process.cwd(), 'assets', 'bgm.mp3');
  const logoPath = path.resolve(process.cwd(), 'assets', 'logo-fz.jpg');
  const hasBgm = await fs.access(bgmPath).then(() => true).catch(() => false);
  const hasLogo = await fs.access(logoPath).then(() => true).catch(() => false);

  try {
    // Semak jika projek ada pautan Google Play Store (sama ada URL projek atau dikesan di laman web)
    const profile = await getProjectProfile(opts.project.id);
    const playStoreUrl: string | null =
      opts.project.url.includes('play.google.com')
        ? opts.project.url
        : (profile?.verified_facts?.play_store_url ?? null);

    // 1. Guna 4 babak cerita susunan pengguna (jika ada), atau bina cerita 4 babak baharu (TIADA skrin app!)
    const hasCustom = Array.isArray(opts.customScenes) && opts.customScenes.length > 0;
    const scenes = hasCustom
      ? opts.customScenes!.map((s) => ({
          narration_ms: String(s.narration_ms || '').trim(),
          pexels_query: 'malaysian small business owner smartphone',
          visual_prompt: String(s.visual_prompt || '').trim(),
          image_url: s.image_url,
        }))
      : await buildStoryboard(ai, opts.project, opts.script);

    const clipPaths: string[] = [];

    for (let i = 0; i < scenes.length; i++) {
      const scene = scenes[i];
      const brollPath = path.join(tmpDir, `broll-${i + 1}.mp4`);
      const imgPath = path.join(tmpDir, `scene-${i + 1}.jpg`);
      const wavPath = path.join(tmpDir, `scene-${i + 1}.wav`);
      const clipPath = path.join(tmpDir, `clip-${i + 1}.mp4`);

      // Muat turun imej cerita babak yang diluluskan pengguna (jika ada)
      let downloadedCustomImg = false;
      if (scene.image_url && scene.image_url.startsWith('https://')) {
        try {
          const r = await fetch(scene.image_url, { signal: AbortSignal.timeout(15_000) });
          if (r.ok) {
            await fs.writeFile(imgPath, Buffer.from(await r.arrayBuffer()));
            downloadedCustomImg = true;
          }
        } catch {
          downloadedCustomImg = false;
        }
      }

      // 1. Utamakan VIDEO AI WATAK BERCAKAP SEBENAR (lip-sync terus dari imej — watak sendiri yang bercakap, BUKAN suara latar!)
      const estWordSec = Math.max(5, Math.min(8, Math.ceil(scene.narration_ms.trim().split(/\s+/).length / 2.5)));
      let hasAiVideo = false;
      let useNativeTalkingAudio = false;
      if (VIDEO_ENGINE === 'omni-jimat' || VIDEO_ENGINE === 'omni' || VIDEO_ENGINE === 'omni-hd' || (VIDEO_ENGINE === 'hybrid' && i === 0)) {
        const isHd = VIDEO_ENGINE === 'omni-hd' || VIDEO_ENGINE === 'omni';
        const omniRes: '360p' | '720p' = isHd ? '720p' : '360p';
        hasAiVideo = await generateAiVideoClip(
          scene.visual_prompt || scene.narration_ms,
          scene.narration_ms,
          estWordSec,
          brollPath,
          downloadedCustomImg ? imgPath : undefined,
          omniRes
        );
        if (hasAiVideo) {
          useNativeTalkingAudio = await hasAudioStream(brollPath);
        }
      }

      // 2. Hanya guna suara latar TTS sebagai sandaran jika klip Omni gagal atau tiada audio terbina
      let hasAudio = false;
      let durationSec = estWordSec;
      if (useNativeTalkingAudio) {
        durationSec = await getAudioDurationSec(brollPath);
      } else {
        hasAudio = await generateMalayTts(ai, scene.narration_ms, wavPath);
        durationSec = hasAudio ? await getAudioDurationSec(wavPath) : 6.0;
      }
      const frames = Math.max(60, Math.round(durationSec * 30));

      const hasPexels = hasAiVideo
        ? true
        : downloadedCustomImg
          ? false
          : await fetchPexelsPortraitVideo(scene.pexels_query, brollPath);

      const hasImg =
        hasPexels
          ? false
          : downloadedCustomImg || (await generateSceneImage(ai, scene.visual_prompt, imgPath));

      // Gaya TikTok Organik (ANTI-SEKAT <30 VIEWS): TIADA kotak tajuk iklan besar di atas!
      // Hanya sari kata kuning dinamik gaya FYP + sebutan halus fzhab.online di 3 saat terakhir sahaja
      const overlayFilters: string[] = [
        ...buildDynamicSubtitleFilters(scene.narration_ms, durationSec, fontArg),
      ];

      if (i === scenes.length - 1) {
        const ctaStart = Math.max(0, durationSec - 3.2).toFixed(2);
        const cleanDomain = PUBLIC_HUB_URL.replace(/^https?:\/\//i, '');
        if (playStoreUrl) {
          overlayFilters.push(
            `drawtext=${fontArg}text='${escapeDrawtext(`Google Play  •  ${cleanDomain}`)}':fontcolor=#fef08a:fontsize=34:borderw=3:bordercolor=black:box=1:boxcolor=black@0.55:boxborderw=14:x=(w-text_w)/2:y=1660:enable='gte(t,${ctaStart})'`
          );
        } else {
          overlayFilters.push(
            `drawtext=${fontArg}text='${escapeDrawtext(cleanDomain)}':fontcolor=#fef08a:fontsize=38:borderw=3:bordercolor=black:box=1:boxcolor=black@0.55:boxborderw=16:x=(w-text_w)/2:y=1665:enable='gte(t,${ctaStart})'`
          );
        }
      }

      const overlayChain = overlayFilters.join(',');
      let args: string[];

      if (hasPexels && useNativeTalkingAudio) {
        // Kekalkan suara watak bercakap lip-sync asli daripada Gemini Omni (0:a:0)!
        args = [
          '-y',
          '-i', brollPath,
          '-map', '0:v:0',
          '-map', '0:a:0',
          '-vf', `scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,${overlayChain}`,
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast',
          '-c:a', 'aac', '-ar', '44100', '-ac', '2', '-b:a', '128k',
          '-t', durationSec.toFixed(2),
          clipPath,
        ];
      } else if (hasPexels) {
        args = [
          '-y',
          '-stream_loop', '-1', '-i', brollPath,
          ...(hasAudio ? ['-i', wavPath] : ['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo']),
          '-map', '0:v:0',
          '-map', '1:a:0',
          '-vf', `scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,fps=30,${overlayChain}`,
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast',
          '-c:a', 'aac', '-ar', '44100', '-ac', '2', '-b:a', '128k',
          '-t', durationSec.toFixed(2),
          clipPath,
        ];
      } else if (hasImg) {
        const kenBurns = `scale=1280:2276:force_original_aspect_ratio=increase,crop=1080:1920,zoompan=z='min(zoom+0.0014,1.14)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1080x1920:fps=30,${overlayChain}`;
        args = [
          '-y',
          '-loop', '1', '-i', imgPath,
          ...(hasAudio ? ['-i', wavPath] : ['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo']),
          '-vf', kenBurns,
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast',
          '-c:a', 'aac', '-ar', '44100', '-ac', '2', '-b:a', '128k',
          '-t', durationSec.toFixed(2),
          clipPath,
        ];
      } else {
        args = [
          '-y',
          '-f', 'lavfi', '-i', `color=c=#0f172a:s=1080x1920:d=${durationSec.toFixed(2)}:r=30`,
          ...(hasAudio ? ['-i', wavPath] : ['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo']),
          '-vf', overlayChain,
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast',
          '-c:a', 'aac', '-ar', '44100', '-ac', '2', '-b:a', '128k',
          '-t', durationSec.toFixed(2),
          clipPath,
        ];
      }

      await execFileAsync('ffmpeg', args, { timeout: 120_000 });
      clipPaths.push(clipPath);
    }

    // 4. Cantumkan semua babak
    const listPath = path.join(tmpDir, 'concat.txt');
    const listContent = clipPaths.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n');
    await fs.writeFile(listPath, listContent, 'utf8');

    await execFileAsync(
      'ffmpeg',
      ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', rawConcatMp4],
      { timeout: 60_000 }
    );

    // 5. Campurkan muzik latar lembut (-18dB) + lencana Logo Bersama FZ di penjuru kanan atas
    if (hasBgm && hasLogo) {
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-i', rawConcatMp4,
          '-stream_loop', '-1', '-i', bgmPath,
          '-i', logoPath,
          '-filter_complex',
          '[2:v]scale=130:130[lg];[0:v][lg]overlay=W-w-40:65[vout];[0:a]volume=1.0[va];[1:a]volume=0.14[ba];[va][ba]amix=inputs=2:duration=first:dropout_transition=2[aout]',
          '-map', '[vout]', '-map', '[aout]',
          '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast',
          '-c:a', 'aac', '-b:a', '128k',
          '-shortest',
          finalMp4,
        ],
        { timeout: 90_000 }
      );
    } else {
      await fs.copyFile(rawConcatMp4, finalMp4);
    }

    // 6. Muat naik ke Supabase Storage bucket 'videos'
    let publicUrl: string | null = null;
    try {
      const fileBuf = await fs.readFile(finalMp4);
      const storagePath = `${opts.project.slug}/${baseName}.mp4`;
      const { error: upErr } = await db.storage
        .from('videos')
        .upload(storagePath, fileBuf, { contentType: 'video/mp4', upsert: true });

      if (!upErr) {
        const { data } = db.storage.from('videos').getPublicUrl(storagePath);
        publicUrl = data?.publicUrl ?? null;
      }
    } catch (err) {
      console.warn('Muat naik Supabase Storage (bucket videos) dilangkau:', err);
    }

    return { localPath: finalMp4, publicUrl };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}
