import { NextRequest, NextResponse } from 'next/server';

const ALLOWED_PREFIX =
  (process.env.SUPABASE_URL || 'https://okeukdarvlcslxhcgpvo.supabase.co').replace(/\/$/, '') +
  '/storage/v1/object/public/videos/';

export async function GET(req: NextRequest) {
  const url = req.nextUrl.searchParams.get('url') || '';
  const rawName = req.nextUrl.searchParams.get('name') || 'media-fzhab';

  if (!url.startsWith(ALLOWED_PREFIX)) {
    return new NextResponse('Pautan muat turun tidak dibenarkan', { status: 400 });
  }

  const upstream = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!upstream.ok || !upstream.body) {
    return new NextResponse('Fail tidak dijumpai di storan', { status: 404 });
  }

  const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
  const ext = contentType.includes('mp4')
    ? '.mp4'
    : contentType.includes('png')
      ? '.png'
      : contentType.includes('webp')
        ? '.webp'
        : '.jpg';
  const safeBase = rawName.replace(/[^a-zA-Z0-9._-]/g, '-').slice(0, 60) || 'media-fzhab';
  const filename = safeBase.endsWith(ext) ? safeBase : `${safeBase}${ext}`;

  return new NextResponse(upstream.body, {
    status: 200,
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${filename}"`,
      'Cache-Control': 'private, max-age=300',
    },
  });
}
