import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { db, Project } from './db.js';
import { NonRetryableError } from './errors.js';

const execFileAsync = promisify(execFile);

const STORY_MODEL = process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite';
const IMAGE_MODEL = process.env.GEMINI_IMAGE_MODEL || 'gemini-3.1-flash-lite-image';
const TTS_MODEL = process.env.GEMINI_TTS_MODEL || 'gemini-3.8-flash-lite-tts';

type StoryScene = {
  narration_ms: string;
  subtitle_ms: string;
  visual_prompt: string;
};

function getAi(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new NonRetryableError('Env GEMINI_API_KEY belum ditetapkan di PC worker/.env');
  }
  return new GoogleGenAI({ apiKey });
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
    if (Number.isFinite(sec) && sec > 0.5) return Math.min(sec + 0.35, 12);
  } catch {
    // fallback below
  }
  return 4.5;
}

function wrapLines(text: string, maxChars = 26): string[] {
  const words = text.replace(/\s+/g, ' ').trim().split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if ((cur + ' ' + w).trim().length > maxChars) {
      if (cur) lines.push(cur.trim());
      cur = w;
    } else {
      cur = (cur + ' ' + w).trim();
    }
  }
  if (cur) lines.push(cur.trim());
  return lines.slice(0, 3);
}

function escapeDrawtext(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%');
}

// 1. Pecahkan skrip menjadi papan cerita (storyboard) filem pendek 4 babak dalam Bahasa Malaysia tulen
async function buildStoryboard(ai: GoogleGenAI, project: Project, script: string): Promise<StoryScene[]> {
  const prompt = `Anda ialah pengarah filem pendek TikTok di Malaysia.
Tukarkan skrip di bawah menjadi cerita mini 4 babak yang menarik untuk aplikasi "${project.name}" (${project.url}).

SKRIP ASAL:
${script.slice(0, 1500)}

PERATURAN WAJIB:
- Mesti dalam BAHASA MALAYSIA tulen yang santai dan semula jadi (cth: "penat", "cuba", "sekarang", "jimat masa" — JANGAN guna bahasa Indonesia seperti "bikin", "banget", "kamu", "nggak", atau bahasa Inggeris penuh).
- Setiap babak mesti pendek (1 ayat padat, ~3 hingga 5 saat apabila disebut).
- Babak 1: Hook masalah sebenar.
- Babak 2: Kesan/tekanan jika masalah berlarutan.
- Babak 3: Watak mula guna aplikasi "${project.name}" dan nampak lega/gembira.
- Babak 4: Hasil kejayaan + ajakan "Klik pautan di bio sekarang!".
- visual_prompt mesti dalam bahasa Inggeris, gaya filem sinematik realistik (vertical 9:16, Malaysian setting, warm cinematic lighting, NO text or words inside the image).

Pulangkan HANYA JSON array tepat 4 objek tanpa markdown:
[{"narration_ms":"...","subtitle_ms":"...","visual_prompt":"..."}]`;

  const res = await ai.models.generateContent({
    model: STORY_MODEL,
    contents: prompt,
    config: { maxOutputTokens: 1200 },
  });

  const raw = (res.text ?? '').replace(/```json|```/gi, '').trim();
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length >= 2) {
      return parsed.slice(0, 4).map((s: any) => ({
        narration_ms: String(s.narration_ms || '').trim(),
        subtitle_ms: String(s.subtitle_ms || s.narration_ms || '').trim(),
        visual_prompt: String(s.visual_prompt || '').trim(),
      }));
    }
  } catch {
    // fallback if JSON parsing fails
  }

  return [
    {
      narration_ms: `Penat fikir masalah bisnes setiap hari tanpa jalan keluar?`,
      subtitle_ms: `Penat fikir masalah bisnes setiap hari?`,
      visual_prompt: 'Vertical 9:16 cinematic photo of a young Malaysian entrepreneur looking stressed at a laptop in a modern office, moody warm lighting, realistic film still, no text',
    },
    {
      narration_ms: `Ramai usahawan buang masa berjam-jam cuba selesaikan masalah yang sama.`,
      subtitle_ms: `Jangan buang masa berjam-jam lagi!`,
      visual_prompt: 'Vertical 9:16 cinematic photo of a busy Malaysian shop owner looking at cluttered notes and phone, shallow depth of field, realistic film look, no text',
    },
    {
      narration_ms: `Dengan ${project.name}, semuanya jadi lebih mudah, tersusun dan pantas.`,
      subtitle_ms: `${project.name} selesaikan dengan pantas!`,
      visual_prompt: 'Vertical 9:16 cinematic photo of a smiling Malaysian business owner using a smartphone happily in a bright modern cafe, golden hour lighting, realistic film still, no text',
    },
    {
      narration_ms: `Cuba sendiri hari ini. Klik pautan di bio sekarang!`,
      subtitle_ms: `Klik pautan di bio sekarang!`,
      visual_prompt: 'Vertical 9:16 cinematic photo of a confident successful Malaysian entrepreneur celebrating at their desk with a laptop, warm sunlight, realistic film still, no text',
    },
  ];
}

// 2. Jana imej sinematik 9:16 bagi setiap babak menggunakan Gemini Image
async function generateSceneImage(ai: GoogleGenAI, visualPrompt: string, imgPath: string): Promise<boolean> {
  try {
    const res = await ai.models.generateContent({
      model: IMAGE_MODEL,
      contents: `${visualPrompt}. Vertical 9:16 aspect ratio, photorealistic movie frame, crisp lighting, strictly NO text, NO letters, NO watermark.`,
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

// 3. Jana suara latar Bahasa Malaysia semula jadi menggunakan Gemini TTS
async function generateMalayTts(ai: GoogleGenAI, narrationMs: string, wavPath: string): Promise<boolean> {
  try {
    const res = await ai.models.generateContent({
      model: TTS_MODEL,
      contents: `Bacakan ayat ini dengan jelas, mesra, bertenaga dan semula jadi dalam loghat Bahasa Malaysia standard: "${narrationMs}"`,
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
      // Tukar PCM mentah (audio/L16) kepada WAV standard melalui FFmpeg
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
}): Promise<{ localPath: string; publicUrl: string | null }> {
  await checkFfmpeg();
  const ai = getAi();

  const outDir = path.resolve(process.cwd(), 'output');
  const tmpDir = path.join(outDir, `tmp-${opts.project.slug}-${Date.now()}`);
  await fs.mkdir(tmpDir, { recursive: true });

  const stamp = Date.now();
  const baseName = `${opts.project.slug}-${stamp}`;
  const finalMp4 = path.join(outDir, `${baseName}.mp4`);
  const fontArg = process.platform === 'win32' ? "fontfile='C\\:/Windows/Fonts/segoeuib.ttf':" : '';

  try {
    // 1. Bina storyboard 4 babak cerita Bahasa Malaysia
    const scenes = await buildStoryboard(ai, opts.project, opts.script);
    const clipPaths: string[] = [];

    for (let i = 0; i < scenes.length; i++) {
      const scene = scenes[i];
      const imgPath = path.join(tmpDir, `scene-${i + 1}.jpg`);
      const wavPath = path.join(tmpDir, `scene-${i + 1}.wav`);
      const clipPath = path.join(tmpDir, `clip-${i + 1}.mp4`);

      const [hasImg, hasAudio] = await Promise.all([
        generateSceneImage(ai, scene.visual_prompt, imgPath),
        generateMalayTts(ai, scene.narration_ms, wavPath),
      ]);

      const durationSec = hasAudio ? await getAudioDurationSec(wavPath) : 4.5;
      const frames = Math.max(60, Math.round(durationSec * 30));

      // Susun sari kata besar gaya TikTok di bahagian bawah dengan kotak gelap separa lutsinar
      const subLines = wrapLines(scene.subtitle_ms, 24).map(escapeDrawtext);
      const textFilters: string[] = [
        `drawbox=x=50:y=1340:w=980:h=${110 + subLines.length * 68}:color=black@0.62:t=fill`,
      ];
      subLines.forEach((line, idx) => {
        const y = 1380 + idx * 68;
        textFilters.push(
          `drawtext=${fontArg}text='${line}':fontcolor=#facc15:fontsize=50:borderw=3:bordercolor=black:x=(w-text_w)/2:y=${y}`
        );
      });

      // Papar nama app di atas & URL di babak terakhir
      textFilters.push(
        `drawbox=x=180:y=110:w=720:h=76:color=black@0.5:t=fill`,
        `drawtext=${fontArg}text='${escapeDrawtext(opts.project.name.slice(0, 28))}':fontcolor=white:fontsize=36:x=(w-text_w)/2:y=130`
      );
      if (i === scenes.length - 1) {
        textFilters.push(
          `drawtext=${fontArg}text='${escapeDrawtext(opts.project.url)}':fontcolor=#38bdf8:fontsize=30:borderw=2:bordercolor=black:x=(w-text_w)/2:y=1720`
        );
      }

      // Kesan pergerakan sinematik perlahan (Ken Burns zoom-in) pada setiap babak imej
      const videoChain = hasImg
        ? `scale=1280:2276:force_original_aspect_ratio=increase,crop=1080:1920,zoompan=z='min(zoom+0.0012,1.12)':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${frames}:s=1080x1920:fps=30,${textFilters.join(',')}`
        : textFilters.join(',');

      const args = hasImg
        ? hasAudio
          ? [
              '-y',
              '-loop', '1', '-i', imgPath,
              '-i', wavPath,
              '-vf', videoChain,
              '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast',
              '-c:a', 'aac', '-ar', '44100', '-ac', '2', '-b:a', '128k',
              '-t', durationSec.toFixed(2),
              clipPath,
            ]
          : [
              '-y',
              '-loop', '1', '-i', imgPath,
              '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
              '-vf', videoChain,
              '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast',
              '-c:a', 'aac', '-ar', '44100', '-ac', '2', '-b:a', '128k',
              '-t', durationSec.toFixed(2),
              clipPath,
            ]
        : [
            '-y',
            '-f', 'lavfi', '-i', `color=c=#0f172a:s=1080x1920:d=${durationSec.toFixed(2)}:r=30`,
            ...(hasAudio ? ['-i', wavPath] : ['-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo']),
            '-vf', videoChain,
            '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast',
            '-c:a', 'aac', '-ar', '44100', '-ac', '2', '-b:a', '128k',
            '-t', durationSec.toFixed(2),
            clipPath,
          ];

      await execFileAsync('ffmpeg', args, { timeout: 120_000 });
      clipPaths.push(clipPath);
    }

    // 4. Cantumkan semua 4 babak menjadi satu filem pendek TikTok MP4
    const listPath = path.join(tmpDir, 'concat.txt');
    const listContent = clipPaths.map((p) => `file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`).join('\n');
    await fs.writeFile(listPath, listContent, 'utf8');

    await execFileAsync(
      'ffmpeg',
      ['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', finalMp4],
      { timeout: 60_000 }
    );

    // 5. Muat naik ke Supabase Storage bucket 'videos' untuk pratonton di Dashboard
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
