'use server';

import { revalidatePath } from 'next/cache';
import { db } from '@/lib/supabase';
import { audit } from '@/lib/audit';

const envName = (prefix: string, slug: string) =>
  `${prefix}_${slug.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;

function validatePublicHttpsUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error('URL tidak sah');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('URL mesti bermula dengan https://');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    host === 'localhost' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
    host === '::1' ||
    host === '0.0.0.0'
  ) {
    throw new Error('URL alamat dalaman atau persendirian tidak dibenarkan');
  }
  return parsed.toString();
}

export async function addProject(formData: FormData) {
  const slug = String(formData.get('slug') || '').trim().toLowerCase();
  if (!/^[a-z0-9-]+$/.test(slug)) throw new Error('Slug hanya huruf kecil, nombor dan -');

  const url = validatePublicHttpsUrl(String(formData.get('url') || ''));
  const budget = Number(formData.get('budget') || 0);
  if (!Number.isFinite(budget) || budget < 0) {
    throw new Error('Bajet harian mesti nombor 0 atau lebih');
  }

  const { data, error } = await db
    .from('projects')
    .insert({
      slug,
      name: String(formData.get('name') || '').trim() || slug,
      url,
      toyyibpay_category_code: String(formData.get('category') || '').trim() || null,
      secret_env_key: envName('TOYYIBPAY_SECRET_KEY', slug),
      database_env_key: envName('DATABASE_URL', slug),
      daily_budget_myr: budget,
    })
    .select('id')
    .single();
  if (error) throw new Error(error.message);

  await db.from('tasks').insert({
    project_id: data.id,
    agent: 'orchestrator',
    kind: 'onboard',
    priority: 10,
    payload: {},
  });
  await audit('owner', 'project_added', data.id, { slug, url });
  revalidatePath('/');
}

export async function decideApproval(formData: FormData) {
  const id = String(formData.get('id') || '').trim();
  if (!id) throw new Error('ID kelulusan tidak sah');

  const decision = String(formData.get('decision')) === 'approved' ? 'approved' : 'rejected';
  const rejectionReason = String(formData.get('rejection_reason') || '').trim() || null;

  // Hanya kemas kini jika masih 'pending' untuk elak klik berganda (race condition)
  const { data: appr, error } = await db
    .from('approvals')
    .update({
      decision,
      rejection_reason: decision === 'rejected' ? rejectionReason : null,
      decided_at: new Date().toISOString(),
    })
    .eq('id', id)
    .eq('decision', 'pending')
    .select('task_id, project_id, kind')
    .maybeSingle();

  if (error) throw new Error(error.message);
  if (!appr) {
    // Sudah diproses sebelum ini (klik berganda)
    revalidatePath('/');
    return;
  }

  const now = new Date().toISOString();

  if (decision === 'approved') {
    // Tandakan tugas asal sebagai 'done' (BUKAN 'queued') supaya tidak berlaku gelung tanpa henti
    await db.from('tasks').update({ status: 'done', updated_at: now }).eq('id', appr.task_id);

    if (appr.kind === 'onboarding') {
      await db.from('projects').update({ status: 'active', updated_at: now }).eq('id', appr.project_id);
    }
    if (appr.kind === 'content') {
      // Kandungan diluluskan: cipta tugas 'publish' baharu untuk pengurus sosial
      await db.from('tasks').insert({
        project_id: appr.project_id,
        agent: 'pengurus-sosial',
        kind: 'publish',
        priority: 20,
        dedupe_key: `publish:${id}`,
        payload: { approval_id: id, source_task_id: appr.task_id },
      });
    }
  } else {
    await db.from('tasks').update({ status: 'cancelled', updated_at: now }).eq('id', appr.task_id);
  }

  await audit('owner', `approval_${decision}`, appr.project_id, {
    approval_id: id,
    kind: appr.kind,
    rejection_reason: rejectionReason,
  });
  revalidatePath('/');
}

export async function toggleProjectPause(formData: FormData) {
  const projectId = String(formData.get('project_id') || '').trim();
  const currentStatus = String(formData.get('status') || '').trim();
  if (!projectId || (currentStatus !== 'active' && currentStatus !== 'paused')) return;

  const nextStatus = currentStatus === 'active' ? 'paused' : 'active';
  await db
    .from('projects')
    .update({ status: nextStatus, updated_at: new Date().toISOString() })
    .eq('id', projectId);
  await audit('owner', nextStatus === 'paused' ? 'project_paused' : 'project_resumed', projectId, {});
  revalidatePath('/');
}

export async function toggleKillSwitch() {
  const { data } = await db.from('settings').select('value').eq('key', 'global_paused').maybeSingle();
  const next = data?.value !== true;
  await db.from('settings').upsert({ key: 'global_paused', value: next });
  await audit('owner', next ? 'kill_switch_on' : 'kill_switch_off', null, {});
  revalidatePath('/');
}
