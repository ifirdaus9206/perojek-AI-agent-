import { Project } from '../db.js';
import { NonRetryableError } from '../errors.js';

export type TikTokPublishInput = {
  project: Project;
  caption: string;
  videoUrl: string;
  mode?: 'inbox_draft' | 'direct_post';
};

export type TikTokPublishResult = {
  publishId: string;
  mode: string;
};

function getTikTokToken(slug: string): string {
  const slugKey = `TIKTOK_ACCESS_TOKEN_${slug.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
  const token = process.env[slugKey] || process.env.TIKTOK_ACCESS_TOKEN;
  if (!token) {
    throw new NonRetryableError(
      `Token TikTok belum ditetapkan (${slugKey} atau TIKTOK_ACCESS_TOKEN di Railway ENV)`
    );
  }
  return token;
}

// Menggunakan TikTok Content Posting API v2 rasmi.
// Lalai: 'inbox_draft' (hantar ke Draft Inbox TikTok supaya pemilik boleh pilih audio trending & semak akhir).
export async function publishToTikTok(input: TikTokPublishInput): Promise<TikTokPublishResult> {
  const token = getTikTokToken(input.project.slug);
  if (!input.videoUrl || !input.videoUrl.startsWith('https://')) {
    throw new NonRetryableError('URL video HTTPS diperlukan sebelum terbit ke TikTok');
  }

  const mode = input.mode ?? 'inbox_draft';
  const endpoint =
    mode === 'direct_post'
      ? 'https://open.tiktokapis.com/v2/post/publish/video/init/'
      : 'https://open.tiktokapis.com/v2/post/publish/inbox/video/init/';

  const body =
    mode === 'direct_post'
      ? {
          post_info: {
            title: input.caption.slice(0, 2200),
            privacy_level: 'SELF_ONLY', // Selamat: mula sebagai private sehingga aplikasi diaudit TikTok
            disable_duet: false,
            disable_comment: false,
            disable_stitch: false,
          },
          source_info: {
            source: 'PULL_FROM_URL',
            video_url: input.videoUrl,
          },
        }
      : {
          source_info: {
            source: 'PULL_FROM_URL',
            video_url: input.videoUrl,
          },
        };

  const res = await fetch(endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(20_000),
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: JSON.stringify(body),
  });

  const json: any = await res.json().catch(() => ({}));
  if (!res.ok || (json?.error?.code && json.error.code !== 'ok')) {
    const code = json?.error?.code ?? res.status;
    const msg = json?.error?.message ?? res.statusText;
    if (res.status === 401 || res.status === 403) {
      throw new NonRetryableError(`TikTok API ditolak (${code}): ${msg}`);
    }
    throw new Error(`TikTok API ralat (${code}): ${msg}`);
  }

  const publishId = json?.data?.publish_id ?? 'unknown';
  return { publishId, mode };
}
