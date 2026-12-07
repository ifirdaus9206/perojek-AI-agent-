export const metadata = { title: 'Hab Agent' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ms">
      <body style={{ margin: 0, background: '#f8fafc', color: '#0f172a' }}>{children}</body>
    </html>
  );
}
