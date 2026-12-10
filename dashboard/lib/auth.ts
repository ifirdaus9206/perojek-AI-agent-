export const SESSION_COOKIE = 'hab_session';

export function constantTimeEqual(a: string, b: string): boolean {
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

async function signPayload(payload: string, secret: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(payload));
  return Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export async function createSessionToken(user: string, pass: string): Promise<string> {
  const secret = `${pass}:${process.env.SUPABASE_SERVICE_ROLE_KEY ?? 'hab-secret'}`;
  const payload = `v1:${user}`;
  const sig = await signPayload(payload, secret);
  return `${payload}:${sig}`;
}

export async function verifySessionToken(token: string | undefined, user: string, pass: string): Promise<boolean> {
  if (!token) return false;
  const expected = await createSessionToken(user, pass);
  return constantTimeEqual(token, expected);
}
