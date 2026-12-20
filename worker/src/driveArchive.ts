import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { db, audit } from './db.js';

const execFileAsync = promisify(execFile);

const ROOT_FOLDER_NAME = process.env.GDRIVE_ROOT_FOLDER_NAME || 'Hab Ejen FZ';
const ROOT_FOLDER_ID_ENV = (process.env.GDRIVE_ROOT_FOLDER_ID || '1MYLXIOUOlg-ZImt1GdL6Ta72M_GHPeZd').trim();
const ARCHIVE_AFTER_HOURS = Number(process.env.ARCHIVE_AFTER_HOURS || 24);

let cachedRootId: string | null = ROOT_FOLDER_ID_ENV || null;
const projectFolderCache = new Map<string, string>();

async function runGdrive(args: string[], timeoutMs = 120_000): Promise<string> {
  const isWin = process.platform === 'win32';
  const cmd = isWin ? 'cmd.exe' : 'gdrive';
  const finalArgs = isWin ? ['/c', 'gdrive', ...args] : args;
  const { stdout } = await execFileAsync(cmd, finalArgs, {
    timeout: timeoutMs,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout.trim();
}

function parseCreatedId(output: string): string | null {
  const m = output.match(/\(ID:\s*([A-Za-z0-9_-]+)\)/i) || output.match(/\bID:\s*([A-Za-z0-9_-]+)/i);
  if (m?.[1]) return m[1];
  const lines = output.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  for (const line of lines) {
    const tok = line.split(/\s+/)[0];
    if (tok && /^[A-Za-z0-9_-]{20,}$/.test(tok)) return tok;
  }
  return null;
}

function parseFolderIdFromLs(output: string, targetName: string): string | null {
  const want = targetName.trim().toLowerCase();
  const lines = output.split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('ID') || trimmed.startsWith('--')) continue;
    if (!trimmed.toLowerCase().includes('folder')) continue;
    const parts = trimmed.split(/\s{2,}/);
    if (parts.length >= 2) {
      const id = parts[0].trim();
      const name = parts[1].trim().toLowerCase();
      if (name === want && /^[A-Za-z0-9_-]{15,}$/.test(id)) {
        return id;
      }
    }
  }
  return null;
}

async function ensureRootFolder(): Promise<string> {
  if (cachedRootId) return cachedRootId;
  const searchOut = await runGdrive(['readonly', 'search', '--name-contains', ROOT_FOLDER_NAME]);
  const existing = parseFolderIdFromLs(searchOut, ROOT_FOLDER_NAME);
  if (existing) {
    cachedRootId = existing;
    return existing;
  }
  const mkOut = await runGdrive(['mutate', 'mkdir', ROOT_FOLDER_NAME]);
  const id = parseCreatedId(mkOut);
  if (!id) throw new Error(`Gagal cipta folder induk Google Drive: ${mkOut}`);
  cachedRootId = id;
  return id;
}

async function ensureProjectFolder(projectName: string): Promise<string> {
  const cleanName = (projectName || 'Projek Umum').replace(/[\\/:*?"<>|]/g, '-').trim();
  const cached = projectFolderCache.get(cleanName.toLowerCase());
  if (cached) return cached;

  const rootId = await ensureRootFolder();
  const lsOut = await runGdrive(['readonly', 'ls', rootId, '--max', '100']);
  const existing = parseFolderIdFromLs(lsOut, cleanName);
  if (existing) {
    projectFolderCache.set(cleanName.toLowerCase(), existing);
    return existing;
  }

  const mkOut = await runGdrive(['mutate', 'mkdir', cleanName, '--parent', rootId]);
  const id = parseCreatedId(mkOut);
  if (!id) throw new Error(`Gagal cipta folder projek "${cleanName}" di Google Drive: ${mkOut}`);
  projectFolderCache.set(cleanName.toLowerCase(), id);
  return id;
}

function extractSupabaseStoragePath(publicUrl: string): string | null {
  const marker = '/storage/v1/object/public/videos/';
  const idx = publicUrl.indexOf(marker);
  if (idx === -1) return null;
  return decodeURIComponent(publicUrl.slice(idx + marker.length).split('?')[0]);
}

function formatMytStamp(iso: string): string {
  const d = new Date(new Date(iso).getTime() + 8 * 60 * 60 * 1000);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const min = String(d.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}_${hh}${min}`;
}

export async function archiveOldAssetsToDrive(): Promise<{ archived: number; skipped: number }> {
  const cutoffIso = new Date(Date.now() - ARCHIVE_AFTER_HOURS * 60 * 60 * 1000).toISOString();

  const { data: assets, error } = await db
    .from('content_assets')
    .select('id, project_id, platform, caption, script, video_url, claim_warnings, status, created_at')
    .lt('created_at', cutoffIso)
    .neq('status', 'archived')
    .not('video_url', 'is', null)
    .order('created_at', { ascending: true })
    .limit(15);

  if (error) {
    console.warn('[DriveArchive] Gagal baca content_assets:', error.message);
    return { archived: 0, skipped: 0 };
  }

  const rows = (assets ?? []).filter(
    (a: any) => typeof a.video_url === 'string' && a.video_url.includes('/storage/v1/object/public/videos/')
  );
  if (!rows.length) return { archived: 0, skipped: 0 };

  const { data: projRows } = await db.from('projects').select('id, name, slug');
  const projMap = new Map<string, { name: string; slug: string }>();
  for (const p of projRows ?? []) {
    projMap.set(p.id, { name: p.name, slug: p.slug });
  }

  let archived = 0;
  let skipped = 0;

  for (const asset of rows as any[]) {
    const proj = projMap.get(asset.project_id) ?? { name: 'Projek Umum', slug: 'projek' };
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fz-gdrive-'));
    const storagePathsToDelete: string[] = [];

    try {
      const folderId = await ensureProjectFolder(proj.name);
      const stamp = formatMytStamp(asset.created_at);
      const shortId = String(asset.id).slice(0, 6);
      const baseName = `${stamp}_${proj.slug}_${shortId}`;

      // 1. Muat turun & muat naik video MP4 ke folder projek di Google Drive (jika fail masih wujud di Supabase)
      const vidRes = await fetch(asset.video_url, { signal: AbortSignal.timeout(60_000) });
      let driveFileId = folderId;
      if (vidRes.ok) {
        const mp4Path = path.join(tmpDir, `${baseName}.mp4`);
        await fs.writeFile(mp4Path, Buffer.from(await vidRes.arrayBuffer()));

        const upMp4Out = await runGdrive(['mutate', 'upload', mp4Path, '--parent', folderId]);
        driveFileId = parseCreatedId(upMp4Out) || folderId;
        const mp4StoragePath = extractSupabaseStoragePath(asset.video_url);
        if (mp4StoragePath) storagePathsToDelete.push(mp4StoragePath);
      } else if (vidRes.status === 400 || vidRes.status === 404) {
        console.warn(`[DriveArchive] Video ${asset.id} sudah tiada di Supabase (${vidRes.status}) — arkib teks & tandakan selesai.`);
      } else {
        console.warn(`[DriveArchive] Gagal muat turun sementara (${vidRes.status}) untuk ${asset.id}, cuba lagi nanti.`);
        skipped++;
        continue;
      }

      // 2. Simpan fail teks lengkap (skrip, prompt, kapsyen psiko & hashtag) dalam folder projek sama
      const txtContent = [
        `PROJEK: ${proj.name}`,
        `TARIKH CIPTA: ${asset.created_at}`,
        `PLATFORM: ${asset.platform || 'tiktok'}`,
        `STATUS ASAL: ${asset.status || 'approved'}`,
        `ID ASET: ${asset.id}`,
        '',
        '=== SKRIP / PROMPT SUARA LATAR ===',
        String(asset.script || '(tiada skrip)'),
        '',
        '=== AYAT POS PSIKO, SKOR VIRAL & HASHTAG ===',
        String(asset.caption || '(tiada kapsyen)'),
        '',
      ].join('\n');
      const txtPath = path.join(tmpDir, `${baseName}_skrip_kapsyen.txt`);
      await fs.writeFile(txtPath, txtContent, 'utf8');
      await runGdrive(['mutate', 'upload', txtPath, '--parent', folderId]).catch((e) =>
        console.warn('[DriveArchive] Muat naik teks gagal:', e)
      );

      // 3. Simpan semua imej babak cerita (jika ada) dalam folder projek sama
      const images: string[] = Array.isArray(asset.claim_warnings)
        ? asset.claim_warnings.filter((u: any) => typeof u === 'string' && u.startsWith('https://'))
        : [];
      for (let i = 0; i < images.length; i++) {
        try {
          const imgRes = await fetch(images[i], { signal: AbortSignal.timeout(30_000) });
          if (!imgRes.ok) continue;
          const imgPath = path.join(tmpDir, `${baseName}_babak${i + 1}.jpg`);
          await fs.writeFile(imgPath, Buffer.from(await imgRes.arrayBuffer()));
          await runGdrive(['mutate', 'upload', imgPath, '--parent', folderId]);
          const imgStoragePath = extractSupabaseStoragePath(images[i]);
          if (imgStoragePath) storagePathsToDelete.push(imgStoragePath);
        } catch (imgErr) {
          console.warn(`[DriveArchive] Gagal arkib imej babak ${i + 1}:`, imgErr);
        }
      }

      // 4. Hanya selepas berjaya di Google Drive: kemas kini status DB & bersihkan fail lama di Supabase Storage
      const driveFolderUrl = `https://drive.google.com/drive/folders/${folderId}`;
      await db
        .from('content_assets')
        .update({
          status: 'archived',
          video_url: driveFolderUrl,
          external_post_id: driveFileId,
          updated_at: new Date().toISOString(),
        })
        .eq('id', asset.id);

      if (storagePathsToDelete.length) {
        await db.storage.from('videos').remove(storagePathsToDelete).catch((e) =>
          console.warn('[DriveArchive] Gagal padam storan Supabase:', e)
        );
      }

      await audit('pc-video', 'archived_to_gdrive', asset.project_id, {
        asset_id: asset.id,
        project_name: proj.name,
        drive_folder_id: folderId,
        drive_file_id: driveFileId,
        files_removed_from_supabase: storagePathsToDelete.length,
      });

      console.log(`[DriveArchive] Berjaya arkib ${baseName} ke Google Drive / ${ROOT_FOLDER_NAME} / ${proj.name}`);
      archived++;
    } catch (err) {
      console.error(`[DriveArchive] Gagal arkib aset ${asset.id}:`, err);
      skipped++;
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  }

  return { archived, skipped };
}
