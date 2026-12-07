import { db } from './supabase';

export async function audit(actor: string, action: string, projectId: string | null, detail: object = {}) {
  await db.from('audit_log').insert({ actor, action, project_id: projectId, detail });
}
