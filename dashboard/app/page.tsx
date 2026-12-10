import { db } from '@/lib/supabase';
import { decideApproval, deleteTask, retryTask } from './actions';
import { KillSwitchButton } from './components/KillSwitchButton';
import { AddProjectForm } from './components/AddProjectForm';
import { ProjectCardActions } from './components/ProjectCardActions';
import { AutoRefresh } from './components/AutoRefresh';
import { StoryboardStudio } from './components/StoryboardStudio';

export const dynamic = 'force-dynamic';

// Kadar anggaran kos Gemini Flash Lite (RM setiap 1 juta token gabungan)
const EST_MYR_PER_MILLION_TOKENS = 1.5;

function estimateMyr(tokens: number): number {
  return (tokens / 1_000_000) * EST_MYR_PER_MILLION_TOKENS;
}

function workerBadge(hb: { last_seen?: string } | null): { text: string; cls: string } {
  if (!hb?.last_seen) return { text: 'Offline (Belum berhubung)', cls: 'badge badge-red' };
  const ageSec = Math.max(0, Math.round((Date.now() - new Date(hb.last_seen).getTime()) / 1000));
  if (ageSec < 120) return { text: `Aktif (${ageSec}s lalu)`, cls: 'badge badge-green' };
  if (ageSec < 300) return { text: `Perlahan (${Math.round(ageSec / 60)}m lalu)`, cls: 'badge badge-yellow' };
  return { text: `Offline (>5m · ${Math.round(ageSec / 60)}m lalu)`, cls: 'badge badge-red' };
}

function projectStatusBadge(status: string): { label: string; cls: string } {
  if (status === 'active') return { label: 'Berjalan', cls: 'badge badge-green' };
  if (status === 'paused') return { label: 'Dijeda', cls: 'badge badge-yellow' };
  return { label: 'Pendaftaran Awal', cls: 'badge badge-slate' };
}

function extractVideoUrl(text: string): string | null {
  const m = text.match(/https:\/\/[^\s]+\.mp4/i);
  return m ? m[0] : null;
}

function extractImageUrls(text: string): string[] {
  const matches = text.match(/https:\/\/[^\s]+\.(?:png|jpg|jpeg|webp)/gi) ?? [];
  return Array.from(new Set(matches)).slice(0, 6);
}

function formatMyt(iso: string | null | undefined): string {
  if (!iso) return 'Belum pernah jalan';
  return new Date(iso).toLocaleString('ms-MY', { timeZone: 'Asia/Kuala_Lumpur' });
}

const TASK_LABELS: Record<string, string> = {
  onboard: 'Pendaftaran Awal (Imbas Web & 10 Idea)',
  site_sync: 'Semakan Kemas Kini Web Automatik',
  capture_app: 'Ambil Gambar & Analisis Mendalam App (PC)',
  research: 'Penyelidikan Kata Kunci & Komuniti',
  content: 'Penulisan Kapsyen & Skrip Video',
  video_gen: 'Render Video TikTok (FFmpeg PC)',
  payments_check: 'Semakan Pembayaran ToyyibPay',
  analyze: 'Analisis Prestasi Harian',
  publish: 'Terbit ke TikTok',
};

function taskStatusBadge(status: string): { label: string; cls: string } {
  switch (status) {
    case 'running':
      return { label: 'Sedang Berjalan', cls: 'badge badge-green' };
    case 'queued':
      return { label: 'Menunggu Giliran', cls: 'badge badge-slate' };
    case 'awaiting_approval':
      return { label: 'Menunggu Kelulusan Anda', cls: 'badge badge-yellow' };
    case 'done':
      return { label: 'Selesai', cls: 'badge badge-green' };
    case 'failed':
      return { label: 'Gagal', cls: 'badge badge-red' };
    case 'cancelled':
      return { label: 'Dibatalkan / Ditolak', cls: 'badge badge-slate' };
    default:
      return { label: status, cls: 'badge badge-slate' };
  }
}

function summarizeResult(result: any): string | null {
  if (!result || typeof result !== 'object') return null;
  if (typeof result.profile === 'string') return result.profile;
  if (typeof result.research === 'string') return result.research;
  if (typeof result.draft === 'string') return result.draft;
  if (result.video_url) return `Video siap: ${result.video_url}`;
  if (result.local_path) return `Fail video di PC: ${result.local_path}`;
  return JSON.stringify(result, null, 2);
}

export default async function Home() {
  const now = new Date();
  const mytOffsetMs = 8 * 60 * 60 * 1000;
  const mytNow = new Date(now.getTime() + mytOffsetMs);
  mytNow.setUTCHours(0, 0, 0, 0);
  const startTodayIso = new Date(mytNow.getTime() - mytOffsetMs).toISOString();
  const start7dIso = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const start30dIso = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();

  const [
    { data: projects },
    { data: approvals },
    { data: settingsRows },
    { data: usage30d },
    { data: failedTasks },
    { data: recentTasks },
    { data: auditRows },
    { data: profileRows },
  ] = await Promise.all([
    db.from('projects').select('*').order('created_at'),
    db.from('approvals').select('id, kind, summary, created_at, project_id, projects(name, url)').eq('decision', 'pending').order('created_at'),
    db.from('settings').select('key, value').in('key', ['global_paused', 'worker_heartbeat_cloud', 'worker_heartbeat_pc_video', 'worker_heartbeat']),
    db.from('usage').select('project_id, tokens_in, tokens_out, created_at').gte('created_at', start30dIso),
    db.from('tasks').select('id, kind, worker_role, error, updated_at, projects(name)').eq('status', 'failed').order('updated_at', { ascending: false }).limit(10),
    db.from('tasks').select('id, project_id, agent, kind, worker_role, status, error, result, updated_at, projects(name)').order('updated_at', { ascending: false }).limit(20),
    db.from('audit_log').select('id, actor, action, created_at, detail').order('created_at', { ascending: false }).limit(10),
    db.from('project_profiles').select('project_id, verified_facts'),
  ]);

  const storyboardByProject: Record<string, any> = {};
  for (const pr of profileRows ?? []) {
    if (pr.project_id && (pr.verified_facts as any)?.storyboard) {
      storyboardByProject[pr.project_id] = (pr.verified_facts as any).storyboard;
    }
  }

  const settingsMap = Object.fromEntries((settingsRows ?? []).map((r: any) => [r.key, r.value]));
  const paused = settingsMap.global_paused === true;
  const hbCloud = workerBadge(settingsMap.worker_heartbeat_cloud ?? settingsMap.worker_heartbeat ?? null);
  const hbPcVideo = workerBadge(settingsMap.worker_heartbeat_pc_video ?? null);

  let tokensToday = 0;
  let tokens7d = 0;
  let tokens30d = 0;
  const projectTokensToday: Record<string, number> = {};

  for (const r of usage30d ?? []) {
    const t = (r.tokens_in ?? 0) + (r.tokens_out ?? 0);
    tokens30d += t;
    if (r.created_at >= start7dIso) tokens7d += t;
    if (r.created_at >= startTodayIso) {
      tokensToday += t;
      if (r.project_id) {
        projectTokensToday[r.project_id] = (projectTokensToday[r.project_id] ?? 0) + t;
      }
    }
  }

  const lastRunByProject: Record<string, string> = {};
  for (const t of recentTasks ?? []) {
    if (t.project_id && !lastRunByProject[t.project_id]) {
      lastRunByProject[t.project_id] = t.updated_at;
    }
  }

  const activeProjectCount = (projects ?? []).filter((p: any) => p.status === 'active').length;
  const liveTasks = (recentTasks ?? []).filter((t: any) => t.status === 'running' || t.status === 'queued');
  const historyTasks = (recentTasks ?? []).filter((t: any) => t.status !== 'running' && t.status !== 'queued');

  return (
    <main className="container">
      <header className="header">
        <div>
          <h1 className="header-title">Hab Ejen Bersama FZ</h1>
          <span
            className="help"
            title="Mod Hibrid bermaksud pelayan awan Railway berjalan 24/7 untuk teks & pembayaran, manakala PC anda merender video apabila dihidupkan."
          >
            Mod Hibrid (Awan 24/7 + Studio Video PC)
          </span>
        </div>
        <div className="header-right">
          <AutoRefresh intervalMs={10000} />
          <KillSwitchButton paused={paused} activeProjectCount={activeProjectCount} />
          <img
            src="/logo-fz.jpg"
            alt="Logo Bersama FZ"
            width={48}
            height={48}
            style={{ borderRadius: '50%', objectFit: 'cover', border: '2px solid #e2e8f0', flexShrink: 0 }}
          />
        </div>
      </header>

      {paused && (
        <div className="card" style={{ borderColor: '#dc2626', background: '#fef2f2', color: '#991b1b' }}>
          <b>Semua ejen dihentikan buat sementara.</b> Tiada tugas baharu akan dijadualkan atau diproses sehingga anda tekan &quot;Sambung Semua Ejen&quot;.
        </div>
      )}

      {/* Kad Status Pemantauan & Kos */}
      <section className="status-grid">
        <div className="card" style={{ marginBottom: 0 }}>
          <div className="help" title="Pelayan awan Railway yang menjalankan penyelidikan, penulisan & semakan pembayaran 24 jam.">
            Pelayan Awan (Railway 24/7)
          </div>
          <div style={{ marginTop: 6 }}>
            <span className={hbCloud.cls}>{hbCloud.text}</span>
          </div>
        </div>

        <div className="card" style={{ marginBottom: 0 }}>
          <div className="help" title="Pekerja tempatan di PC anda yang merender video pendek TikTok menggunakan FFmpeg + VUZA (tools/vuza).">
            Studio Video PC + VUZA
          </div>
          <div style={{ marginTop: 6 }}>
            <span className={hbPcVideo.cls}>{hbPcVideo.text}</span>
          </div>
          <div className="help" style={{ marginTop: 6 }}>
            Enjin: <b>Playwright + FFmpeg + VUZA (MIT)</b>
          </div>
        </div>

        <div className="card" style={{ marginBottom: 0 }}>
          <div className="help" title="Jumlah token ialah unit teks yang diproses oleh AI Gemini. Anggaran kos berdasarkan kadar Flash Lite.">
            Penggunaan AI &amp; Anggaran Kos
          </div>
          <div style={{ fontSize: 13, marginTop: 6, lineHeight: 1.5 }}>
            <div>Hari ini: <b>{tokensToday.toLocaleString('ms-MY')}</b> (~RM{estimateMyr(tokensToday).toFixed(2)})</div>
            <div className="help">
              7 hari: {tokens7d.toLocaleString('ms-MY')} (~RM{estimateMyr(tokens7d).toFixed(2)}) · 30 hari: {tokens30d.toLocaleString('ms-MY')} (~RM{estimateMyr(tokens30d).toFixed(2)})
            </div>
          </div>
        </div>
      </section>

      {/* 1. Bahagian LIVE: Ejen Sedang Bekerja Sekarang */}
      <section>
        <h2>Ejen Sedang Bekerja Sekarang ({liveTasks.length})</h2>
        <div className="card audit-list" style={{ borderColor: liveTasks.length ? '#38bdf8' : '#e2e8f0' }}>
          {liveTasks.length ? (
            liveTasks.map((t: any) => {
              const st = taskStatusBadge(t.status);
              return (
                <div key={t.id} style={{ padding: 10, background: '#f0f9ff', border: '1px solid #bae6fd', borderRadius: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <b>{t.projects?.name ?? 'Sistem'}</b>
                    <span>· {TASK_LABELS[t.kind] ?? t.kind}</span>
                    <span className={st.cls}>{st.label}</span>
                  </div>
                  <div className="help" style={{ marginTop: 4 }}>
                    Pelaksana: {t.worker_role === 'pc-video' ? 'Studio Video PC' : 'Pelayan Awan (Railway)'} · Dikemas kini: {formatMyt(t.updated_at)}
                  </div>
                </div>
              );
            })
          ) : (
            <span className="help">
              Tiada tugas sedang berjalan pada saat ini (ejen bersedia menunggu tugas baharu atau jadual seterusnya).
            </span>
          )}
        </div>
      </section>

      {/* Inbox Kelulusan */}
      <section>
        <h2>Kelulusan Menunggu ({approvals?.length ?? 0})</h2>
        {approvals?.length ? (
          approvals.map((a: any) => {
            const videoUrl = a.kind === 'video' ? extractVideoUrl(a.summary) : null;
            const imageUrls = a.kind === 'storyboard' ? extractImageUrls(a.summary) : [];
            return (
              <div key={a.id} className="card">
                <p style={{ marginTop: 0 }}>
                  <b>{a.projects?.name}</b> · <span className="badge badge-slate">{a.kind}</span>
                </p>
                {videoUrl && (
                  <div style={{ marginBottom: 12 }}>
                    <video src={videoUrl} controls style={{ width: '100%', maxWidth: 280, borderRadius: 8, marginBottom: 8, display: 'block' }} />
                    {a.projects?.url && (
                      <div className="actions-row">
                        <a
                          href={
                            (a.project_id && storyboardByProject[a.project_id]?.play_store_url) ||
                            a.projects.url
                          }
                          target="_blank"
                          rel="noreferrer"
                          className="btn btn-primary"
                          style={{ textDecoration: 'none', display: 'inline-flex', alignItems: 'center', gap: 6 }}
                        >
                          {((a.project_id && storyboardByProject[a.project_id]?.play_store_url) ||
                            String(a.projects.url).includes('play.google.com'))
                            ? '▶ Dapatkan di Google Play Store'
                            : '🔗 Buka Pautan Aplikasi'}
                        </a>
                      </div>
                    )}
                  </div>
                )}
                {imageUrls.length > 0 && (
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(110px, 1fr))', gap: 8, marginBottom: 12 }}>
                    {imageUrls.map((imgUrl, idx) => (
                      <div key={imgUrl}>
                        <div className="help" style={{ marginBottom: 4 }}><b>Babak {idx + 1}</b></div>
                        <img
                          src={imgUrl}
                          alt={`Babak ${idx + 1}`}
                          style={{ width: '100%', aspectRatio: '9 / 16', objectFit: 'cover', borderRadius: 6, border: '1px solid #cbd5e1', display: 'block' }}
                        />
                      </div>
                    ))}
                  </div>
                )}
                <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 14, marginBottom: 12 }}>{a.summary}</pre>
                <div style={{ display: 'grid', gap: 10 }}>
                  <form action={decideApproval} style={{ display: 'grid', gap: 8 }}>
                    <input type="hidden" name="id" value={a.id} />
                    <input type="hidden" name="decision" value="approved" />
                    {(a.kind === 'content' || a.kind === 'video' || a.kind === 'storyboard') && (
                      <div className="field">
                        <label htmlFor={`edit-${a.id}`}>Sunting Skrip / Arahan Sebelum Lulus (Pilihan)</label>
                        <textarea
                          id={`edit-${a.id}`}
                          name="edited_summary"
                          rows={2}
                          placeholder="Kosongkan jika mahu guna skrip & susunan gambar asal di atas"
                        />
                      </div>
                    )}
                    <div>
                      <button type="submit" className="btn btn-success">
                        {a.kind === 'content'
                          ? 'Lulus & Render Video (PC)'
                          : a.kind === 'storyboard'
                            ? 'Lulus Gambar & Idea → Bina Jadi Video (PC)'
                            : a.kind === 'video'
                              ? 'Lulus & Hantar ke TikTok'
                              : 'Lulus'}
                      </button>
                    </div>
                  </form>

                  <form action={decideApproval} className="actions-row">
                    <input type="hidden" name="id" value={a.id} />
                    <input type="hidden" name="decision" value="rejected" />
                    <input
                      name="rejection_reason"
                      placeholder="Sebab tolak (pilihan — AI tidak akan ulang ayat ini)"
                      style={{ padding: '8px 10px', borderRadius: 6, border: '1px solid #cbd5e1', flex: 1, minWidth: 160 }}
                    />
                    <button type="submit" className="btn btn-danger-outline">
                      Tolak
                    </button>
                  </form>
                </div>
              </div>
            );
          })
        ) : (
          <div className="card">
            <span className="help">Tiada item menunggu kelulusan buat masa ini.</span>
          </div>
        )}
      </section>

      {/* Tugas Gagal */}
      {failedTasks && failedTasks.length > 0 && (
        <section>
          <h2>Tugas Gagal ({failedTasks.length})</h2>
          {failedTasks.map((t: any) => (
            <div key={t.id} className="card project-row" style={{ borderColor: '#fca5a5' }}>
              <div style={{ minWidth: 0, flex: 1 }}>
                <b>{t.projects?.name ?? 'Sistem'}</b> · <code>{t.kind}</code>{' '}
                <span className="help">({t.worker_role})</span>
                <div style={{ color: '#b91c1c', fontSize: 13, marginTop: 4, wordBreak: 'break-word' }}>{t.error}</div>
              </div>
              <form action={retryTask}>
                <input type="hidden" name="task_id" value={t.id} />
                <button type="submit" className="btn">Cuba Semula</button>
              </form>
            </div>
          ))}
        </section>
      )}

      {/* Senarai Projek */}
      <section>
        <h2>Senarai Projek ({projects?.length ?? 0})</h2>
        {projects?.length ? (
          projects.map((p: any) => {
            const st = projectStatusBadge(p.status);
            const usedTokens = projectTokensToday[p.id] ?? 0;
            const usedMyr = estimateMyr(usedTokens);
            const budgetMyr = Number(p.daily_budget_myr ?? 0);
            const pct = budgetMyr > 0 ? Math.min(100, Math.round((usedMyr / budgetMyr) * 100)) : 0;

            return (
              <div key={p.id} className="card">
                <div className="project-row">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <b>{p.name}</b>
                      <span className="help">({p.slug})</span>
                      <span className={st.cls}>{st.label}</span>
                    </div>
                    <div style={{ marginTop: 4, wordBreak: 'break-all' }}>
                      <a href={p.url} target="_blank" rel="noreferrer" style={{ color: '#0284c7', fontSize: 14 }}>
                        {p.url}
                      </a>
                    </div>
                    <div className="help" style={{ marginTop: 6 }}>
                      Jalan terakhir: {formatMyt(lastRunByProject[p.id])} · ToyyibPay:{' '}
                      {p.toyyibpay_category_code ? `Dipantau (${p.toyyibpay_category_code})` : 'Tidak dipantau'}
                    </div>
                    <div style={{ marginTop: 8 }}>
                      <div className="help">
                        Bajet Harian: <b>RM {usedMyr.toFixed(2)}</b> / {budgetMyr > 0 ? `RM ${budgetMyr.toFixed(2)} (${pct}%)` : 'Tiada had'}
                      </div>
                      {budgetMyr > 0 && (
                        <div className="progress-track">
                          <div
                            className="progress-bar"
                            style={{
                              width: `${pct}%`,
                              background: pct >= 90 ? '#dc2626' : pct >= 70 ? '#eab308' : '#16a34a',
                            }}
                          />
                        </div>
                      )}
                    </div>
                  </div>
                  <ProjectCardActions project={p} />
                </div>
                <StoryboardStudio
                  projectId={p.id}
                  projectName={p.name}
                  initialData={storyboardByProject[p.id] ?? null}
                />
              </div>
            );
          })
        ) : (
          <div className="card">
            <span className="help">Belum ada projek didaftarkan. Tambah aplikasi pertama anda di bawah.</span>
          </div>
        )}
      </section>

      {/* Borang Tambah Aplikasi (Tersembunyi di sebalik 1 butang supaya rapi) */}
      <section>
        <AddProjectForm />
      </section>

      {/* 2. Bahagian BAWAH: Rekod Kerja Ejen (Selesai, Gagal & Ditolak) */}
      <section>
        <h2>Rekod Kerja Ejen ({historyTasks.length})</h2>
        <div className="card audit-list">
          {historyTasks.length ? (
            historyTasks.slice(0, 15).map((t: any) => {
              const st = taskStatusBadge(t.status);
              const outputText = summarizeResult(t.result);
              const canDelete = t.status === 'cancelled' || t.status === 'failed';
              return (
                <div key={t.id} style={{ padding: 10, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8 }}>
                  <div className="project-row" style={{ alignItems: 'center' }}>
                    <div style={{ minWidth: 0, flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                        <b>{t.projects?.name ?? 'Sistem'}</b>
                        <span>· {TASK_LABELS[t.kind] ?? t.kind}</span>
                        <span className={st.cls}>{st.label}</span>
                      </div>
                      <div className="help" style={{ marginTop: 4 }}>
                        Pelaksana: {t.worker_role === 'pc-video' ? 'Studio Video PC' : 'Pelayan Awan (Railway)'} · Dikemas kini: {formatMyt(t.updated_at)}
                      </div>
                      {t.error && (
                        <div style={{ color: '#b91c1c', fontSize: 12, marginTop: 4, wordBreak: 'break-word' }}>
                          Ralat: {t.error}
                        </div>
                      )}
                    </div>
                    <div className="actions-row">
                      {t.status === 'failed' && (
                        <form action={retryTask}>
                          <input type="hidden" name="task_id" value={t.id} />
                          <button type="submit" className="btn">Cuba Semula</button>
                        </form>
                      )}
                      {canDelete && (
                        <form action={deleteTask}>
                          <input type="hidden" name="task_id" value={t.id} />
                          <button type="submit" className="btn btn-danger-outline">Padam</button>
                        </form>
                      )}
                    </div>
                  </div>
                  {outputText && (
                    <details style={{ marginTop: 8 }}>
                      <summary style={{ cursor: 'pointer', fontSize: 13, color: '#0284c7', fontWeight: 500 }}>
                        Lihat Hasil Kerja Ejen
                      </summary>
                      <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13, marginTop: 8, padding: 10, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 6 }}>
                        {outputText.slice(0, 2500)}
                      </pre>
                    </details>
                  )}
                </div>
              );
            })
          ) : (
            <span className="help">Belum ada rekod kerja yang selesai atau ditolak.</span>
          )}
        </div>
      </section>

      {/* Log Aktiviti Terkini */}
      <section>
        <h2>Log Aktiviti Terkini</h2>
        <div className="card audit-list">
          {auditRows?.length ? (
            auditRows.map((a: any) => (
              <div key={a.id} className="audit-item">
                <div>
                  <b>{a.actor}</b> · <code>{a.action}</code>
                </div>
                <span className="help">{formatMyt(a.created_at)}</span>
              </div>
            ))
          ) : (
            <span className="help">Belum ada rekod aktiviti.</span>
          )}
        </div>
      </section>
    </main>
  );
}
