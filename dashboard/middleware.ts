import { NextRequest, NextResponse } from 'next/server';
import { constantTimeEqual, SESSION_COOKIE, verifySessionToken } from '@/lib/auth';

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Benarkan halaman log masuk, endpoint login, ikon PWA/manifest, logo, dan pautan promosi awam (/bio, /go/*)
  if (
    pathname === '/login' ||
    pathname === '/api/login' ||
    pathname === '/logo-fz.jpg' ||
    pathname === '/hero-banner.webp' ||
    pathname === '/manifest.json' ||
    pathname === '/icon-192.png' ||
    pathname === '/icon-512.png' ||
    pathname === '/apple-touch-icon.png' ||
    pathname === '/favicon.ico' ||
    pathname === '/robots.txt' ||
    pathname === '/bio' ||
    pathname.startsWith('/go/')
  ) {
    return NextResponse.next();
  }

  const user = process.env.DASH_USER;
  const pass = process.env.DASH_PASSWORD;

  // Fail-closed: jangan benarkan akses jika ENV belum ditetapkan
  if (!user || !pass) {
    return new NextResponse('Konfigurasi pengesahan dashboard belum ditetapkan', { status: 503 });
  }

  // 1. Semak cookie sesi (dari halaman borang /login — berfungsi di semua pelayar PC & telefon!)
  const sessionCookie = req.cookies.get(SESSION_COOKIE)?.value;
  if (await verifySessionToken(sessionCookie, user, pass)) {
    return NextResponse.next();
  }

  // 2. Kekalkan sokongan Basic Auth untuk skrip / panggilan API
  const expectedBasic = 'Basic ' + btoa(`${user}:${pass}`);
  const provided = req.headers.get('authorization') ?? '';
  if (provided && constantTimeEqual(provided, expectedBasic)) {
    return NextResponse.next();
  }

  // Arahkan pelayar terus ke halaman borang /login yang kemas
  const loginUrl = new URL('/login', req.url);
  return NextResponse.redirect(loginUrl);
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
