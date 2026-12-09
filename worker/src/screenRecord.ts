import { chromium } from 'playwright-core';
import path from 'node:path';
import fs from 'node:fs/promises';

// Rakam video demo skrin bergerak sebenar (format mudah alih 9:16) aplikasi sasaran di PC
export async function recordAppDemoVideo(url: string, outDir: string, durationSec = 6): Promise<string | null> {
  let browser = null;
  for (const channel of ['msedge', 'chrome'] as const) {
    try {
      browser = await chromium.launch({ headless: true, channel });
      break;
    } catch {
      // cuba pelayar seterusnya
    }
  }
  if (!browser) return null;

  const videoTmpDir = path.join(outDir, 'pw-rec');
  await fs.mkdir(videoTmpDir, { recursive: true });

  try {
    const context = await browser.newContext({
      viewport: { width: 540, height: 960 },
      deviceScaleFactor: 1,
      recordVideo: { dir: videoTmpDir, size: { width: 540, height: 960 } },
    });
    const page = await context.newPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15_000 }).catch(() => {});
    await page.waitForTimeout(1200);

    // Tatal (scroll) ke bawah dan ke atas secara lancar untuk tunjuk paparan aplikasi sebenar
    const steps = Math.max(4, Math.round(durationSec * 2));
    for (let i = 0; i < steps; i++) {
      const dir = i < steps * 0.7 ? 180 : -140;
      await page.mouse.wheel(0, dir).catch(() => {});
      await page.waitForTimeout(450);
    }

    const vid = page.video();
    await context.close();
    const recordedPath = vid ? await vid.path() : null;
    if (!recordedPath) return null;

    const stat = await fs.stat(recordedPath).catch(() => null);
    if (!stat || stat.size < 5000) return null;
    return recordedPath;
  } catch (err) {
    console.warn('Rakaman skrin Playwright gagal (guna fallback visual):', err);
    return null;
  } finally {
    await browser.close().catch(() => {});
  }
}
