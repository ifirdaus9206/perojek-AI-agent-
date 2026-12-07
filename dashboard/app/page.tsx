import { db } from '@/lib/supabase';
import { addProject, decideApproval, toggleKillSwitch, toggleProjectPause } from './actions';

export const dynamic = 'force-dynamic';

const card: React.CSSProperties = {
  background: '#fff', border: '1px solid #e2e8f0', borderRadius: 8, padding: 16, marginBottom: 12,
};
const btn: React.CSSProperties = {
  padding: '6px 12px', borderRadius: 6, border: '1px solid #cbd5e1', background: '#fff', cursor: 'pointer',
};

export default async function Home() {
  const [{ data: projects }, { data: approvals }, { data: sw }, { data: hb }] = await Promise.all([
    db.from('projects').select('*').order('created_at'),
    db.from('approvals').select('id, kind, summary, created_at, projects(name)').eq('decision', 'pending').order('created_at'),
    db.from('settings').select('value').eq('key', 'global_paused').maybeSingle(),
    db.from('settings').select('value').eq('key', 'worker_heartbeat').maybeSingle(),
  ]);
  const paused = sw?.value === true;
  const heartbeat = hb?.value as { worker_id?: string; last_seen?: string } | null;

  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 960, margin: '0 auto', padding: 24 }}>
      <header style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
        <div>
          <h1 style={{ margin: 0 }}>Hab Agent</h1>
          <small style={{ color: '#475569' }}>
            Worker: {heartbeat?.last_seen ? `Aktif (${heartbeat.worker_id} · ${new Date(heartbeat.last_seen).toLocaleString('ms-MY')})` : 'Belum berhubung'}
          </small>
        </div>
        <form action={toggleKillSwitch}>
          <button type="submit" style={{
            ...btn, background: paused ? '#16a34a' : '#dc2626', color: '#fff', border: 0, padding: '8px 14px',
          }}>
            {paused ? 'Sambung semua agent' : 'Henti SEMUA agent'}
          </button>
        </form>
      </header>

      {paused && <div style={{ ...card, borderColor: '#dc2626' }}>Semua agent dihentikan. Tiada tugas baru akan dijadualkan atau diambil.</div>}

      <section>
        <h2>Kelulusan menunggu ({approvals?.length ?? 0})</h2>
        {approvals?.length ? approvals.map((a: any) => (
          <div key={a.id} style={card}>
            <p style={{ marginTop: 0 }}>
              <b>{a.projects?.name}</b> · <small>{a.kind}</small>
            </p>
            <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit' }}>{a.summary}</pre>
            <form action={decideApproval} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
              <input type="hidden" name="id" value={a.id} />
              <button name="decision" value="approved" style={{ ...btn, background: '#16a34a', color: '#fff', border: 0 }}>Lulus</button>
              <input
                name="rejection_reason"
                placeholder="Sebab tolak (pilihan)"
                style={{ padding: '6px 8px', borderRadius: 6, border: '1px solid #cbd5e1', flex: 1, minWidth: 180 }}
              />
              <button name="decision" value="rejected" style={{ ...btn, color: '#dc2626' }}>Tolak</button>
            </form>
          </div>
        )) : <p>Tiada kelulusan menunggu.</p>}
      </section>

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
