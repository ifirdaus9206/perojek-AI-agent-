import { createClient } from '@supabase/supabase-js';

export const db = createClient(
  process.env.SUPABASE_URL!,
  process.env.SUPABASE_SERVICE_ROLE_KEY!,
  { auth: { persistSession: false } }
);

export type Task = {
  id: string;
  project_id: string | null;
  kind: string;
  attempts: number;
  max_attempts: number;
  payload: Record<string, any>;
};

export type Project = {
  id: string;
  slug: string;
  name: string;
  url: string;
  toyyibpay_category_code: string | null;
  secret_env_key: string;
  timezone: string;
  target_platforms: string[];
  status: string;
  daily_budget_myr: number;
};

export type ProjectProfile = {
  project_id: string;
  raw_profile: string;
  verified_facts: Record<string, any>;
  do_not_claim: string[];
};

export async function audit(actor: string, action: string, projectId: string | null, detail: object = {}) {
  await db.from('audit_log').insert({ actor, action, project_id: projectId, detail });
}

export async function isGloballyPaused(): Promise<boolean> {
  const { data } = await db.from('settings').select('value').eq('key', 'global_paused').maybeSingle();
  return data?.value === true;
}

export async function updateHeartbeat(workerId: string): Promise<void> {
  await db.from('settings').upsert({
    key: 'worker_heartbeat',
    value: { worker_id: workerId, last_seen: new Date().toISOString() },
  });
}

export async function claimNext(workerId: string): Promise<Task | null> {
  const { data, error } = await db.rpc('claim_any_task', { p_worker_id: workerId });
  if (error) throw error;
  return (data?.[0] as Task) ?? null;
}

export async function reapStaleTasks(timeoutMinutes = 15): Promise<number> {
  const { data, error } = await db.rpc('reap_stale_tasks', { p_timeout_minutes: timeoutMinutes });
  if (error) throw error;
  const count = Number(data ?? 0);
  if (count > 0) {
    await audit('worker', 'stale_tasks_reaped', null, { count, timeout_minutes: timeoutMinutes });
  }
  return count;
}

export async function getProject(id: string | null): Promise<Project> {
  if (!id) throw new Error('Tugas tiada project_id');
  const { data, error } = await db.from('projects').select('*').eq('id', id).single();
  if (error || !data) throw new Error('Projek tidak dijumpai');
  return data as Project;
}

export async function getProjectProfile(projectId: string): Promise<ProjectProfile | null> {
  const { data } = await db.from('project_profiles').select('*').eq('project_id', projectId).maybeSingle();
  return (data as ProjectProfile) ?? null;
}

export async function upsertProjectProfile(projectId: string, rawProfile: string): Promise<void> {
  await db.from('project_profiles').upsert({
    project_id: projectId,
    raw_profile: rawProfile,
    updated_at: new Date().toISOString(),
  });
}
