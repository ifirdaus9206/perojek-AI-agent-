'use client';

import { useState, useTransition } from 'react';
import {
  clearProjectTasks,
  decideApproval,
  deleteStoryboardImage,
  deleteTask,
  deleteVideoAsset,
  retryTask,
  toggleProjectAutoDaily,
  toggleVideoPosted,
  triggerCaptureApp,
} from '../actions';
import { KillSwitchButton } from './KillSwitchButton';
import { AddProjectForm } from './AddProjectForm';
import { ProjectCardActions } from './ProjectCardActions';
import { AutoRefresh } from './AutoRefresh';
import { StoryboardStudio, type StoryboardData } from './StoryboardStudio';

const TASK_LABELS: Record<string, string> = {
  onboard: 'Pendaftaran Awal',
  site_sync: 'Semakan Web Automatik',
  capture_app: 'Jana 2 Babak Cerita 16s (PC)',
  archive_day: 'Simpan ke Fail Hari Projek (PC)',
  research: 'Penyelidikan Pasaran',
  content: 'Penulisan Skrip & Kapsyen',
  video_gen: 'Render Video TikTok (PC)',
  payments_check: 'Semakan ToyyibPay',
  analyze: 'Analisis Harian',
  publish: 'Terbit ke TikTok',
};

function taskBadge(status: string): { label: string; cls: string } {
  switch (status) {
    case 'running': return { label: 'Sedang Jalan', cls: 'badge badge-green' };
    case 'queued': return { label: 'Menunggu', cls: 'badge badge-slate' };
    case 'awaiting_approval': return { label: 'Tunggu Lulus', cls: 'badge badge-yellow' };
    case 'done': return { label: 'Selesai', cls: 'badge badge-green' };
    case 'failed': return { label: 'Gagal', cls: 'badge badge-red' };
    case 'cancelled': return { label: 'Ditolak', cls: 'badge badge-slate' };
    default: return { label: status, cls: 'badge badge-slate' };
  }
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
  if (!iso) return '—';
  return new Date(iso).toLocaleString('ms-MY', { timeZone: 'Asia/Kuala_Lumpur' });
}

function downloadHref(url: string, name: string): string {
  return `/api/download?url=${encodeURIComponent(url)}&name=${encodeURIComponent(name)}`;
}

function parseViralPack(rawCaption: string) {
  const text = String(rawCaption || '');
  const scoreMatch = text.match(/\[SKOR_VIRAL:(\d+)\/10\]/i);
  const reviewMatch = text.match(/\[ULASAN:([^\]]+)\]/i);
  const bizMatch = text.match(/\[TAG_BISNES:([^\]]+)\]/i);
  const mixMatch = text.match(/\[TAG_CAMPURAN:([^\]]+)\]/i);

  const score = scoreMatch ? Math.max(1, Math.min(10, Number(scoreMatch[1]))) : 8;
  const review =
    reviewMatch?.[1]?.trim() ||
    'Gabungan ayat psiko sentap bersama hashtag bisnes & hashtag umum FYP Malaysia untuk meluaskan capaian tontonan.';
  const bizTags =
    bizMatch?.[1]?.trim() ||
    '#bisnesonline #usahawanmalaysia #peniagamalaysia #tipniaga #affiliatemalaysia';
  const mixTags =
    mixMatch?.[1]?.trim() ||
    '#fypmalaysia #tiktokmalaysia #ceritakita #tipshidup #malaysiatiktok';

  const cleanBody = text
    .replace(/^\[HARI \d+\]\s*/i, '')
    .replace(/\[SKOR_VIRAL:[^\]]+\]/gi, '')
    .replace(/\[ULASAN:[^\]]+\]/gi, '')
    .replace(/\[TAG_BISNES:[^\]]+\]/gi, '')
    .replace(/\[TAG_CAMPURAN:[^\]]+\]/gi, '')
    .trim();

  const hasLink = cleanBody.includes('fzhab.online');
  const hasHash = cleanBody.includes('#');
  const fullCopy = [
    cleanBody || 'Tonton sampai habis — cara pintar jimat masa & naikkan jualan hari ini!',
    hasLink ? '' : '👉 https://fzhab.online',
    hasHash ? '' : `${bizTags} ${mixTags}`,
  ]
    .filter(Boolean)
    .join('\n\n');

  return { score, review, bizTags, mixTags, fullCopy };
}

export type WorkspaceProps = {
  paused: boolean;
  hbCloud: { text: string; cls: string };
  hbPcVideo: { text: string; cls: string };
  tokensToday: number;
  tokensYesterday: number;
  tokens7d: number;
  tokens30d: number;
  estTodayMyr: number;
  estYesterdayMyr: number;
  est7dMyr: number;
  est30dMyr: number;
  projects: any[];
  approvals: any[];
  tasks: any[];
  videoAssets: any[];
  auditRows: any[];
  paymentOrders: any[];
  totalPaidMyr: number;
  storyboardByProject: Record<string, StoryboardData>;
  priceByProject: Record<string, { price_myr: number; price_cycle: string }>;
  tiersByProject: Record<string, Array<{ name: string; price_myr: number; cycle: string }>>;
  autoDailyByProject: Record<string, boolean>;
  projectMyrToday: Record<string, number>;
  projectMyrYesterday: Record<string, number>;
  lastRunByProject: Record<string, string>;
};

export function MobileWorkspace(props: WorkspaceProps) {
  const [selectedProjectId, setSelectedProjectId] = useState<string>(props.projects[0]?.id ?? '');
  const [tab, setTab] = useState<'home' | 'studio' | 'media' | 'tasks' | 'projects'>('home');
  const [videoFilter, setVideoFilter] = useState<'all' | 'unposted' | 'posted'>('all');
  const [characterStyle, setCharacterStyle] = useState<'human' | 'cat'>('cat');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [postModalVideo, setPostModalVideo] = useState<{ id: string; label: string; caption: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const activeProject =
    props.projects.find((p) => p.id === selectedProjectId) ?? props.projects[0] ?? null;
  const activeProjectId = activeProject?.id ?? '';

  // Semua data ditapis khusus untuk PROJEK YANG DIPILIH SAHAJA (projek lain duduk di ruang tersendiri!)
  const projApprovals = props.approvals.filter((a) => !activeProjectId || a.project_id === activeProjectId);
  const projTasks = props.tasks.filter((t) => !activeProjectId || t.project_id === activeProjectId);
  const projLiveTasks = projTasks.filter((t) => t.status === 'running' || t.status === 'queued');
  const projHistoryTasks = projTasks.filter((t) => t.status !== 'running' && t.status !== 'queued');
  // Asingkan sepenuhnya: tab 'Video Siap' HANYA papar video yang SUDAH DILULUSKAN / SUDAH POS (siap muat turun!)
  const projVideos = props.videoAssets.filter(
    (v) =>
      v.project_id === activeProjectId &&
      v.video_url &&
      (v.status === 'approved' || v.status === 'published')
  );
  const unpostedCount = projVideos.filter((v) => v.status !== 'published').length;
  const postedCount = projVideos.filter((v) => v.status === 'published').length;
  const filteredVideos = projVideos.filter((v) => {
    if (videoFilter === 'unposted') return v.status !== 'published';
    if (videoFilter === 'posted') return v.status === 'published';
    return true;
  });
  const projStoryboard = activeProjectId ? props.storyboardByProject[activeProjectId] ?? null : null;
  const projImages = projStoryboard?.scenes ?? [];
  const activeProjectCount = props.projects.filter((p) => p.status === 'active').length;

  function handleQuickGenerateStory() {
    if (!activeProjectId) return;
    const styleLabel = characterStyle === 'cat' ? '🐱 Kucing Lucu' : '👤 Orang';
    if (
      !window.confirm(
        `Jana 2 babak imej (${styleLabel}) & skrip 16 saat baharu untuk "${activeProject?.name ?? 'projek ini'}"?`
      )
    ) {
      return;
    }
    const fd = new FormData();
    fd.set('project_id', activeProjectId);
    fd.set('character_style', characterStyle);
    startTransition(() => {
      void triggerCaptureApp(fd);
    });
  }

  function handleCopyCaption(id: string, rawCaption: string) {
    const pack = parseViralPack(rawCaption);
    navigator.clipboard?.writeText(pack.fullCopy).then(() => {
      setCopiedId(id);
      setTimeout(() => setCopiedId((cur) => (cur === id ? null : cur)), 2000);
    }).catch(() => {});
  }

  return (
    <main className="container">
      {/* Header Ringkas Gaya Aplikasi Mobile */}
      <header className="header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <img
            src="/logo-fz.png?v=7"
            alt="Logo Rasmi Bersama FZ"
            width={44}
            height={44}
            style={{ borderRadius: '50%', objectFit: 'contain', flexShrink: 0 }}
          />
          <div>
            <h1 className="header-title">Hab Ejen Bersama FZ</h1>
            <span className="help">Mod Hibrid · Awan 24/7 + Studio PC</span>
          </div>
        </div>
        <div className="actions-row" style={{ gap: 6 }}>
          <button
            type="button"
            onClick={() => setTab('studio')}
            className="btn"
            style={{
              fontSize: 12,
              padding: '6px 10px',
              background: tab === 'studio' ? '#312e81' : '#4f46e5',
              color: '#fff',
              borderColor: '#4338ca',
              fontWeight: 700,
              cursor: 'pointer',
            }}
          >
            🧪 Studio FZ
          </button>
          <AutoRefresh intervalMs={10000} />
        </div>
      </header>

      {props.paused && (
        <div className="card" style={{ borderColor: '#dc2626', background: '#fef2f2', color: '#991b1b', fontSize: 13 }}>
          <b>Semua ejen dihentikan.</b> Buka tab <b>Projek</b> untuk sambung semula.
        </div>
      )}

      {/* Penukar Projek (Setiap Projek Mempunyai Ruang Imej, Video & Tugas Tersendiri!) */}
      <div className="project-pills" aria-label="Pilih Projek">
        {props.projects.map((p) => {
          const isSel = p.id === activeProjectId;
          const pendingCount = props.approvals.filter((a) => a.project_id === p.id).length;
          return (
            <button
              key={p.id}
              type="button"
              className={isSel ? 'pill pill-active' : 'pill'}
              onClick={() => setSelectedProjectId(p.id)}
            >
              {p.name}
              {pendingCount > 0 ? ` (${pendingCount})` : ''}
            </button>
          );
        })}
        <button
          type="button"
          className={tab === 'projects' ? 'pill pill-active' : 'pill'}
          onClick={() => setTab('projects')}
        >
          + Tambah / Urus
        </button>
      </div>

      {/* ================= TAB 1: UTAMA (HARIAN PROJEK INI) ================= */}
      {tab === 'home' && (
        <>
          {/* Kawalan Pantas ON/OFF Auto-Bina Imej & Ejen Harian (Supaya Tidak Terus Membina Bila Tidak Digunakan) */}
          {activeProject && (() => {
            const isActiveAutoDaily = props.autoDailyByProject[activeProject.id] === true;
            return (
              <section
                className="card"
                style={{
                  padding: '12px 14px',
                  marginBottom: 12,
                  display: 'flex',
                  flexWrap: 'wrap',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 10,
                  borderColor: isActiveAutoDaily ? '#16a34a' : '#dc2626',
                  background: isActiveAutoDaily ? '#f0fdf4' : '#fef2f2',
                }}
              >
                <div>
                  <div style={{ fontWeight: 700, fontSize: 14, color: isActiveAutoDaily ? '#166534' : '#991b1b' }}>
                    {isActiveAutoDaily
                      ? `🟢 Auto-Bina Imej & Video (${activeProject.name}): HIDUP (ON)`
                      : `🔴 Auto-Bina Imej & Video (${activeProject.name}): DIMATIKAN (OFF)`}
                  </div>
                  <div className="help" style={{ marginTop: 2 }}>
                    {isActiveAutoDaily
                      ? 'Ejen akan menjana imej/video harian secara automatik. Tekan OFF bila tidak digunakan.'
                      : 'Selamat — sistem TIDAK akan membina imej secara automatik sehingga anda tekan ON semula.'}
                  </div>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <form action={toggleProjectAutoDaily}>
                    <input type="hidden" name="project_id" value={activeProject.id} />
                    <input type="hidden" name="auto_daily" value={isActiveAutoDaily ? 'false' : 'true'} />
                    <button
                      type="submit"
                      className="btn"
                      style={{
                        padding: '8px 14px',
                        fontSize: 13,
                        fontWeight: 700,
                        background: isActiveAutoDaily ? '#dc2626' : '#16a34a',
                        color: '#fff',
                        borderColor: isActiveAutoDaily ? '#b91c1c' : '#15803d',
                        cursor: 'pointer',
                      }}
                    >
                      {isActiveAutoDaily ? '⏹ Matikan (OFF)' : '▶ Hidupkan (ON)'}
                    </button>
                  </form>
                  <KillSwitchButton
                    paused={props.paused}
                    activeProjectCount={props.projects.filter((p) => p.status === 'active').length}
                  />
                </div>
              </section>
            );
          })()}

          {/* Bar Status Ringkas (Kitaran 24 Jam 6:00 pagi – 5:59 pagi MYT + Kos Semalam) */}
          <section className="status-grid">
            <div className="card" style={{ marginBottom: 0, padding: 12 }}>
              <div className="help">Awan Railway 24/7</div>
              <div style={{ marginTop: 4 }}><span className={props.hbCloud.cls}>{props.hbCloud.text}</span></div>
            </div>
            <div className="card" style={{ marginBottom: 0, padding: 12 }}>
              <div className="help">Studio PC + VUZA</div>
              <div style={{ marginTop: 4 }}><span className={props.hbPcVideo.cls}>{props.hbPcVideo.text}</span></div>
            </div>
            <div className="card" style={{ marginBottom: 0, padding: 12 }}>
              <div className="help">Kos Hari Ini (6pg–5:59pg)</div>
              <div style={{ fontSize: 13, marginTop: 4 }}>
                <b>~RM{props.estTodayMyr.toFixed(2)}</b> <span className="help">({props.tokensToday.toLocaleString('ms-MY')})</span>
              </div>
              <div className="help" style={{ fontSize: 11, marginTop: 2 }}>Reset 0 tepat 6:00 pagi</div>
            </div>
            <div className="card" style={{ marginBottom: 0, padding: 12 }}>
              <div className="help">Kos Semalam</div>
              <div style={{ fontSize: 13, marginTop: 4 }}>
                <b>~RM{props.estYesterdayMyr.toFixed(2)}</b> <span className="help">({props.tokensYesterday.toLocaleString('ms-MY')})</span>
              </div>
            </div>
          </section>

          {/* Ejen Sedang Bekerja (Live) untuk Projek Dipilih */}
          <section style={{ marginTop: 14 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
              <h2 style={{ margin: 0, fontSize: 16 }}>Sedang Berjalan ({projLiveTasks.length})</h2>
              {activeProject && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <div
                    role="group"
                    aria-label="Pilih Watak Imej"
                    style={{
                      display: 'inline-flex',
                      background: '#e2e8f0',
                      borderRadius: 999,
                      padding: 2,
                      gap: 2,
                    }}
                  >
                    <button
                      type="button"
                      onClick={() => setCharacterStyle('human')}
                      style={{
                        border: 'none',
                        borderRadius: 999,
                        padding: '5px 10px',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: characterStyle === 'human' ? '#0f172a' : 'transparent',
                        color: characterStyle === 'human' ? '#fff' : '#334155',
                      }}
                    >
                      👤 Orang
                    </button>
                    <button
                      type="button"
                      onClick={() => setCharacterStyle('cat')}
                      style={{
                        border: 'none',
                        borderRadius: 999,
                        padding: '5px 10px',
                        fontSize: 12,
                        fontWeight: 600,
                        cursor: 'pointer',
                        background: characterStyle === 'cat' ? '#f59e0b' : 'transparent',
                        color: characterStyle === 'cat' ? '#0f172a' : '#334155',
                      }}
                    >
                      🐱 Kucing Lucu
                    </button>
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary"
                    style={{ fontSize: 12, padding: '6px 10px' }}
                    disabled={pending}
                    onClick={handleQuickGenerateStory}
                  >
                    {pending
                      ? 'Menjana...'
                      : characterStyle === 'cat'
                        ? '+ Jana Cerita Kucing'
                        : '+ Jana Cerita Orang'}
                  </button>
                </div>
              )}
            </div>
            <div className="card" style={{ borderColor: projLiveTasks.length ? '#38bdf8' : '#e2e8f0' }}>
              {projLiveTasks.length ? (
                <div className="audit-list">
                  {projLiveTasks.map((t) => {
                    const st = taskBadge(t.status);
                    return (
                      <div key={t.id} style={{ padding: 8, background: '#f0f9ff', borderRadius: 6, border: '1px solid #bae6fd' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
                          <b style={{ fontSize: 13 }}>{TASK_LABELS[t.kind] ?? t.kind}</b>
                          <span className={st.cls}>{st.label}</span>
                        </div>
                        <div className="help" style={{ marginTop: 2 }}>
                          {t.worker_role === 'pc-video' ? 'Studio Video PC' : 'Pelayan Awan'} · {formatMyt(t.updated_at)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <span className="help">Tiada tugas sedang berjalan untuk projek ini. Ejen sedia menunggu jadual harian atau butang di atas.</span>
              )}
            </div>
          </section>

          {/* Kelulusan Menunggu untuk Projek Dipilih */}
          <section style={{ marginTop: 14 }}>
            <h2 style={{ margin: '0 0 8px', fontSize: 16 }}>
              Kelulusan Menunggu ({projApprovals.length})
            </h2>
            {projApprovals.length ? (
              projApprovals.map((a) => {
                const videoUrl = a.kind === 'video' ? extractVideoUrl(a.summary) : null;
                const imageUrls = a.kind === 'storyboard' ? extractImageUrls(a.summary) : [];
                const targetUrl =
                  (a.project_id && props.storyboardByProject[a.project_id]?.play_store_url) ||
                  a.projects?.url ||
                  activeProject?.url;
                const isPlayStore = Boolean(targetUrl && String(targetUrl).includes('play.google.com'));

                return (
                  <div key={a.id} className="card">
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                      <b>{a.projects?.name ?? activeProject?.name}</b>
                      <span className="badge badge-yellow">{a.kind}</span>
                    </div>

                    {videoUrl && (
                      <div style={{ marginBottom: 10 }}>
                        <video src={videoUrl} controls style={{ width: '100%', maxWidth: 260, borderRadius: 8, display: 'block', marginBottom: 8 }} />
                        {targetUrl && (
                          <a href={targetUrl} target="_blank" rel="noreferrer" className="btn btn-primary" style={{ textDecoration: 'none', fontSize: 12 }}>
                            {isPlayStore ? '▶ Dapatkan di Google Play Store' : '🔗 Buka Pautan Aplikasi'}
                          </a>
                        )}
                      </div>
                    )}

                    {imageUrls.length > 0 && (
                      <div className="media-grid" style={{ marginBottom: 10 }}>
                        {imageUrls.map((imgUrl, idx) => (
                          <div key={imgUrl}>
                            <div className="help" style={{ marginBottom: 4 }}><b>Babak {idx + 1}</b></div>
                            <img
                              src={imgUrl}
                              alt={`Babak ${idx + 1}`}
                              style={{ width: '100%', aspectRatio: '9 / 16', objectFit: 'cover', borderRadius: 8, border: '1px solid #cbd5e1', display: 'block' }}
                            />
                          </div>
                        ))}
                      </div>
                    )}

                    <pre style={{ whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: 13, marginBottom: 10 }}>{a.summary}</pre>

                    <div style={{ display: 'grid', gap: 8 }}>
                      <form action={decideApproval} style={{ display: 'grid', gap: 8 }}>
                        <input type="hidden" name="id" value={a.id} />
                        <input type="hidden" name="decision" value="approved" />
                        {(a.kind === 'content' || a.kind === 'video' || a.kind === 'storyboard') && (
                          <textarea
                            name="edited_summary"
                            rows={2}
                            placeholder="Sunting skrip sebelum lulus (pilihan)"
                            style={{ width: '100%', padding: 8, borderRadius: 6, border: '1px solid #cbd5e1', fontFamily: 'inherit', fontSize: 13 }}
                          />
                        )}
                        <button type="submit" className="btn btn-success" style={{ width: '100%' }}>
                          {a.kind === 'storyboard'
                            ? 'Lulus Gambar & Idea → Bina Video 16s (PC)'
                            : a.kind === 'content'
                              ? 'Lulus & Render Video (PC)'
                              : a.kind === 'video'
                                ? 'Lulus & Simpan ke Fail Projek (Susun Hari)'
                                : 'Lulus'}
                        </button>
                      </form>

                      <form action={decideApproval} className="actions-row">
                        <input type="hidden" name="id" value={a.id} />
                        <input type="hidden" name="decision" value="rejected" />
                        <input
                          name="rejection_reason"
                          placeholder="Sebab tolak (auto-padam media)"
                          style={{ padding: '7px 10px', borderRadius: 6, border: '1px solid #cbd5e1', flex: 1, minWidth: 140, fontSize: 13 }}
                        />
                        <button type="submit" className="btn btn-danger-outline">
                          Tolak &amp; Padam
                        </button>
                      </form>
                    </div>
                  </div>
                );
              })
            ) : (
              <div className="card"><span className="help">Tiada item menunggu kelulusan untuk projek ini.</span></div>
            )}
          </section>

          {/* BENGKEL SUNTING IMEJ & PROMPT (DIPINDAHKAN KE TAB UTAMA — TIADA SALAH TEKAN DI VIDEO SIAP!) */}
          <section style={{ marginTop: 14 }}>
            <h2 style={{ margin: '0 0 8px', fontSize: 16 }}>
              Bengkel Imej &amp; Prompt ({projImages.length})
            </h2>
            {projImages.length > 0 && (
              <div className="media-grid" style={{ marginBottom: 12 }}>
                {projImages.map((img, idx) => (
                  <div key={img.id || idx} className="card" style={{ marginBottom: 0, padding: 10 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>{img.title || `Babak ${idx + 1}`}</div>
                    <img
                      src={img.image_url}
                      alt={img.title}
                      style={{ width: '100%', aspectRatio: '9 / 16', objectFit: 'cover', borderRadius: 8, display: 'block', marginBottom: 6 }}
                    />
                    <div className="help" style={{ marginBottom: 8 }}>{img.narration_ms}</div>
                    <div style={{ display: 'grid', gap: 6 }}>
                      <a
                        href={downloadHref(img.image_url, `${activeProject?.slug || 'fzhab'}-imej-${idx + 1}`)}
                        className="btn btn-primary"
                        style={{ width: '100%', fontSize: 12, padding: '7px 8px', textAlign: 'center', textDecoration: 'none', boxSizing: 'border-box' }}
                      >
                        ⬇️ Muat Turun Imej
                      </a>
                      <form
                        action={deleteStoryboardImage}
                        onSubmit={(e) => {
                          if (!window.confirm('Anda pasti mahu memadam imej draf ini?')) e.preventDefault();
                        }}
                      >
                        <input type="hidden" name="project_id" value={activeProjectId} />
                        <input type="hidden" name="image_url" value={img.image_url} />
                        <button type="submit" className="btn btn-danger-outline" style={{ width: '100%', fontSize: 12, padding: '6px 8px' }}>
                          Padam Imej
                        </button>
                      </form>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {activeProject && (
              <div className="card">
                <StoryboardStudio
                  projectId={activeProject.id}
                  projectName={activeProject.name}
                  initialData={projStoryboard}
                />
              </div>
            )}
          </section>
        </>
      )}

      {/* ================= TAB 2: VIDEO SIAP (100% GALERI MUAT TURUN SAHAJA — TIADA BUTANG JANA!) ================= */}
      {tab === 'media' && (
        <section>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
            <h2 style={{ margin: 0, fontSize: 16 }}>
              🎬 Video Siap: {activeProject?.name ?? 'Pilih Projek'}
            </h2>
            <div className="actions-row">
              <button type="button" className={videoFilter === 'all' ? 'pill pill-active' : 'pill'} onClick={() => setVideoFilter('all')}>
                Semua ({projVideos.length})
              </button>
              <button type="button" className={videoFilter === 'unposted' ? 'pill pill-active' : 'pill'} onClick={() => setVideoFilter('unposted')}>
                Belum Pos ({unpostedCount})
              </button>
              <button type="button" className={videoFilter === 'posted' ? 'pill pill-active' : 'pill'} onClick={() => setVideoFilter('posted')}>
                Sudah Pos ({postedCount})
              </button>
            </div>
          </div>

          {filteredVideos.length ? (
            <div className="media-grid">
              {filteredVideos.map((v) => {
                const dayMatch = String(v.caption || '').match(/^\[(HARI \d+)\]/i);
                const dayLabel = dayMatch ? dayMatch[1] : 'Siap';
                const isPosted = v.status === 'published';
                const pack = parseViralPack(v.caption);
                const archivedImgs: string[] = Array.isArray(v.claim_warnings)
                  ? v.claim_warnings.filter((u: any) => typeof u === 'string' && u.startsWith('https://'))
                  : [];
                return (
                  <div key={v.id} className="card" style={{ marginBottom: 0, padding: 10 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6, gap: 6, flexWrap: 'wrap' }}>
                      <div style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span className="badge badge-green">{dayLabel}</span>
                        <span className="badge badge-yellow">🔥 Skor {pack.score}/10</span>
                        <span className={isPosted ? 'badge badge-slate' : 'badge badge-yellow'}>
                          {isPosted ? '✅ Sudah Pos' : '⏳ Belum Pos'}
                        </span>
                      </div>
                      <span className="help">{formatMyt(v.created_at).split(',')[0]}</span>
                    </div>
                    <video
                      src={v.video_url}
                      controls
                      style={{ width: '100%', aspectRatio: '9 / 16', borderRadius: 8, background: '#000', display: 'block', marginBottom: 8 }}
                    />
                    {archivedImgs.length > 0 && (
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6, marginBottom: 8 }}>
                        {archivedImgs.slice(0, 2).map((iu, idx) => (
                          <div key={iu} style={{ display: 'grid', gap: 4 }}>
                            <img
                              src={iu}
                              alt={`Babak ${idx + 1}`}
                              style={{ width: '100%', aspectRatio: '9 / 16', objectFit: 'cover', borderRadius: 4, border: '1px solid #cbd5e1' }}
                            />
                            <a
                              href={downloadHref(iu, `${activeProject?.slug || 'fzhab'}-${dayLabel}-babak-${idx + 1}`)}
                              className="btn"
                              style={{ fontSize: 11, padding: '4px 6px', textAlign: 'center', textDecoration: 'none' }}
                            >
                              ⬇️ Imej {idx + 1}
                            </a>
                          </div>
                        ))}
                      </div>
                    )}
                    <div style={{ display: 'grid', gap: 6 }}>
                      <a
                        href={downloadHref(v.video_url, `${activeProject?.slug || 'fzhab'}-${dayLabel}-video`)}
                        className="btn btn-primary"
                        style={{ width: '100%', fontSize: 12, padding: '7px 8px', textAlign: 'center', textDecoration: 'none', boxSizing: 'border-box' }}
                      >
                        ⬇️ Muat Turun Video (MP4)
                      </a>
                      <button
                        type="button"
                        className="btn"
                        style={{ width: '100%', fontSize: 12, padding: '7px 8px', background: '#fef9c3', borderColor: '#facc15', color: '#854d0e', fontWeight: 700 }}
                        onClick={() => setPostModalVideo({ id: v.id, label: dayLabel, caption: v.caption })}
                      >
                        ✨ Ayat Pos Psiko &amp; Hashtag ({pack.score}/10)
                      </button>
                      <form action={toggleVideoPosted}>
                        <input type="hidden" name="asset_id" value={v.id} />
                        <input type="hidden" name="status" value={v.status} />
                        <button type="submit" className="btn" style={{ width: '100%', fontSize: 12, padding: '6px 8px' }}>
                          {isPosted ? '↩️ Tanda Belum Pos' : '✅ Tanda Sudah Pos TikTok'}
                        </button>
                      </form>
                      <form
                        action={deleteVideoAsset}
                        onSubmit={(e) => {
                          if (!window.confirm(`Anda pasti mahu memadam video ${dayLabel} ini? Fail akan dipadam terus.`)) {
                            e.preventDefault();
                          }
                        }}
                      >
                        <input type="hidden" name="asset_id" value={v.id} />
                        <button type="submit" className="btn btn-danger-outline" style={{ width: '100%', fontSize: 12, padding: '6px 8px' }}>
                          Padam Video
                        </button>
                      </form>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="card">
              <span className="help">
                Belum ada video siap untuk paparan ini. Bina, sunting, dan luluskan video di tab <b>🏠 Utama</b> untuk memindahkannya ke sini (sedia muat turun).
              </span>
            </div>
          )}
        </section>
      )}

      {/* ================= TAB 3: TUGAS, JUALAN FPX & LOG AKTIVITI ================= */}
      {tab === 'tasks' && (
        <section>
          {/* Rekod Jualan FPX Terkini daripada fzhab.online */}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0, fontSize: 16 }}>
              💳 Jualan FPX (`fzhab.online`)
            </h2>
            <span className="badge badge-green">
              Berjaya: RM{props.totalPaidMyr.toFixed(2)}
            </span>
          </div>
          <div className="card audit-list" style={{ marginBottom: 16 }}>
            {props.paymentOrders.length ? (
              props.paymentOrders.slice(0, 12).map((o) => {
                const isPaid = o.status === 'paid';
                return (
                  <div key={o.id} style={{ padding: 9, background: isPaid ? '#f0fdf4' : '#f8fafc', border: `1px solid ${isPaid ? '#86efac' : '#e2e8f0'}`, borderRadius: 8 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <b style={{ fontSize: 13 }}>
                        {o.customer_name || o.email} · RM{(Number(o.amount_sen ?? 0) / 100).toFixed(2)}
                      </b>
                      <span className={isPaid ? 'badge badge-green' : 'badge badge-yellow'}>
                        {isPaid ? `✅ Dibayar (${String(o.plan_id || '').toUpperCase()})` : '⏳ Belum Selesai'}
                      </span>
                    </div>
                    <div className="help" style={{ marginTop: 3 }}>
                      {o.email} · {o.plan_label || o.plan_id} · {formatMyt(o.paid_at || o.created_at)}
                    </div>
                  </div>
                );
              })
            ) : (
              <span className="help">Belum ada transaksi FPX di fzhab.online. Sebaik pelanggan membayar, rekod akan terus muncul di sini.</span>
            )}
          </div>

          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
            <h2 style={{ margin: 0, fontSize: 16 }}>
              Rekod Kerja: {activeProject?.name ?? 'Semua'} ({projHistoryTasks.length})
            </h2>
            {activeProject && projHistoryTasks.length > 0 && (
              <form
                action={clearProjectTasks}
                onSubmit={(e) => {
                  if (!window.confirm(`Padam semua ${projHistoryTasks.length} rekod kerja lama bagi projek ini?`)) {
                    e.preventDefault();
                  }
                }}
              >
                <input type="hidden" name="project_id" value={activeProject.id} />
                <button type="submit" className="btn btn-danger-outline" style={{ fontSize: 12, padding: '5px 10px' }}>
                  Padam Semua Rekod
                </button>
              </form>
            )}
          </div>
          <div className="card audit-list">
            {projHistoryTasks.length ? (
              projHistoryTasks.slice(0, 25).map((t) => {
                const st = taskBadge(t.status);
                const canDelete = t.status !== 'running' && t.status !== 'queued';
                return (
                  <div key={t.id} style={{ padding: 10, background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 8 }}>
                    <div className="project-row" style={{ alignItems: 'center' }}>
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <b style={{ fontSize: 13 }}>{TASK_LABELS[t.kind] ?? t.kind}</b>
                          <span className={st.cls}>{st.label}</span>
                        </div>
                        <div className="help" style={{ marginTop: 3 }}>
                          {t.worker_role === 'pc-video' ? 'Studio Video PC' : 'Pelayan Awan'} · {formatMyt(t.updated_at)}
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
                            <button type="submit" className="btn" style={{ fontSize: 12, padding: '5px 8px' }}>Cuba Semula</button>
                          </form>
                        )}
                        {canDelete && (
                          <form action={deleteTask}>
                            <input type="hidden" name="task_id" value={t.id} />
                            <button type="submit" className="btn btn-danger-outline" style={{ fontSize: 12, padding: '5px 8px' }}>Padam</button>
                          </form>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })
            ) : (
              <span className="help">Tiada rekod kerja buat masa ini.</span>
            )}
          </div>

          <h2 style={{ margin: '16px 0 8px', fontSize: 16 }}>Log Aktiviti Sistem</h2>
          <div className="card audit-list">
            {props.auditRows.map((a) => (
              <div key={a.id} className="audit-item">
                <div><b>{a.actor}</b> · <code>{a.action}</code></div>
                <span className="help">{formatMyt(a.created_at)}</span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* ================= TAB 4: PROJEK & TETAPAN ================= */}
      {tab === 'projects' && (
        <section>
          <div className="card" style={{ display: 'grid', gap: 6 }}>
            <b>Pautan Rasmi Pelanggan &amp; Pembayaran</b>
            <div className="help">
              Portal Awam FZHub (untuk Bio TikTok &amp; bayaran FPX):{' '}
              <a href="https://fzhab.online" target="_blank" rel="noreferrer" style={{ color: '#0284c7', fontWeight: 600 }}>
                https://fzhab.online
              </a>
            </div>
          </div>

          <div className="card" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 10 }}>
            <div>
              <b>Suis Kecemasan Global</b>
              <div className="help">
                7 hari: ~RM{props.est7dMyr.toFixed(2)} · 30 hari: ~RM{props.est30dMyr.toFixed(2)}
              </div>
            </div>
            <KillSwitchButton paused={props.paused} activeProjectCount={activeProjectCount} />
          </div>

          <AddProjectForm />

          <h2 style={{ margin: '14px 0 8px', fontSize: 16 }}>Semua Projek ({props.projects.length})</h2>
          {props.projects.map((p) => {
            const st = projectStatusBadge(p.status);
            const usedMyr = props.projectMyrToday[p.id] ?? 0;
            const yestMyr = props.projectMyrYesterday[p.id] ?? 0;
            const budgetMyr = Number(p.daily_budget_myr ?? 0);
            const pct = budgetMyr > 0 ? Math.min(100, Math.round((usedMyr / budgetMyr) * 100)) : 0;
            const pricing = props.priceByProject[p.id] ?? { price_myr: 0, price_cycle: 'once' };
            const tiers = props.tiersByProject[p.id] ?? [];
            const isAutoDaily = props.autoDailyByProject[p.id] === true;
            const cycleLabel =
              pricing.price_cycle === 'monthly'
                ? '/ bulan'
                : pricing.price_cycle === 'yearly'
                  ? '/ tahun'
                  : 'Seumur Hidup';

            return (
              <div key={p.id} className="card">
                <div className="project-row">
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                      <b>{p.name}</b>
                      <span className={st.cls}>{st.label}</span>
                      <span className={isAutoDaily ? 'badge badge-green' : 'badge badge-slate'}>
                        {isAutoDaily ? 'Auto Harian: HIDUP' : 'Mod Manual'}
                      </span>
                      {tiers.length > 0 ? (
                        tiers.map((t, idx) => (
                          <span key={idx} className="badge badge-yellow">
                            {t.name}: {t.price_myr > 0 ? `RM${t.price_myr}` : 'Percuma'}
                          </span>
                        ))
                      ) : (
                        <span className="badge badge-yellow">
                          {pricing.price_myr > 0 ? `RM${pricing.price_myr} (${cycleLabel})` : 'Percuma'}
                        </span>
                      )}
                    </div>
                    <div style={{ marginTop: 4, wordBreak: 'break-all' }}>
                      <a href={p.url} target="_blank" rel="noreferrer" style={{ color: '#0284c7', fontSize: 13 }}>
                        {p.url}
                      </a>
                    </div>
                    <div className="help" style={{ marginTop: 4 }}>
                      Hari Ini (6pg): RM{usedMyr.toFixed(2)} · Semalam: RM{yestMyr.toFixed(2)} · Had: {budgetMyr > 0 ? `RM${budgetMyr.toFixed(2)}` : 'Tiada had'}
                    </div>
                    <div style={{ marginTop: 6 }}>
                      <form action={toggleProjectAutoDaily}>
                        <input type="hidden" name="project_id" value={p.id} />
                        <input type="hidden" name="auto_daily" value={isAutoDaily ? 'false' : 'true'} />
                        <button type="submit" className="btn" style={{ fontSize: 11, padding: '4px 8px' }}>
                          {isAutoDaily ? 'Tukar ke Mod Manual' : 'Hidupkan Auto Harian (1/hari)'}
                        </button>
                      </form>
                    </div>
                    {budgetMyr > 0 && (
                      <div className="progress-track">
                        <div className="progress-bar" style={{ width: `${pct}%`, background: pct >= 90 ? '#dc2626' : '#16a34a' }} />
                      </div>
                    )}
                  </div>
                  <ProjectCardActions project={p} pricing={pricing} tiers={tiers} />
                </div>
              </div>
            );
          })}
        </section>
      )}

      {/* Pop-up Mesej Ayat Pos Psiko, Hashtag Campuran & Skor Kajian 1-10 */}
      {postModalVideo && (() => {
        const pack = parseViralPack(postModalVideo.caption);
        return (
          <div
            onClick={() => setPostModalVideo(null)}
            style={{
              position: 'fixed',
              inset: 0,
              background: 'rgba(15,23,42,0.72)',
              zIndex: 1000,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              padding: 14,
            }}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="card"
              style={{
                width: '100%',
                maxWidth: 480,
                maxHeight: '86vh',
                overflowY: 'auto',
                padding: 16,
                marginBottom: 0,
                display: 'grid',
                gap: 12,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <b style={{ fontSize: 15 }}>✨ Pakej Pos Media Sosial ({postModalVideo.label})</b>
                <button type="button" className="btn" style={{ padding: '4px 10px', fontSize: 12 }} onClick={() => setPostModalVideo(null)}>
                  Tutup
                </button>
              </div>

              {/* Skor Kajian Tontonan Tinggi 1-10 */}
              <div style={{ padding: 10, borderRadius: 8, background: '#f0fdf4', border: '1px solid #86efac' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 4 }}>
                  <b style={{ fontSize: 13, color: '#166534' }}>📊 Skor Kajian Potensi Tontonan</b>
                  <span className="badge badge-green" style={{ fontSize: 13 }}>{pack.score} / 10</span>
                </div>
                <div className="progress-track" style={{ marginBottom: 6 }}>
                  <div className="progress-bar" style={{ width: `${pack.score * 10}%`, background: pack.score >= 8 ? '#16a34a' : '#eab308' }} />
                </div>
                <div style={{ fontSize: 12, color: '#14532d', lineHeight: 1.45 }}>{pack.review}</div>
              </div>

              {/* Ayat Pos Psiko + Hashtag Siap Tampal */}
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, marginBottom: 4 }}>📝 Ayat Pos Psiko (Siap Tampal di TikTok / Reels):</div>
                <textarea
                  readOnly
                  rows={6}
                  value={pack.fullCopy}
                  style={{
                    width: '100%',
                    boxSizing: 'border-box',
                    padding: 10,
                    borderRadius: 8,
                    border: '1px solid #cbd5e1',
                    background: '#f8fafc',
                    fontSize: 13,
                    lineHeight: 1.5,
                    fontFamily: 'inherit',
                  }}
                />
              </div>

              {/* Pecahan Hashtag Bisnes vs Campuran Umum */}
              <div style={{ display: 'grid', gap: 6, fontSize: 12 }}>
                <div style={{ padding: 8, borderRadius: 6, background: '#eff6ff', border: '1px solid #bfdbfe' }}>
                  <b>💼 Hashtag Bisnes:</b> <span style={{ color: '#1e40af' }}>{pack.bizTags}</span>
                </div>
                <div style={{ padding: 8, borderRadius: 6, background: '#fefce8', border: '1px solid #fde047' }}>
                  <b>🌍 Hashtag Campuran Umum (Besar Tontonan FYP):</b> <span style={{ color: '#854d0e' }}>{pack.mixTags}</span>
                </div>
              </div>

              <button
                type="button"
                className="btn btn-primary"
                style={{ width: '100%', padding: '10px 12px', fontSize: 14 }}
                onClick={() => handleCopyCaption(postModalVideo.id, postModalVideo.caption)}
              >
                {copiedId === postModalVideo.id ? '✅ Berjaya Disalin — Sedia Tampal di TikTok!' : '📋 Salin Semua (Ayat Psiko + Hashtag)'}
              </button>
            </div>
          </div>
        );
      })()}

      {/* Fasa 5: Tab Bersepadu Studio FZ (LapisQC + Editor CapCut) Di Dalam admin.fzhab.online */}
      {tab === 'studio' && (
        <section className="card" style={{ padding: 12, display: 'grid', gap: 10 }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <div>
              <div style={{ fontWeight: 700, fontSize: 14, color: '#0f172a' }}>
                🧪 Studio FZ (LapisQC · Imej 1–9 · Editor CapCut 720p/1080p)
              </div>
              <div className="help">
                Projek aktif: <b>{activeProject?.name || 'Semua Projek'}</b>
                {activeProject?.url ? ` · ${activeProject.url}` : ''}
              </div>
            </div>
            <a
              href="https://studio.fzhab.online"
              target="_blank"
              rel="noreferrer"
              className="btn"
              style={{ fontSize: 12, padding: '6px 10px', textDecoration: 'none', fontWeight: 600 }}
            >
              ↗ Buka Skrin Penuh
            </a>
          </div>
          <iframe
            src="https://studio.fzhab.online"
            title="Studio FZ — LapisQC & Editor Video CapCut"
            allow="clipboard-write; clipboard-read; microphone; autoplay; fullscreen"
            style={{
              width: '100%',
              height: '78vh',
              minHeight: 640,
              border: '1px solid #e2e8f0',
              borderRadius: 12,
              background: '#ffffff',
            }}
          />
        </section>
      )}

      {/* Bar Navigasi Bawah Gaya Aplikasi Mudah Alih */}
      <nav className="bottom-nav" aria-label="Navigasi Utama">
        <div className="bottom-nav-inner">
          <button type="button" className={tab === 'home' ? 'nav-tab nav-tab-active' : 'nav-tab'} onClick={() => setTab('home')}>
            <span>🏠</span>
            <span>Utama</span>
          </button>
          <button type="button" className={tab === 'studio' ? 'nav-tab nav-tab-active' : 'nav-tab'} onClick={() => setTab('studio')}>
            <span>🧪</span>
            <span>Studio FZ</span>
          </button>
          <button type="button" className={tab === 'media' ? 'nav-tab nav-tab-active' : 'nav-tab'} onClick={() => setTab('media')}>
            <span>🎬</span>
            <span>Video Siap</span>
          </button>
          <button type="button" className={tab === 'tasks' ? 'nav-tab nav-tab-active' : 'nav-tab'} onClick={() => setTab('tasks')}>
            <span>📋</span>
            <span>Tugas</span>
          </button>
          <button type="button" className={tab === 'projects' ? 'nav-tab nav-tab-active' : 'nav-tab'} onClick={() => setTab('projects')}>
            <span>⚙️</span>
            <span>Projek</span>
          </button>
        </div>
      </nav>
    </main>
  );
}
