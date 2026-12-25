import { db } from '@/lib/supabase';

export const dynamic = 'force-dynamic';

export const metadata = {
  title: 'Bersama FZ — Pautan Rasmi Aplikasi',
  description: 'Akses terus semua aplikasi dan perkhidmatan rasmi Bersama FZ.',
};

export default async function PublicBioPage() {
  // HANYA baca maklumat awam projek aktif (tiada rahsia / ENV / data admin)
  const [{ data: projects }, { data: profiles }] = await Promise.all([
    db
      .from('projects')
      .select('id, slug, name, url')
      .eq('status', 'active')
      .order('created_at'),
    db.from('project_profiles').select('project_id, verified_facts'),
  ]);

  const playUrlMap: Record<string, string | null> = {};
  for (const pr of profiles ?? []) {
    const u = (pr.verified_facts as any)?.play_store_url ?? null;
    if (pr.project_id && u) playUrlMap[pr.project_id] = u;
  }

  return (
    <main
      style={{
        minHeight: '100vh',
        background: 'linear-gradient(180deg, #0f172a 0%, #1e293b 100%)',
        color: '#ffffff',
        padding: '32px 16px 48px',
        display: 'flex',
        justifyContent: 'center',
      }}
    >
      <div style={{ width: '100%', maxWidth: 460 }}>
        <div style={{ textAlign: 'center', marginBottom: 28 }}>
          <img
            src="/logo-fz.png?v=8"
            alt="Bersama FZ"
            width={88}
            height={88}
            style={{
              borderRadius: '50%',
              objectFit: 'cover',
              border: '3px solid #facc15',
              boxShadow: '0 8px 24px rgba(0,0,0,0.35)',
            }}
          />
          <h1 style={{ margin: '14px 0 6px', fontSize: 24, letterSpacing: '0.02em' }}>
            BERSAMA FZ
          </h1>
          <p style={{ margin: 0, color: '#cbd5e1', fontSize: 14 }}>
            Inovasi · Kreativiti · Kejayaan — Pilih aplikasi di bawah untuk terus mula
          </p>
        </div>

        <div style={{ display: 'grid', gap: 12 }}>
          {projects?.length ? (
            projects.map((p: any) => {
              const playUrl = playUrlMap[p.id];
              const isPlay = Boolean(playUrl || String(p.url).includes('play.google.com'));
              return (
                <div
                  key={p.id}
                  style={{
                    background: 'rgba(255,255,255,0.08)',
                    border: '1px solid rgba(255,255,255,0.16)',
                    borderRadius: 14,
                    padding: 14,
                    display: 'grid',
                    gap: 10,
                  }}
                >
                  <div style={{ fontWeight: 700, fontSize: 16 }}>{p.name}</div>
                  <a
                    href={`/go/${p.slug}`}
                    style={{
                      display: 'block',
                      textAlign: 'center',
                      padding: '12px 16px',
                      borderRadius: 10,
                      background: '#facc15',
                      color: '#0f172a',
                      fontWeight: 700,
                      textDecoration: 'none',
                      fontSize: 15,
                    }}
                  >
                    {isPlay ? '▶ Muat Turun / Buka Aplikasi' : '🚀 Buka Aplikasi Sekarang'}
                  </a>
                  {playUrl && playUrl !== p.url && (
                    <a
                      href={playUrl}
                      target="_blank"
                      rel="noreferrer"
                      style={{
                        display: 'block',
                        textAlign: 'center',
                        padding: '10px 14px',
                        borderRadius: 10,
                        background: '#000000',
                        color: '#4ade80',
                        border: '1px solid rgba(255,255,255,0.3)',
                        fontWeight: 700,
                        textDecoration: 'none',
                        fontSize: 13,
                      }}
                    >
                      ▶ Dapatkan di Google Play Store
                    </a>
                  )}
                </div>
              );
            })
          ) : (
            <div style={{ textAlign: 'center', color: '#94a3b8', padding: 24 }}>
              Aplikasi sedang disediakan. Sila datang semula sebentar lagi.
            </div>
          )}
        </div>

        <footer style={{ textAlign: 'center', marginTop: 32, color: '#64748b', fontSize: 12 }}>
          © {new Date().getFullYear()} Bersama FZ
        </footer>
      </div>
    </main>
  );
}
