import { NextResponse } from 'next/server';
import { createClient } from '@supabase/supabase-js';

export const dynamic = 'force-dynamic';

const STORE_KEY = 'lapisqc_store_v1';

type DocMap = Record<string, Record<string, unknown>>;

type Op =
  | { type: 'set'; path: string; data: Record<string, unknown>; merge?: boolean }
  | { type: 'update'; path: string; data: Record<string, unknown> }
  | { type: 'delete'; path: string };

function getDb() {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '';
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || '';
  if (!url || !key) throw new Error('SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY belum ditetapkan');
  return createClient(url, key, { auth: { persistSession: false } });
}

async function readStore(): Promise<DocMap> {
  const { data } = await getDb()
    .from('settings')
    .select('value')
    .eq('key', STORE_KEY)
    .maybeSingle();
  if (data?.value && typeof data.value === 'object' && !Array.isArray(data.value)) {
    return data.value as DocMap;
  }
  return {};
}

async function writeStore(docs: DocMap): Promise<void> {
  await getDb()
    .from('settings')
    .upsert({ key: STORE_KEY, value: docs, updated_at: new Date().toISOString() }, { onConflict: 'key' });
}

export async function GET() {
  try {
    const docs = await readStore();
    return NextResponse.json({ docs });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal membaca storan LapisQC' },
      { status: 500 }
    );
  }
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as { ops?: Op[] };
    const ops = Array.isArray(body?.ops) ? body.ops : [];
    const docs = await readStore();
    const nowIso = new Date().toISOString();

    for (const op of ops) {
      if (!op?.path || typeof op.path !== 'string') continue;
      if (op.type === 'delete') {
        delete docs[op.path];
      } else if (op.type === 'set') {
        const clean = replaceTimestamps(op.data, nowIso);
        docs[op.path] = op.merge && docs[op.path] ? { ...docs[op.path], ...clean } : clean;
      } else if (op.type === 'update') {
        const clean = replaceTimestamps(op.data, nowIso);
        docs[op.path] = { ...(docs[op.path] ?? {}), ...clean };
      }
    }

    await writeStore(docs);
    return NextResponse.json({ ok: true, count: Object.keys(docs).length });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Gagal menyimpan storan LapisQC' },
      { status: 500 }
    );
  }
}

function replaceTimestamps(obj: Record<string, unknown>, nowIso: string): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj ?? {})) {
    if (v && typeof v === 'object' && (v as any).__lapisqcServerTimestamp === true) {
      out[k] = nowIso;
    } else if (v !== undefined) {
      out[k] = v;
    }
  }
  return out;
}
