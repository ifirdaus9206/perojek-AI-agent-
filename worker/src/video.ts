import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { db, Project } from './db.js';
import { NonRetryableError } from './errors.js';

const execFileAsync = promisify(execFile);

async function checkFfmpeg(): Promise<void> {
  try {
    await execFileAsync('ffmpeg', ['-version'], { timeout: 5000 });
  } catch {
    throw new NonRetryableError(
      'FFmpeg tidak dijumpai di PC ini. Sila pasang melalui PowerShell: winget install Gyan.FFmpeg'
    );
  }
}

function wrapLines(text: string, maxChars = 28): string[] {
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
  return lines.slice(0, 12);
}

function escapeDrawtext(s: string): string {
  return s
    .replace(/\\/g, '\\\\')
    .replace(/:/g, '\\:')
    .replace(/'/g, "\\'")
    .replace(/%/g, '\\%');
}

async function generateWindowsTtsWav(text: string, wavPath: string): Promise<boolean> {
  if (process.platform !== 'win32') return false;
  try {
    const clean = text.replace(/["'`$]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 600);
    const psScript = `
      Add-Type -AssemblyName System.Speech
      $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
      $synth.SetOutputToWaveFile('${wavPath.replace(/'/g, "''")}')
      $synth.Speak('${clean.replace(/'/g, "''")}')
      $synth.Dispose()
    `;
    await execFileAsync('powershell', ['-NoProfile', '-Command', psScript], { timeout: 25_000 });
    const stat = await fs.stat(wavPath);
    return stat.size > 1000;
  } catch {
    return false;
  }
}

export async function renderTikTokVideo(opts: {
  project: Project;
  script: string;
  assetId: string;
}): Promise<{ localPath: string; publicUrl: string | null }> {
  await checkFfmpeg();

  const outDir = path.resolve(process.cwd(), 'output');
  await fs.mkdir(outDir, { recursive: true });

  const stamp = Date.now();
  const baseName = `${opts.project.slug}-${stamp}`;
  const mp4Path = path.join(outDir, `${baseName}.mp4`);
  const wavPath = path.join(outDir, `${baseName}.wav`);

  const hasAudio = await generateWindowsTtsWav(opts.script, wavPath);

  const title = escapeDrawtext(opts.project.name.slice(0, 32));
  const bodyLines = wrapLines(opts.script, 26).map(escapeDrawtext);
  const fontArg = process.platform === 'win32' ? "fontfile='C\\:/Windows/Fonts/segoeui.ttf':" : '';

  // Bina lapisan teks menegak 1080x1920 untuk TikTok
  const drawFilters = [
    `drawbox=x=0:y=0:w=1080:h=1920:color=#0f172a@1:t=fill`,
    `drawbox=x=60:y=220:w=960:h=140:color=#1e293b@0.95:t=fill`,
    `drawtext=${fontArg}text='${title}':fontcolor=#38bdf8:fontsize=56:x=(w-text_w)/2:y=265`,
  ];

  bodyLines.forEach((line, idx) => {
    const y = 460 + idx * 82;
    drawFilters.push(`drawtext=${fontArg}text='${line}':fontcolor=white:fontsize=46:x=(w-text_w)/2:y=${y}`);
  });

  drawFilters.push(
    `drawtext=${fontArg}text='${escapeDrawtext(opts.project.url)}':fontcolor=#94a3b8:fontsize=34:x=(w-text_w)/2:y=1680`
  );

  const vf = drawFilters.join(',');
  const args = hasAudio
    ? [
        '-y',
        '-f', 'lavfi', '-i', 'color=c=#0f172a:s=1080x1920:r=30',
        '-i', wavPath,
        '-vf', vf,
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast',
        '-c:a', 'aac', '-b:a', '128k',
        '-shortest',
        mp4Path,
      ]
    : [
        '-y',
        '-f', 'lavfi', '-i', 'color=c=#0f172a:s=1080x1920:d=15:r=30',
        '-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
        '-vf', vf,
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-preset', 'veryfast',
        '-c:a', 'aac', '-t', '15',
        mp4Path,
      ];

  await execFileAsync('ffmpeg', args, { timeout: 120_000 });
  if (hasAudio) {
    await fs.unlink(wavPath).catch(() => {});
  }

  // Cuba muat naik ke Supabase Storage bucket 'videos' supaya boleh dipratonton di Dashboard
  let publicUrl: string | null = null;
  try {
    const fileBuf = await fs.readFile(mp4Path);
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

  return { localPath: mp4Path, publicUrl };
}
