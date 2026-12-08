import { db } from '@/lib/supabase';
import { addProject, decideApproval, retryTask, toggleKillSwitch, toggleProjectPause } from './actions';

export const dynamic = 'force-dynamic';

const card: React.CSSProperties = {
  background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, padding: 16, marginBottom: 12,
};
const btn: React.CSSProperties = {
  padding: '6px 12px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer',
};

function formatHeartbeat(hb: { worker_id?: string; last_seen?: string } | null): string {
  if (!hb?.last_seen) return 'Belum berhubung';
  const ageSec = Math.round((Date.now() - new Date(hb.last_seen).getTime()) / 1000);
  const label = ageSec < 120 ? 'Aktif' : 'Offline';
  return `${label} (${ageSec}s lalu)`;
}

function extractVideoUrl(text: string): string | null {
  const m = text.match(/https:\/\/[^\s]+\.mp4/i);
  return m ? m[0] : null;
}

export default async function Home() {
  const now = new Date();
  const mytOffsetMs = 8 * 60 * 60 * 1000;
  const mytNow = new Date(now.getTime() + mytOffsetMs);
  mytNow.setUTCHours(0, 0, 0, 0);
  const startTodayIso = new Date(mytNow.getTime() - mytOffsetMs).toISOString();

  const [
    { data: projects },
    { data: approvals },
    { data: settingsRows },
    { data: usageRows },
    { data: failedTasks },
  ] = await Promise.all([
    db.from('projects').select('*').order('created_at'),
    db.from('approvals').select('id, kind, summary, created_at, projects(name)').eq('decision', 'pending').order('created_at'),
    db.from('settings').select('key, value').in('key', ['global_paused', 'worker_heartbeat_cloud', 'worker_heartbeat_pc_video', 'worker_heartbeat']),
    db.from('usage').select('tokens_in, tokens_out').gte('created_at', startTodayIso),
    db.from('tasks').select('id, kind, worker_role, error, updated_at, projects(name)').eq('status', 'failed').order('updated_at', { ascending: false }).limit(10),
  ]);

  const settingsMap = Object.fromEntries((settingsRows ?? []).map((r: any) => [r.key, r.value]));
  const paused = settingsMap.global_paused === true;
  const hbCloud = settingsMap.worker_heartbeat_cloud ?? settingsMap.worker_heartbeat ?? null;
  const hbPcVideo = settingsMap.worker_heartbeat_pc_video ?? null;
  const tokensToday = (usageRows ?? []).reduce((s: number, r: any) => s + (r.tokens_in ?? 0) + (r.tokens_out ?? 0), 0);

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 960, margin: '0 auto', padding: 24 }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16, flexWrap: 'wrap', gap: 12 }}>
        <div>
          <h1 style={{ margin: 0 }}>Hab Agent (Mod Hybrid)</h1>
          <small style={{ color: '#475569', display: 'block', marginTop: 4 }}>
            Railway Cloud 24/7: <b>{formatHeartbeat(hbCloud)}</b> · PC Video Studio: <b>{formatHeartbeat(hbPcVideo)}</b> · Token hari ini: <b>{tokensToday.toLocaleString('ms-MY')}</b>
          </small>
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
          <form action={toggleKillSwitch}>
            <button type="submit" style={{
              ...btn, background: paused ? '#16a34a' : '#dc2626', color: '#fff', border: 0, padding: '8px 14px',
            }}>
              {paused ? 'Sambung semua agent' : 'Henti SEMUA agent'}
            </button>
          </form>
          <img
            src="/logo-fz.jpg"
            alt="Bersama FZ"
            width={56}
            height={56}
            style={{ borderRadius: '50%', objectFit: 'cover', border: '2px solid #e2e8f0' }}
          />
        </div>
      </header>

      {paused && <div style={{ ...card, borderColor: '#dc2626' }}>Semua agent dihentikan. Tiada tugas baru akan dijadualkan atau diambil.</div>}

      <section>
        <h2>Kelulusan menunggu ({approvals?.length ?? 0})</h2>
        {approvals?.length ? approvals.map((a: any) => {
          const videoUrl = a.kind === 'video' ? extractVideoUrl(a.summary) : null;
          return (
            <div key={a.id} style={card}>
              <p style={{ marginTop: 0 }}>
                <b>{a.projects?.name}</b> · <small style={{ textTransform: 'uppercase' }}>{a.kind}</small>
              </p>
              {videoUrl && (
                <video src={videoUrl} controls style={{ maxWidth: 260, borderRadius: 8, marginBottom: 12, display: 'block' }} />
              )}
              <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', marginBottom: 12 }}>{a.summary}</pre>
              <form action={decideApproval} style={{ display: 'grid', gap: 8 }}>
                <input type="hidden" name="id" value={a.id} />
                {(a.kind === 'content' || a.kind === 'video') && (
                  <textarea
                    name="edited_summary"
                    rows={2}
                    placeholder="Sunting skrip/caption sebelum lulus (pilihan — kosongkan jika kekal asal)"
                    style={{ padding: 8, borderRadius: 6, border: '1px solid #cbd5e1', fontFamily: 'inherit' }}
                  />
                )}
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <button name="decision" value="approved" style={{ ...btn, background: '#16a34a', color: '#fff', border: 0 }}>
                    {a.kind === 'content' ? 'Lulus & Render Video (PC)' : a.kind === 'video' ? 'Lulus & Hantar ke TikTok' : 'Lulus'}
                  </button>
                  <input
                    name="rejection_reason"
                    placeholder="Sebab tolak (pilihan)"
                    style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid #cbd5e1', flex: 1, minWidth: 180 }}
                  />
                  <button name="decision" value="rejected" style={{ ...btn, color: '#dc2626' }}>Tolak</button>
                </div>
              </form>
            </div>
          );
        }) : <p>Tiada kelulusan menunggu.</p>}
      </section>

      {failedTasks && failedTasks.length > 0 && (
        <section>
          <h2>Tugas Gagal ({failedTasks.length})</h2>
          {failedTasks.map((t: any) => (
            <div key={t.id} style={{ ...card, borderColor: '#fca5a5', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
              <div>
                <b>{t.projects?.name ?? 'Sistem'}</b> · <code>{t.kind}</code> <small>({t.worker_role})</small>
                <div style={{ color: '#b91c1c', fontSize: 13 }}>{t.error}</div>
              </div>
              <form action={retryTask}>
                <input type="hidden" name="task_id" value={t.id} />
                <button type="submit" style={btn}>Cuba Semula</button>
              </form>
            </div>
          ))}
        </section>
      )}

      <section>
        <h2>Projek</h2>
        {projects?.length ? projects.map((p: any) => (
          <div key={p.id} style={{ ...card, display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
            <div>
              <b>{p.name}</b> <small>({p.slug})</small> · status: <b>{p.status}</b>
              <div><a href={p.url} target="_blank" rel="noreferrer">{p.url}</a></div>
              <small>
                ENV rahsia: <code>{p.secret_env_key}</code> · kategori: {p.toyyibpay_category_code ?? '—'} · bajet: RM{p.daily_budget_myr}
              </small>
            </div>
            {(p.status === 'active' || p.status === 'paused') && (
              <form action={toggleProjectPause}>
                <input type="hidden" name="project_id" value={p.id} />
                <input type="hidden" name="status" value={p.status} />
                <button type="submit" style={btn}>
                  {p.status === 'active' ? 'Jeda' : 'Aktifkan'}
                </button>
              </form>
            )}
          </div>
        )) : <p>Belum ada projek. Tambah di bawah.</p>}
      </section>

      <section>
        <h2>Tambah app baru</h2>
        <form action={addProject} style={{ ...card, display: 'grid', gap: 8, gridTemplateColumns: '1fr 1fr' }}>
          <input name="slug" placeholder="slug (cth: snap-stok-ai-fqx6)" required style={{ padding: 8 }} />
          <input name="name" placeholder="Nama app" style={{ padding: 8 }} />
          <input name="url" placeholder="https://xxx.vercel.app" required style={{ padding: 8, gridColumn: '1 / -1' }} />
          <input name="category" placeholder="Kod kategori ToyyibPay" style={{ padding: 8 }} />
          <input name="budget" type="number" step="0.01" min="0" placeholder="Bajet harian (RM)" style={{ padding: 8 }} />
          <button type="submit" style={{ ...btn, gridColumn: '1 / -1' }}>Daftar app & mula onboarding</button>
        </form>
      </section>
    </main>
  );
}
