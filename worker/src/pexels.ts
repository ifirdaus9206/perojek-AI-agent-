import fs from 'node:fs/promises';

// Muat turun klip video bergerak HD menegak (9:16) percuma daripada Pexels API jika PEXELS_API_KEY ditetapkan
export async function fetchPexelsPortraitVideo(query: string, destPath: string): Promise<boolean> {
  const apiKey = process.env.PEXELS_API_KEY;
  if (!apiKey) return false;

  try {
    const q = encodeURIComponent(query.slice(0, 80));
    const res = await fetch(
      `https://api.pexels.com/videos/search?query=${q}&orientation=portrait&size=medium&per_page=5`,
      {
        signal: AbortSignal.timeout(12_000),
        headers: { Authorization: apiKey },
      }
    );
    if (!res.ok) return false;
    const json: any = await res.json();
    const videos: any[] = Array.isArray(json?.videos) ? json.videos : [];
    if (!videos.length) return false;

    const chosen = videos[Math.floor(Math.random() * Math.min(3, videos.length))];
    const files: any[] = Array.isArray(chosen?.video_files) ? chosen.video_files : [];
    const mp4 =
      files.find((f) => f.file_type === 'video/mp4' && f.height >= 960 && f.height <= 1920) ||
      files.find((f) => f.file_type === 'video/mp4');
    if (!mp4?.link) return false;

    const dl = await fetch(mp4.link, { signal: AbortSignal.timeout(25_000) });
    if (!dl.ok) return false;
    const buf = Buffer.from(await dl.arrayBuffer());
    if (buf.byteLength < 20_000) return false;
    await fs.writeFile(destPath, buf);
    return true;
  } catch (err) {
    console.warn('Pexels B-Roll gagal dimuat turun:', err);
    return false;
  }
}
