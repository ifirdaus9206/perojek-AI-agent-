-- Fasa 2 Migration (Mod Hybrid: Railway Cloud 24/7 + PC Video Studio + TikTok)
-- Selamat dijalankan pada pangkalan data Fasa 1 sedia ada (idempotent).

alter table tasks
  add column if not exists worker_role text not null default 'cloud'
  check (worker_role in ('cloud', 'pc-video'));

create index if not exists tasks_role_queue_idx
  on tasks (worker_role, status, priority, run_after, created_at);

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

alter table content_assets enable row level security;

-- Kemas kini claim_any_task untuk sokong pemisahan Mod Hybrid (cloud vs pc-video)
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
