export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ err?: string }>;
}) {
  const params = await searchParams;
  const hasError = params?.err === '1';

  return (
    <main
      style={{
        minHeight: '100vh',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 16,
        background: '#f8fafc',
      }}
    >
      <div className="card" style={{ maxWidth: 400, width: '100%', padding: 24 }}>
        <div style={{ textAlign: 'center', marginBottom: 20 }}>
          <div
            style={{
              borderRadius: 16,
              overflow: 'hidden',
              border: '2px solid #facc15',
              boxShadow: '0 8px 24px rgba(15,23,42,0.2)',
              marginBottom: 14,
              background: '#0b1530',
            }}
          >
            <img
              src="/hero-banner.webp"
              alt="Bersama FZ — fzhab.online"
              style={{ width: '100%', height: 'auto', display: 'block' }}
            />
          </div>
          <h1 style={{ margin: '6px 0 4px', fontSize: 21 }}>Hab Ejen Bersama FZ</h1>
          <p className="help" style={{ margin: 0 }}>
            Sila log masuk untuk mengurus projek &amp; ejen AI anda.
          </p>
        </div>

        {hasError && (
          <div
            style={{
              padding: 10,
              borderRadius: 6,
              background: '#fef2f2',
              border: '1px solid #fca5a5',
              color: '#991b1b',
              fontSize: 13,
              marginBottom: 14,
            }}
          >
            Nama pengguna atau kata laluan tidak tepat. Sila cuba lagi.
          </div>
        )}

        <form action="/api/login" method="POST" style={{ display: 'grid', gap: 14 }}>
          <div className="field">
            <label htmlFor="username">Nama Pengguna</label>
            <input
              id="username"
              name="username"
              type="text"
              autoCapitalize="none"
              autoCorrect="off"
              defaultValue="pemilik"
              required
            />
          </div>

          <div className="field">
            <label htmlFor="password">Kata Laluan</label>
            <input
              id="password"
              name="password"
              type="password"
              placeholder="Masukkan kata laluan"
              required
            />
          </div>

          <button type="submit" className="btn btn-primary" style={{ width: '100%', padding: '10px 14px' }}>
            Log Masuk
          </button>
        </form>
      </div>
    </main>
  );
}
