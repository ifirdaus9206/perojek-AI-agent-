# Hab Agent AI 24 Jam

Sistem hab pusat (Dashboard Next.js di Vercel + Worker 24/7 Node.js di Railway + Postgres RLS di Supabase) untuk menguruskan app anda secara berterusan dengan kawalan kelulusan pemilik dan *Kill Switch*.

Rujuk pelan teknikal penuh di [plan.md](./plan.md).

## Struktur Projek

- `supabase/schema.sql` — Skema Postgres v2 (termasuk `project_profiles`, `claim_any_task()`, `reap_stale_tasks()`, indeks unik anti-pendua, dan RLS).
- `dashboard/` — Aplikasi Next.js App Router (Root Directory Vercel: `dashboard`).
- `worker/` — Proses worker 24 jam (Root Directory Railway: `worker`, Start Command: `npm start`).

## Langkah Deploy Pantas (Fasa 1)

1. **Supabase**: Jalankan seluruh `supabase/schema.sql` di SQL Editor.
2. **GitHub**: Tolak (*push*) repositori ini ke GitHub anda.
3. **Vercel (Dashboard)**:
   - Import repo ini, set **Root Directory** kepada `dashboard`.
   - Tetapkan ENV: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `DASH_USER`, `DASH_PASSWORD`.
4. **Railway (Worker 24 Jam)**:
   - Cipta projek dari repo yang sama, set **Root Directory** kepada `worker`, Start Command `npm start` (tanpa domain awam).
   - Tetapkan ENV: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY`, `GEMINI_MODEL=gemini-3.5-flash-lite`, `LLM_DAILY_TOKEN_CAP`, `TOYYIBPAY_TX_ENDPOINT`, dan `TOYYIBPAY_SECRET_KEY_<SLUG>`.
5. **Uji App Pertama**: Buka dashboard, daftar app pertama (cth: `snap-stok-ai-fqx6`), dan luluskan profil onboarding.
