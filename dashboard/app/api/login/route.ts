import { NextRequest, NextResponse } from 'next/server';
import { constantTimeEqual, createSessionToken, SESSION_COOKIE } from '@/lib/auth';

export async function POST(req: NextRequest) {
  const expectedUser = process.env.DASH_USER;
  const expectedPass = process.env.DASH_PASSWORD;

  if (!expectedUser || !expectedPass) {
    return NextResponse.json(
      { error: 'Konfigurasi pengesahan dashboard belum ditetapkan di pelayan.' },
      { status: 503 }
    );
  }

  const formData = await req.formData();
  const username = String(formData.get('username') || '').trim();
  const password = String(formData.get('password') || '');

  const ok =
    constantTimeEqual(username, expectedUser) &&
    constantTimeEqual(password, expectedPass);

  if (!ok) {
    return NextResponse.redirect(new URL('/login?err=1', req.url), 303);
  }

  const token = await createSessionToken(expectedUser, expectedPass);
  const res = NextResponse.redirect(new URL('/', req.url), 303);
  res.cookies.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    path: '/',
    maxAge: 60 * 60 * 24 * 30, // 30 hari
  });
  return res;
}
