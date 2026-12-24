import './studio.css';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { FirebaseProvider } from '@/components/FirebaseProvider';

export const metadata = {
  title: 'LapisQC Studio · Hab Ejen Bersama FZ',
  description: 'Audit QC App/Web Berlapis, Penjejak Google Play Store & Studio Video 4-Panel — Bersepadu dalam Hab Ejen Bersama FZ.',
};

export default function StudioLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="lapisqc-root">
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 16px',
          background: '#0f172a',
          color: '#f8fafc',
          fontSize: 13,
          borderBottom: '1px solid #1e293b',
        }}
      >
        <a
          href="/"
          style={{
            color: '#38bdf8',
            textDecoration: 'none',
            fontWeight: 700,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
          }}
        >
          ← Kembali ke Hab Ejen FZ
        </a>
        <span style={{ opacity: 0.85, fontSize: 12 }}>
          LapisQC Studio · Bersepadu (Supabase)
        </span>
      </div>
      <ErrorBoundary>
        <FirebaseProvider>{children}</FirebaseProvider>
      </ErrorBoundary>
    </div>
  );
}
