// Penyesuai storan Supabase yang 100% serasi dengan antara muka Firestore untuk LapisQC Studio

type DocMap = Record<string, Record<string, unknown>>;

export type CollectionRef = { __type: 'collection'; path: string };
export type DocRef = { __type: 'doc'; path: string; id: string };
export type WhereConstraint = { __type: 'where'; field: string; op: string; value: unknown };
export type LimitConstraint = { __type: 'limit'; n: number };
export type QueryConstraint = WhereConstraint | LimitConstraint;
export type QueryRef = { __type: 'query'; path: string; constraints: QueryConstraint[] };

export type DocSnap = {
  id: string;
  ref: DocRef;
  exists: () => boolean;
  data: () => Record<string, unknown>;
};

export type QuerySnap = {
  docs: DocSnap[];
  empty: boolean;
  size: number;
};

let cache: DocMap = {};
let loaded = false;
let loadPromise: Promise<void> | null = null;
const listeners = new Set<() => void>();

function notifyAll() {
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore subscriber error
    }
  }
}

async function ensureLoaded(): Promise<void> {
  if (loaded) return;
  if (!loadPromise) {
    loadPromise = fetch('/api/lapisqc/store', { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { docs: {} }))
      .then((j) => {
        if (j?.docs && typeof j.docs === 'object') {
          cache = { ...j.docs, ...cache };
        }
        loaded = true;
        notifyAll();
      })
      .catch(() => {
        loaded = true;
      });
  }
  await loadPromise;
}

function resolveTimestamps(obj: Record<string, unknown>): Record<string, unknown> {
  const nowIso = new Date().toISOString();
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

async function persistOps(ops: Array<Record<string, unknown>>): Promise<void> {
  const res = await fetch('/api/lapisqc/store', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ops }),
  });
  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Gagal simpan ke Supabase: ${txt || res.status}`);
  }
}

function joinPath(segments: string[]): string {
  return segments
    .flatMap((s) => String(s).split('/'))
    .filter(Boolean)
    .join('/');
}

function autoId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID().replace(/-/g, '').slice(0, 20);
  }
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
}

export function serverTimestamp() {
  return { __lapisqcServerTimestamp: true };
}

export function collection(_dbOrParent: unknown, ...segments: string[]): CollectionRef {
  const base =
    _dbOrParent && typeof _dbOrParent === 'object' && 'path' in (_dbOrParent as any)
      ? [String((_dbOrParent as any).path)]
      : [];
  return { __type: 'collection', path: joinPath([...base, ...segments]) };
}

export function doc(dbOrCollection: unknown, ...segments: string[]): DocRef {
  if (dbOrCollection && typeof dbOrCollection === 'object' && (dbOrCollection as any).__type === 'collection') {
    const colPath = (dbOrCollection as CollectionRef).path;
    const id = segments[0] ? String(segments[0]) : autoId();
    return { __type: 'doc', path: joinPath([colPath, id]), id };
  }
  const full = joinPath(segments);
  const parts = full.split('/');
  return { __type: 'doc', path: full, id: parts[parts.length - 1] || autoId() };
}

export function where(field: string, op: string, value: unknown): WhereConstraint {
  return { __type: 'where', field, op, value };
}

export function limit(n: number): LimitConstraint {
  return { __type: 'limit', n };
}

export function query(col: CollectionRef | QueryRef, ...constraints: QueryConstraint[]): QueryRef {
  const existing = col.__type === 'query' ? col.constraints : [];
  return { __type: 'query', path: col.path, constraints: [...existing, ...constraints] };
}

function runQuery(target: CollectionRef | QueryRef): QuerySnap {
  const colPath = target.path;
  const colDepth = colPath.split('/').filter(Boolean).length;
  const prefix = `${colPath}/`;
  let matches: DocSnap[] = [];

  for (const [fullPath, data] of Object.entries(cache)) {
    if (!fullPath.startsWith(prefix)) continue;
    const parts = fullPath.split('/').filter(Boolean);
    if (parts.length !== colDepth + 1) continue;
    const id = parts[parts.length - 1];
    matches.push({
      id,
      ref: { __type: 'doc', path: fullPath, id },
      exists: () => true,
      data: () => ({ ...data }),
    });
  }

  const constraints = target.__type === 'query' ? target.constraints : [];
  for (const c of constraints) {
    if (c.__type === 'where') {
      matches = matches.filter((m) => {
        const val = m.data()[c.field];
        if (c.op === '==') return val === c.value;
        if (c.op === '!=') return val !== c.value;
        return true;
      });
    } else if (c.__type === 'limit') {
      matches = matches.slice(0, c.n);
    }
  }

  return { docs: matches, empty: matches.length === 0, size: matches.length };
}

export function onSnapshot(
  target: CollectionRef | QueryRef,
  onNext: (snap: QuerySnap) => void,
  _onError?: (err: unknown) => void
): () => void {
  const emit = () => onNext(runQuery(target));
  listeners.add(emit);
  if (loaded) {
    queueMicrotask(emit);
  } else {
    void ensureLoaded().then(emit);
  }
  return () => {
    listeners.delete(emit);
  };
}

export async function getDocs(target: CollectionRef | QueryRef): Promise<QuerySnap> {
  await ensureLoaded();
  return runQuery(target);
}

export async function setDoc(
  ref: DocRef,
  data: Record<string, unknown>,
  options?: { merge?: boolean }
): Promise<void> {
  await ensureLoaded();
  const clean = resolveTimestamps(data);
  cache[ref.path] = options?.merge && cache[ref.path] ? { ...cache[ref.path], ...clean } : clean;
  notifyAll();
  await persistOps([{ type: 'set', path: ref.path, data: clean, merge: Boolean(options?.merge) }]);
}

export async function updateDoc(ref: DocRef, data: Record<string, unknown>): Promise<void> {
  await ensureLoaded();
  const clean = resolveTimestamps(data);
  cache[ref.path] = { ...(cache[ref.path] ?? {}), ...clean };
  notifyAll();
  await persistOps([{ type: 'update', path: ref.path, data: clean }]);
}

export async function deleteDoc(ref: DocRef): Promise<void> {
  await ensureLoaded();
  delete cache[ref.path];
  notifyAll();
  await persistOps([{ type: 'delete', path: ref.path }]);
}

export function writeBatch(_db: unknown) {
  const ops: Array<Record<string, unknown>> = [];
  return {
    set(ref: DocRef, data: Record<string, unknown>, options?: { merge?: boolean }) {
      const clean = resolveTimestamps(data);
      ops.push({ type: 'set', path: ref.path, data: clean, merge: Boolean(options?.merge) });
    },
    update(ref: DocRef, data: Record<string, unknown>) {
      const clean = resolveTimestamps(data);
      ops.push({ type: 'update', path: ref.path, data: clean });
    },
    delete(ref: DocRef) {
      ops.push({ type: 'delete', path: ref.path });
    },
    async commit() {
      await ensureLoaded();
      for (const op of ops) {
        const p = String(op.path);
        if (op.type === 'delete') delete cache[p];
        else if (op.type === 'set') {
          cache[p] = op.merge && cache[p] ? { ...cache[p], ...(op.data as any) } : { ...(op.data as any) };
        } else if (op.type === 'update') {
          cache[p] = { ...(cache[p] ?? {}), ...(op.data as any) };
        }
      }
      notifyAll();
      if (ops.length) await persistOps(ops);
    },
  };
}
