create extension if not exists pgcrypto;

create table if not exists projects (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  name text not null,
  url text not null,
  toyyibpay_category_code text,
  secret_env_key text not null,          -- NAMA env var sahaja, bukan nilai rahsia
  database_env_key text not null,        -- NAMA env var database projek
  language text not null default 'ms',
  timezone text not null default 'Asia/Kuala_Lumpur',
  target_platforms text[] not null default '{tiktok}',
  status text not null default 'onboarding'
    check (status in ('onboarding','active','paused')),
  daily_budget_myr numeric not null default 0 check (daily_budget_myr >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists project_profiles (
  project_id uuid primary key references projects(id) on delete cascade,
  raw_profile text not null default '',
  verified_facts jsonb not null default '{}'::jsonb,
  do_not_claim jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists tasks (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references projects(id) on delete cascade,
  agent text,
  kind text not null,
  worker_role text not null default 'cloud'
    check (worker_role in ('cloud','pc-video')),
  priority int not null default 50,
  payload jsonb not null default '{}'::jsonb,
  dedupe_key text,
  status text not null default 'queued'
    check (status in ('queued','running','awaiting_approval','done','failed','cancelled')),
  attempts int not null default 0,
  max_attempts int not null default 3,
  locked_at timestamptz,
  worker_id text,
  result jsonb,
  error text,
  run_after timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists tasks_queue_idx on tasks (status, priority, run_after, created_at);
create index if not exists tasks_payload_idx on tasks using gin (payload);
create unique index if not exists tasks_dedupe_uidx
  on tasks (project_id, kind, dedupe_key)
  where dedupe_key is not null;

create table if not exists approvals (
  id uuid primary key default gen_random_uuid(),
  task_id uuid references tasks(id) on delete cascade,
  project_id uuid references projects(id) on delete cascade,
  kind text not null,                    -- onboarding | content | spend | customer_message | video
  summary text not null,
  edited_summary text,
  rejection_reason text,
  decision text not null default 'pending'
    check (decision in ('pending','approved','rejected')),
  decided_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists audit_log (
  id bigserial primary key,
  actor text not null,
  action text not null,
  project_id uuid,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists settings (
  key text primary key,
  value jsonb not null
);
insert into settings (key, value) values ('global_paused', 'false')
  on conflict (key) do nothing;

create table if not exists usage (
  id bigserial primary key,
  project_id uuid,
  agent text,
  model text not null default 'unknown',
  tokens_in int not null default 0,
  tokens_out int not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists payments_snapshot (
  id bigserial primary key,
  project_id uuid references projects(id) on delete cascade,
  tx_count int not null,
  total_amount numeric not null default 0,
  fetched_at timestamptz not null default now()
);

-- Ambil satu tugas dengan selamat untuk worker (Mod Hybrid: cloud vs pc-video)
create or replace function claim_any_task(
  p_worker_id text default 'worker-1',
  p_worker_role text default 'cloud'
)
returns setof tasks
language plpgsql
as $$
begin
  return query
  update tasks t
     set status = 'running',
         locked_at = now(),
         worker_id = p_worker_id,
         updated_at = now()
   where t.id = (
     select tk.id
       from tasks tk
       left join projects p on p.id = tk.project_id
      where tk.status = 'queued'
        and tk.worker_role = p_worker_role
        and tk.run_after <= now()
        and (
          tk.project_id is null
          or p.status = 'active'
          or (p.status = 'onboarding' and tk.kind = 'onboard')
        )
      order by tk.priority asc, tk.created_at asc
      limit 1
      for update of tk skip locked
   )
  returning t.*;
end $$;

-- Pulihkan tugas tersekat ('running' terlalu lama jika worker terhenti/crash)
create or replace function reap_stale_tasks(p_timeout_minutes int default 15)
returns int
language plpgsql
as $$
declare
  v_count int;
begin
  with reaped as (
    update tasks
       set attempts = attempts + 1,
           status = case when attempts + 1 < max_attempts then 'queued' else 'failed' end,
           error = 'Worker timeout (stale lock dipulihkan)',
           locked_at = null,
           worker_id = null,
           run_after = now() + interval '5 minutes',
           updated_at = now()
     where status = 'running'
       and locked_at < now() - make_interval(mins => p_timeout_minutes)
    returning id
  )
  select count(*) into v_count from reaped;
  return v_count;
end $$;

create table if not exists content_assets (
  id uuid primary key default gen_random_uuid(),
  project_id uuid references projects(id) on delete cascade,
  task_id uuid references tasks(id) on delete set null,
  approval_id uuid references approvals(id) on delete set null,
  platform text not null default 'tiktok',
  caption text not null default '',
  script text not null default '',
  video_url text,
  claim_warnings jsonb not null default '[]'::jsonb,
  external_post_id text,
  status text not null default 'draft'
    check (status in ('draft', 'video_queued', 'video_ready', 'approved', 'published', 'failed')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Aktifkan RLS. Tiada dasar untuk anon. Hanya service_role (server) boleh akses.
alter table projects enable row level security;
alter table project_profiles enable row level security;
alter table tasks enable row level security;
alter table approvals enable row level security;
alter table content_assets enable row level security;
alter table audit_log enable row level security;
alter table settings enable row level security;
alter table usage enable row level security;
alter table payments_snapshot enable row level security;
