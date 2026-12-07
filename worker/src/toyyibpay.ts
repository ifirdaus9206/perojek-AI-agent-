import { Project } from './db.js';
import { NonRetryableError } from './errors.js';

// BACA SAHAJA. Jangan tambah panggilan yang mencipta, mengubah, atau memproses bayaran.
export async function fetchRecentPayments(p: Project): Promise<Array<{ amount?: number | string }>> {
  const secret = process.env[p.secret_env_key];
  if (!secret) {
    throw new NonRetryableError(`Env ${p.secret_env_key} belum ditetapkan di worker`);
  }

  const endpoint = process.env.TOYYIBPAY_TX_ENDPOINT;
  // TODO (Fasa 2): sahkan endpoint dan nama parameter dalam dokumentasi rasmi ToyyibPay sebelum produksi
  if (!endpoint || endpoint.startsWith('sahkan')) {
    throw new NonRetryableError('TOYYIBPAY_TX_ENDPOINT belum disahkan');
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    signal: AbortSignal.timeout(15_000),
    body: new URLSearchParams({
      userSecretKey: secret,
      categoryCode: p.toyyibpay_category_code ?? '',
    }),
  });
  if (!res.ok) throw new Error(`ToyyibPay respons ${res.status}`);
  const json = await res.json();
  return Array.isArray(json) ? json : [];
}
