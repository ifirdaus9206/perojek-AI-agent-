import { db } from './db.js';

const SCHEDULE = [
  { kind: 'site_sync', period: 'day', priority: 25, workerRole: 'cloud' },
  { kind: 'capture_app', period: 'day', priority: 40, workerRole: 'pc-video' },
  { kind: 'research', period: 'day', priority: 60, workerRole: 'cloud' },
  { kind: 'content', period: 'day', priority: 50, workerRole: 'cloud' },
  { kind: 'payments_check', period: 'hour', priority: 30, workerRole: 'cloud' },
  { kind: 'analyze', period: 'day', priority: 70, workerRole: 'cloud' },
] as const;

function periodKey(period: 'day' | 'hour', timeZone = 'Asia/Kuala_Lumpur'): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    hour12: false,
  }).formatToParts(new Date());

  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '00';
  const datePart = `${get('year')}-${get('month')}-${get('day')}`;
  return period === 'hour' ? `${datePart}T${get('hour')}` : datePart;
}

// Hanya projek yang sudah diluluskan (status active) dijadualkan.
// Pemantauan pembayaran (payments_check) HANYA dijadualkan untuk projek yang ada toyyibpay_category_code.
export async function schedule() {
  const { data: projects, error } = await db
    .from('projects')
    .select('id, timezone, toyyibpay_category_code')
    .eq('status', 'active');
  if (error) throw error;

  for (const p of projects ?? []) {
    const tz = p.timezone || 'Asia/Kuala_Lumpur';
    const hasToyyibPay = Boolean(p.toyyibpay_category_code && p.toyyibpay_category_code.trim());

    for (const s of SCHEDULE) {
      if (s.kind === 'payments_check' && !hasToyyibPay) {
        continue;
      }

      const dedupeKey = `${s.kind}:${periodKey(s.period, tz)}`;

      // Bergantung pada indeks unik (project_id, kind, dedupe_key) untuk elak race condition
      const { error: insertErr } = await db.from('tasks').insert({
        project_id: p.id,
        agent: s.kind,
        kind: s.kind,
        worker_role: s.workerRole,
        priority: s.priority,
        dedupe_key: dedupeKey,
        payload: { dedupe: dedupeKey },
      });

      // Abaikan kod 23505 (unique_violation) kerana tugas tempoh ini sudah wujud
      if (insertErr && insertErr.code !== '23505') {
        throw insertErr;
      }
    }
  }
}
