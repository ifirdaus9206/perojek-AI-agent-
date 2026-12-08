'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';

export function AutoRefresh({ intervalMs = 10000 }: { intervalMs?: number }) {
  const router = useRouter();
  const [enabled, setEnabled] = useState(true);

  useEffect(() => {
    if (!enabled) return;
    const id = setInterval(() => {
      router.refresh();
    }, intervalMs);
    return () => clearInterval(id);
  }, [enabled, intervalMs, router]);

  return (
    <button
      type="button"
      onClick={() => setEnabled((v) => !v)}
      className="btn"
      style={{ fontSize: 12, padding: '5px 10px' }}
      title="Muat semula papan pemuka secara automatik setiap 10 saat supaya anda nampak aktiviti ejen secara langsung"
    >
      {enabled ? 'Segar Langsung: Hidup (10s)' : 'Segar Langsung: Mati'}
    </button>
  );
}
