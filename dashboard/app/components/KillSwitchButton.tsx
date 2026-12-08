'use client';

import { useTransition } from 'react';
import { toggleKillSwitch } from '../actions';

export function KillSwitchButton({
  paused,
  activeProjectCount,
}: {
  paused: boolean;
  activeProjectCount: number;
}) {
  const [pending, startTransition] = useTransition();

  function handleClick() {
    const msg = paused
      ? `Anda pasti mahu menyambung semula operasi semua ejen (${activeProjectCount} projek aktif)?`
      : `Anda pasti mahu menghentikan SEMUA ejen sekarang? Sebanyak ${activeProjectCount} projek aktif tidak akan memproses tugas baharu sehingga disambung semula.`;

    if (!window.confirm(msg)) return;
    startTransition(() => {
      void toggleKillSwitch();
    });
  }

  return (
    <button
      type="button"
      disabled={pending}
      onClick={handleClick}
      className={paused ? 'btn btn-success' : 'btn btn-danger'}
      title="Suis kecemasan untuk hentikan atau sambung semua ejen serta-merta"
    >
      {pending
        ? 'Memproses...'
        : paused
          ? 'Sambung Semua Ejen'
          : 'Henti Semua Ejen'}
    </button>
  );
}
