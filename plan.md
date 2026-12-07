# /plan (Versi Terperinci v2) — Hab Agent AI 24 Jam

Dokumen ini ialah pelan pelaksanaan teknikal lengkap hasil semakan **[plan.md (Google Docs)](https://docs.google.com/document/d/1O3_0UrES8vKqEI0gc8SmbV3VSW9SSV-5A9H0l1ieTD0/edit?usp=drivesdk)** dan audit penuh kod sumber dalam `C:\Users\User\Downloads\hab-agent.zip`.

> [!IMPORTANT]
> Kandungan `plan.md` di Google Docs adalah sepadan dengan `hab-agent/plan.md` di dalam fail ZIP. Namun, audit terhadap kod sumber (`dashboard/`, `worker/`, `supabase/schema.sql`) menemui **8 pepijat dan jurang kritikal** yang mesti dibaiki dalam **Fasa 0** sebelum sistem ini dideploy ke produksi.

---

## 1. Audit Kod Sedia Ada (`hab-agent.zip`) — Isu Kritikal Ditemui

| # | Tahap | Fail Terlibat | Masalah Ditemui | Kesan Jika Tidak Dibaiki | Penyelesaian Wajib |
|---|---|---|---|---|---|
| 1 | **KRITIKAL** | `dashboard/app/actions.ts` (L46–47) | Apabila kelulusan (`onboarding`/`content`) diluluskan, kod menukar status tugas asal kembali ke `'queued'`. | **Gelung tanpa henti (infinite loop)**: worker akan tuntut semula tugas yang sama, panggil Claude lagi, dan cipta kelulusan baru berulang kali sehingga habis kuota token. | Tukar status tugas asal kepada `'done'` (bukan `'queued'`). Hanya cipta tugas baharu `publish` jika `kind === 'content'`. |
| 2 | **KRITIKAL** | `worker/src/index.ts` (L54–62) | `schedule()` dipanggil **sebelum** semakan `isGloballyPaused()`. | Walaupun *Kill Switch* diaktifkan, penjadual terus memasukkan tugas baru setiap jam/hari dan menyebabkan lambakan tugas apabila disambung semula. | Pindahkan semakan `isGloballyPaused()` **sebelum** `schedule()`. |
| 3 | **KRITIKAL** | `worker/src/index.ts` (L16–28) | Semua ralat diulang cuba (`MAX_ATTEMPTS = 3`), termasuk had token harian, ENV hilang, dan stub `publish`. | Bercanggah dengan Peraturan Keselamatan #5 (`plan.md`): ralat kekal atau had token dibazirkan cubaan ulang selama 30+ minit. | Wujudkan kelas `NonRetryableError` (untuk had token, ENV hilang, konfigurasi tidak sah, stub) supaya tugas terus bertukar ke `'failed'` tanpa ulangan. |
| 4 | **KRITIKAL** | `supabase/schema.sql` & `worker/src/index.ts` | Tiada mekanisme pemulihan untuk tugas berstatus `'running'` jika worker Railway terhenti/crash. | Tugas tersekat (*zombie task*) dalam status `'running'` buat selama-lamanya. | Tambah lajur `locked_at`, `worker_id`, dan `attempts` dalam jadual `tasks`, serta fungsi reaper (contoh: reset tugas `'running'` melebihi 15 minit). |
| 5 | **TINGGI** | `worker/src/agents.ts` (L16) & `dashboard/app/actions.ts` (L19) | `fetch(p.url)` tiada pengesahan URL, tiada *timeout*, dan tiada had saiz respons. | Risiko **SSRF** (akses IP dalaman/metadata awan), proses worker tergantung (*hang*), dan gagal membaca halaman SPA yang dirender klien. | Wajibkan skema `https://`, sekat IP persendirian/localhost, tambah `AbortSignal.timeout(10_000)` dan had saiz respons (maks 2MB). |
| 6 | **TINGGI** | `dashboard/middleware.ts` | Perbandingan rentetan terus (`!==`), dan jika `DASH_USER`/`DASH_PASSWORD` tidak diset, ia membenarkan `undefined:undefined`. | Terdedah kepada *timing attack* dan salah konfigurasi terbuka (*fail-open*). | Gagal tertutup (*fail-closed* dengan HTTP 503) jika ENV tiada, gunakan perbandingan masa tetap (*constant-time*), dan rancang naik taraf ke Supabase Auth + 2FA. |
| 7 | **SEDERHANA** | `worker/src/agents.ts` | Agent `research` dan `content` **tidak membaca** hasil `onboard` atau fakta produk. | Claude hanya menerima nama app (bahkan tanpa penerangan produk), lalu menghasilkan kandungan generik atau dakwaan tidak tepat. | Simpan profil sahih & fakta produk dalam jadual `project_profiles` dan suntik sebagai konteks ke semua agent. |
| 8 | **SEDERHANA** | `supabase/schema.sql`, `actions.ts`, `worker/` | (a) `claim_any_task()` tidak menapis projek `paused`; (b) klik berganda pada butang "Lulus" mencipta 2 tugas `publish`; (c) tiada `worker/tsconfig.json`; (d) model lalai `claude-sonnet-5-5` perlu disahkan ID rasmi Anthropic. | Tugas berjalan untuk projek dijeda, penerbitan berganda, dan `npm run typecheck` gagal. | (a) `JOIN projects WHERE p.status = 'active'` dalam `claim_any_task()` (kecuali `onboard`); (b) tambah `.eq('decision', 'pending')` pada kemas kini kelulusan; (c) tambah `worker/tsconfig.json`; (d) sahkan ID model rasmi. |

---

## 2. Seni Bina Sistem Penuh

```mermaid
flowchart TB
    Owner["Pemilik (Pelayar / Telegram)"]

    subgraph Vercel["Vercel — Dashboard Hab (Next.js App Router)"]
        MW["Middleware Auth + Rate Limit"]
        UI["UI Dashboard (Projek, Kelulusan, KPI, Log)"]
        SA["Server Actions (Lulus/Edit/Tolak, Kill Switch)"]
    end

    subgraph Supabase["Supabase — Pangkalan Data Hab (Postgres + RLS)"]
        DB_Core["projects, project_profiles, tasks, approvals"]
        DB_Obs["audit_log, usage, payments_snapshot"]
        DB_Ext["social_accounts, content_assets, leads"]
    end

    subgraph Railway["Railway — Worker 24 Jam (Node.js / TypeScript)"]
        Loop["Gelung Utama + Kill Switch Check + Stale Lock Reaper"]
        Sched["Penjadual Anti-Pendua (Harian / Jam)"]
        Orch["Orchestrator & Agent Dispatcher"]
        LLM["LLM Gateway (Claude + Had Token + Output JSON)"]
        TP["Adapter ToyyibPay (Read-Only)"]
        Soc["Adapter Media Sosial (Fasa 2)"]
        Vid["Adapter Studio Video + R2 (Fasa 3)"]
    end

    subgraph External["Perkhidmatan Luar"]
        Anthropic["Anthropic Claude API"]
        Toyyib["ToyyibPay API (Baca Sahaja)"]
        SocialAPI["TikTok / FB / IG / X API"]
        R2["Cloudflare R2 / Vercel Blob"]
        TG["Telegram Bot (Notifikasi Pemilik)"]
        AppDB["Database Setiap App (Read-Only Role)"]
    end

    Owner -->|HTTPS| MW --> UI --> SA
    SA -->|service_role| Supabase
    Loop -->|RPC claim_any_task| Supabase
    Sched -->|Upsert/Unique Index| Supabase
    Loop --> Orch
    Orch --> LLM --> Anthropic
    Orch --> TP --> Toyyib
    Orch --> Soc --> SocialAPI
    Orch --> Vid --> R2
    Orch -.->|Fasa 3 Read-Only| AppDB
    Orch -->|Alert Kelulusan & Ralat| TG --> Owner
```

---

## 3. Skema Pangkalan Data Dipertingkat (`supabase/schema.sql` v2)

### 3.1 Penambahbaikan Jadual Sedia Ada

1. **`projects`** — tambah lajur:
   - `timezone text not null default 'Asia/Kuala_Lumpur'` (supaya jadual harian ikut waktu Malaysia, bukan UTC).
   - `target_platforms text[] not null default '{}'` (cth: `{'tiktok','facebook'}`).
   - `updated_at timestamptz not null default now()`.
2. **`tasks`** — tambah lajur & kekangan:
   - `priority int not null default 50` (lebih rendah = lebih utama; contoh `onboard=10`, `publish=20`, `payments_check=30`, `content=50`, `research=60`).
   - `attempts int not null default 0`, `max_attempts int not null default 3`.
   - `locked_at timestamptz`, `worker_id text` (untuk *stale lock recovery*).
   - `dedupe_key text` dengan **indeks unik separa**:
     ```sql
     create unique index if not exists tasks_dedupe_uidx
       on tasks (project_id, kind, dedupe_key)
       where dedupe_key is not null;
     ```
     Ini menghapuskan *race condition* jika lebih daripada satu worker berjalan serentak.
3. **`approvals`** — tambah lajur:
   - `edited_content jsonb` (membolehkan pemilik sunting teks/skrip sebelum meluluskan).
   - `rejection_reason text` (maklum balas pemilik disimpan supaya agent mengelak kesilapan sama).
   - `decided_by text` (untuk audit apabila berbilang pentadbir ditambah kelak).
   - `expires_at timestamptz` (pilihan untuk kandungan sensitif masa).
4. **`usage`** — tambah lajur:
   - `model text not null` dan `estimated_cost_usd numeric(10,6) not null default 0` (supaya dashboard boleh memaparkan anggaran kos harian dalam USD/MYR, bukan sekadar jumlah token).
5. **`payments_snapshot`** — tambah:
   - `period_start timestamptz`, `period_end timestamptz`, `raw_meta jsonb` untuk mengelak pengiraan berganda dan memudahkan pembandingan jualan harian/mingguan.

### 3.2 Jadual Baharu (Fasa 1–3)

| Jadual | Fasa | Tujuan |
|---|---|---|
| `project_profiles` | Fasa 1 | Menyimpan ringkasan produk, pelanggan sasaran, **fakta harga & ciri yang disahkan pemilik (`verified_facts jsonb`)**, larangan dakwaan (*do-not-claim*), dan 10 idea video. Menjadi sumber kebenaran (*single source of truth*) untuk semua agent. |
| `content_assets` | Fasa 2–3 | Menyimpan draf & kandungan diluluskan (caption, skrip, URL media di R2/Blob, platform sasaran, status terbitan, pautan pos sebenar). |
| `social_accounts` | Fasa 2 | Metadata akaun sosial bagi setiap projek (platform, nama akaun, `token_env_key` — **bukan nilai token**, status aktif). |
| `leads` & `outreach_messages` | Fasa 3 | Senarai prospek yang ditemui agent pencari pelanggan, status kebenaran/opt-out, dan draf mesej yang wajib melalui `approvals` sebelum dihantar. |

### 3.3 Fungsi Postgres Dipertingkat

1. **`claim_any_task(p_worker_id text)`**:
   - Hanya menuntut tugas yang `status = 'queued'`, `run_after <= now()`, dan projeknya `status = 'active'` **ATAU** `t.kind = 'onboard'` (ketika projek masih `onboarding`).
   - Susun mengikut `priority asc, created_at asc`.
   - Set `status = 'running'`, `locked_at = now()`, `worker_id = p_worker_id`.
2. **`reap_stale_tasks(p_timeout_minutes int default 15)`**:
   - Dipanggil setiap 5 minit oleh worker untuk mengembalikan tugas `'running'` yang melebihi 15 minit ke `'queued'` (jika `attempts < max_attempts`) atau `'failed'`, sambil menulis log audit `task_reaped`.

---

## 4. Spesifikasi Pasukan Agent & Aliran Memori

Setiap panggilan LLM menggunakan **output JSON berstruktur** (melalui Anthropic tool-use / JSON schema) supaya data boleh disimpan, disemak, dan disunting dengan kemas tanpa memotong teks secara rawak (`.slice(0, 1500)`).

| Agent (`kind`) | Kekerapan | Input Konteks | Output & Kesan | Perlu Kelulusan? | Fasa |
|---|---|---|---|---|---|
| **Orchestrator (`onboard`)** | Sekali semasa daftar app | HTML/metadata URL app (dengan SSRF guard) + borang pemilik | Simpan draf ke `project_profiles` (ringkasan, sasaran, fakta awal, 10 idea video, 5 strategi). | **Ya (`onboarding`)** | Fasa 1 |
| **Penyelidik (`research`)** | Harian (atau mingguan boleh ubah) | `project_profiles` + ringkasan penyelidikan lepas | Kata kunci carian, komuniti sasaran, sudut kandungan baharu. | Tidak (dalaman) | Fasa 1 |
| **Penulis Kandungan (`content`)** | Harian | `project_profiles` (`verified_facts`) + hasil `research` terkini + `rejection_reason` lepas | 3 caption sosial + 1 skrip video 20–30 saat dalam format JSON berstruktur. | **Ya (`content`)** *(melalui `claim_check` di Fasa 2)* | Fasa 1 |
| **Penyemak Dakwaan (`claim_check`)** | Automatik selepas `content` | Draf kandungan + `project_profiles.verified_facts` | Semak harga, ciri, jaminan, bahasa, dan pematuhan. Tandakan amaran (`flags[]`) pada kad kelulusan pemilik. | Tidak (membantu pemilik meluluskan) | Fasa 2 |
| **Pengurus Sosial (`publish`)** | Selepas pemilik meluluskan `content` | `content_assets` diluluskan + `social_accounts` | Terbit melalui adapter platform (bermula 1 platform), simpan URL pos & ID luaran. | Sudah diluluskan di peringkat `content` | Fasa 2 |
| **Pemantau Pembayaran (`payments_check`)** | Setiap jam | `projects.secret_env_key` + `toyyibpay_category_code` | Panggil endpoint **baca sahaja** ToyyibPay, rekod ke `payments_snapshot`, hantar amaran jika lonjakan/kegagalan luar biasa. | Tidak (baca sahaja) | Fasa 1–2 |
| **Analisis (`analyze`)** | Harian (11:55 malam MYT) | Tugas 24 jam, `usage`, `payments_snapshot`, kadar kelulusan | Ringkasan eksekutif harian untuk dashboard & laporan ringkas Telegram. | Tidak | Fasa 1 |
| **Studio Video (`video_gen`)** | Selepas skrip video diluluskan | Skrip diluluskan + aset jenama app | Jana video pendek/audio/sari kata, muat naik ke Cloudflare R2, cipta kelulusan video. | **Ya (`video`)** | Fasa 3 |
| **Pencari Pelanggan (`lead_gen` / `outreach`)** | Harian/Mingguan | `project_profiles` + peraturan anti-spam | Senarai prospek + draf mesej peribadi. Hantar hanya selepas kelulusan pemilik. | **Ya (`customer_message`)** | Fasa 3 |

---

## 5. Keselamatan, Kawalan Kos & Kebolehoperasian

### 5.1 Peraturan Keselamatan Wajib (Diperluas)
1. **Pengurusan Rahsia Sifar-Pangkalan-Data**: Kunci ToyyibPay, token media sosial, dan `DATABASE_URL_<SLUG>` (read-only) hanya disimpan sebagai *nama pembolehubah* dalam Postgres; nilai sebenar hanya wujud di Railway/Vercel Secrets.
2. **ToyyibPay Baca Sahaja**: Modul `toyyibpay.ts` mesti mempunyai *allowlist* endpoint baca sahaja dan ujian unit yang mengesahkan tiada panggilan mutasi (`createBill`, `createCategory`, dll.).
3. **SSRF & Sanitasi Input**: Validasi ketat bagi `slug`, `url` (hanya `https://`, tolak DNS/IP persendirian `10.0.0.0/8`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`), dan `daily_budget_myr >= 0`.
4. **Pengesahan Dashboard**:
   - **Fasa 0–1**: Hardened Basic Auth (`timingSafeEqual`, fail-closed jika ENV kosong).
   - **Fasa 2**: Naik taraf ke Supabase Auth (email + MFA/Passkey) dengan senarai putih email pemilik (`OWNER_EMAILS`).
5. **Kawalan Kos LLM (FinOps)**:
   - Had token harian global (`LLM_DAILY_TOKEN_CAP`) **dan** had token/kos per projek.
   - Kira penggunaan harian berdasarkan zon waktu `Asia/Kuala_Lumpur`.
   - Hantar notifikasi Telegram apabila penggunaan mencapai **80%** dan **100%** had harian.
   - Guna model lebih jimat (cth: Haiku) untuk tugas ringan (`research`, `analyze`, `claim_check`) dan model lebih berkuasa (cth: Sonnet) untuk `onboard` dan `content`.
6. **Keselamatan Pangkalan Data App (Fasa 3)**:
   - Setiap app mesti diberikan pengguna Postgres `READ ONLY` khas dengan akses hanya kepada jadual agregat/metrik yang dibenarkan (tanpa PII sensitif jika tidak diperlukan).

### 5.2 Pemantauan & Notifikasi (Observability)
- **Telegram Bot (disyorkan bermula Fasa 1)**: Pemilik tidak perlu membuka dashboard setiap jam. Worker menghantar mesej ringkas ke Telegram pemilik apabila:
  1. Ada kelulusan baharu menunggu (`onboarding` / `content`).
  2. Penggunaan token mencapai 80% / 100%.
  3. Tugas gagal secara kekal (`task_failed`) atau worker dimulakan semula.
  4. Ringkasan harian jam 9:00 pagi MYT (jumlah jualan ToyyibPay, tugas selesai, kos LLM).
- **Healthcheck Worker**: Tambah pelayan HTTP dalaman ringkas (`/health`) pada port tempatan Railway atau jadual `worker_heartbeat` dalam Supabase supaya dashboard dapat menunjukkan status **"Worker: Aktif (terakhir dilihat 5 saat lalu)"** atau **"Worker: Terhenti!"**.

---

## 6. Reka Bentuk Dashboard (Vercel)

Struktur halaman yang dicadangkan untuk `dashboard/app/`:

1. **`/` (Ringkasan & Inbox Kelulusan)**:
   - Bar status atas: Status Worker (Heartbeat), Meter Token & Anggaran Kos Harian, dan butang **Kill Switch Global**.
   - **Inbox Kelulusan**: Paparan kad yang kemas (tab per jenis: `onboarding`, `content`, `customer_message`), menyokong:
     - **Sunting teks sebelum lulus** (*Edit & Approve*).
     - **Tolak dengan sebab** (*Reject with Reason* — disimpan untuk perbaiki prompt akan datang).
     - Amaran daripada `claim_check` (Fasa 2).
2. **`/projects` & `/projects/[slug]`**:
   - Senarai projek dengan butang **Jeda / Aktifkan** (per-projek), status ENV ToyyibPay, dan jualan 24 jam terakhir.
   - Halaman butiran projek: sunting **Fakta Sahih Produk (`verified_facts`)**, lihat sejarah kandungan, dan jalankan tugas manual (*Trigger Now*).
3. **`/tasks`**:
   - Senarai tugas (`queued`, `running`, `awaiting_approval`, `failed`, `done`) dengan penapis projek & status, paparan mesej ralat penuh, dan butang **Cuba Semula (Retry)** atau **Batal**.
4. **`/audit` & `/usage`**:
   - Log audit penuh dengan penapis tarikh/projek/pelaku.
   - Carta penggunaan token & trend kutipan `payments_snapshot`.

---

## 7. Pelan Pelaksanaan Berfasa (Langkah Demi Langkah)

### Fasa 0: Pembaikan Kritikal & Persediaan Repo (Hari 1–3)
**Matlamat:** Menjadikan kod dalam `hab-agent.zip` selamat, bebas pepijat gelung token, dan sedia dideploy.

- [ ] **0.1 Baiki pepijat kelulusan (`dashboard/app/actions.ts`)**: Tukar status tugas asal ke `'done'` semasa lulus; tambah `.eq('decision', 'pending')` untuk elak klik berganda; validasi URL `https://`.
- [ ] **0.2 Baiki gelung worker (`worker/src/index.ts`)**: Semak `isGloballyPaused()` sebelum `schedule()`; asingkan `NonRetryableError` daripada ralat sementara; tambah *heartbeat* dan panggilan `reap_stale_tasks()`.
- [ ] **0.3 Kemas kini `supabase/schema.sql`**: Tambah `project_profiles`, lajur `locked_at`/`worker_id`/`attempts`/`priority`/`dedupe_key`, indeks unik anti-pendua, dan kemas kini `claim_any_task()`.
- [ ] **0.4 Keselamatan asas**: Tambah SSRF guard & timeout dalam `onboard()`; kuatkan `dashboard/middleware.ts` (*fail-closed* + *constant-time comparison*).
- [ ] **0.5 Konfigurasi TypeScript & LLM**: Tambah `worker/tsconfig.json`; sahkan ID model Claude rasmi dalam `llm.ts` & `.env.example`; pastikan `npm run typecheck` dan `npm run build` lulus tanpa ralat.

**Kriteria Penerimaan (DoD):** Ujian tempatan membuktikan kelulusan `onboarding` dan `content` tidak mengulang tugas asal; Kill Switch menghentikan penjadualan dan tuntutan tugas serta-merta.

---

### Fasa 1: MVP Teras & Deploy Produksi Pertama (Minggu 1–2)
**Matlamat:** Sistem berjalan 24 jam dengan 1 app perintis (`snap-stok-ai-fqx6`).

- [ ] **1.1 Infrastruktur**: Jalankan `schema.sql` v2 di Supabase (sahkan RLS aktif pada semua jadual); push repo ke GitHub; deploy `dashboard` ke Vercel dan `worker` ke Railway (tanpa domain awam).
- [ ] **1.2 Memori Produk**: Sambungkan `onboard` → `project_profiles`, dan pastikan `research` & `content` membaca `project_profiles` sebelum menjana output.
- [ ] **1.3 Naik taraf Dashboard MVP**: Tambah keupayaan *Edit & Approve*, *Reject with Reason*, status Worker Heartbeat, meter penggunaan token harian, dan paparan senarai tugas gagal (`/tasks`).
- [ ] **1.4 Notifikasi Telegram**: Sambung bot Telegram ringkas untuk makluman kelulusan baharu, ralat kekal, dan amaran 80%/100% had token.
- [ ] **1.5 Ujian End-to-End (1 App)**: Daftar `snap-stok-ai-fqx6`, semak dan luluskan profil onboarding, pantau operasi 72 jam tanpa campur tangan.

**Kriteria Penerimaan (DoD):** Worker berjalan stabil >72 jam di Railway, log audit merekod semua tindakan, kos LLM terkawal di bawah had harian, dan pemilik menerima notifikasi Telegram tepat masa.

---

### Fasa 2: Penerbitan Sosial, Penyemak Dakwaan & ToyyibPay Sahih (Minggu 3–4)
**Matlamat:** Menutup gelung daripada draf kandungan → semakan fakta → terbitan automatik selepas kelulusan, serta pemantauan jualan sebenar.

- [ ] **2.1 Pengesahan ToyyibPay**: Sahkan dokumentasi rasmi API ToyyibPay bagi endpoint baca transaksi (cth: `getBillTransactions` vs senarai bil kategori), petakan medan `amount`, `status`, dan `paid_at` dengan tepat, serta tulis ujian unit baca sahaja.
- [ ] **2.2 Agent Penyemak Dakwaan (`claim_check`)**: Jalankan semakan automatik terhadap `verified_facts` sebelum draf dipaparkan dalam Inbox Kelulusan; paparkan lencana amaran jika terdapat percanggahan harga/ciri.
- [ ] **2.3 Adapter Media Sosial Pertama**: Bina antara muka `SocialPublisher` (`worker/src/publishers/`) dan sambung 1 platform dahulu (cth: Facebook Page / TikTok / X). Simpan rekod terbitan dalam `content_assets`.
- [ ] **2.4 Keselamatan Dashboard v2**: Naik taraf Basic Auth kepada Supabase Auth (email pemilik + MFA) atau kekalkan Basic Auth di belakang IP/Access policy jika hanya kegunaan tunggal.

**Kriteria Penerimaan (DoD):** Sekurang-kurangnya 5 hantaran berjaya diterbitkan selepas kelulusan tanpa ralat pendua; data jualan ToyyibPay sepadan 100% dengan portal ToyyibPay.

---

### Fasa 3: Studio Video, Pencari Pelanggan & Skala 5 App (Minggu 5–6)
**Matlamat:** Menambah keupayaan multimedia, pencarian prospek terkawal, dan membawa masuk 5 app sedia ada.

- [ ] **3.1 Storan Media (Cloudflare R2 / Vercel Blob)**: Konfigurasi bucket storan untuk menyimpan aset gambar, suara latar, dan video pendek.
- [ ] **3.2 Studio Video (`video_gen`)**: Integrasi penjanaan video pendek (skrip diluluskan → audio/visual/sari kata → muat naik R2 → pratonton dalam dashboard untuk kelulusan).
- [ ] **3.3 Pencari Pelanggan (`lead_gen` & `outreach`)**: Simpan prospek dalam `leads`, jana mesej peribadi dalam `outreach_messages`, dan wajibkan kelulusan pemilik untuk setiap mesej sebelum dihantar (dengan had kadar harian anti-spam).
- [ ] **3.4 Sambungan Read-Only Database App**: Sediakan pengguna Postgres `READ ONLY` bagi setiap app untuk memberi data sebenar (pendaftaran baru, pengguna aktif) kepada agent `analyze`.
- [ ] **3.5 Onboarding 5 App Sedia Ada**: Daftar baki app melalui dashboard, tetapkan `TOYYIBPAY_SECRET_KEY_<SLUG>` di Railway, dan sahkan isolasi bajet/token setiap projek.

**Kriteria Penerimaan (DoD):** 5 app aktif berjalan serentak di bawah satu hab dengan pemantauan pembayaran dan kandungan berjadual yang stabil.

---

### Fasa 4: Skala Berterusan & Pengoptimuman (Minggu 7+)
- [ ] **Multi-worker scaling**: Aktifkan 2+ replika worker di Railway (sudah disokong oleh `FOR UPDATE SKIP LOCKED` + indeks unik anti-pendua).
- [ ] **Gelung maklum balas prestasi**: Gunakan data capaian pos sosial & jualan ToyyibPay untuk membantu `analyze` mencadangkan sudut kandungan terbaik.
- [ ] **Pendaftaran app baharu secara layan diri** melalui borang onboarding dengan templat profil mengikut industri.

---

## 8. Senarai Keputusan Yang Perlu Disahkan Pemilik Sebelum Fasa 1–2

1. **Platform media sosial pertama** untuk disambung di Fasa 2 (TikTok, Facebook Page, Instagram, atau X/Threads)?
2. **Had kos LLM harian** yang selesa dalam MYR/USD (cth: RM5–RM15/hari) untuk menetapkan `LLM_DAILY_TOKEN_CAP` dan pemilihan model (Sonnet vs Haiku).
3. **Saluran notifikasi pemilik**: Adakah Telegram Bot sesuai untuk amaran kelulusan dan laporan harian?
4. **Struktur transaksi ToyyibPay**: Adakah setiap app menggunakan `categoryCode` tersendiri atau senarai `billCode` dinamik dari pangkalan data app (ini menentukan cara `toyyibpay.ts` membaca transaksi)?
5. **Pengesahan akses dashboard**: Kekal dengan Basic Auth yang diperkukuh untuk Fasa 1, atau terus pasang Supabase Auth (login email) dari awal?
