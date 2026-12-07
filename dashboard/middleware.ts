import { NextRequest, NextResponse } from 'next/server';

function constantTimeEqual(a: string, b: string): boolean {
  const encoder = new TextEncoder();
  const bufA = encoder.encode(a);
  const bufB = encoder.encode(b);
  const maxLen = Math.max(bufA.length, bufB.length);
  let diff = bufA.length ^ bufB.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (bufA[i] ?? 0) ^ (bufB[i] ?? 0);
  }
  return diff === 0;
}

export function middleware(req: NextRequest) {
  const user = process.env.DASH_USER;
  const pass = process.env.DASH_PASSWORD;

  // Fail-closed: jangan benarkan akses jika ENV belum ditetapkan
  if (!user || !pass) {
    return new NextResponse('Konfigurasi pengesahan dashboard belum ditetapkan', { status: 503 });
  }

  const expected = 'Basic ' + btoa(`${user}:${pass}`);
  const provided = req.headers.get('authorization') ?? '';

  if (!constantTimeEqual(provided, expected)) {
    return new NextResponse('Perlu log masuk', {
      status: 401,
      headers: { 'WWW-Authenticate': 'Basic realm="Hab Agent"' },
    });
  }
  return NextResponse.next();
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
