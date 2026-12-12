import { db } from '@/lib/supabase';
import { MobileWorkspace } from './components/MobileWorkspace';

export const dynamic = 'force-dynamic';

// Kadar anggaran kos Gemini Flash Lite (RM setiap 1 juta token gabungan)
const EST_MYR_PER_MILLION_TOKENS = 1.5;

function estimateMyr(tokens: number): number {
  return (tokens / 1_000_000) * EST_MYR_PER_MILLION_TOKENS;
}

function workerBadge(hb: { last_seen?: string } | null): { text: string; cls: string } {
  if (!hb?.last_seen) return { text: 'Offline', cls: 'badge badge-red' };
  const ageSec = Math.max(0, Math.round((Date.now() - new Date(hb.last_seen).getTime()) / 1000));
  if (ageSec < 120) return { text: `Aktif (${ageSec}s)`, cls: 'badge badge-green' };
  if (ageSec < 300) return { text: `Perlahan (${Math.round(ageSec / 60)}m)`, cls: 'badge badge-yellow' };
  return { text: `Offline (${Math.round(ageSec / 60)}m)`, cls: 'badge badge-red' };
}

export default async function Home() {
  const now = new Date();
  const mytOffsetMs = 8 * 60 * 60 * 1000;
  const mytNow = new Date(now.getTime() + mytOffsetMs);
  mytNow.setUTCHours(0, 0, 0, 0);
  const startTodayIso = new Date(mytNow.getTime() - mytOffsetMs).toISOString();
  const start7dIso = new Date(Date.now() - 7 * 24 * 3600 * 1000).toISOString();
  const start30dIso = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();

  const [
    { data: projects },
    { data: approvals },
    { data: settingsRows },
    { data: usage30d },
    { data: recentTasks },
    { data: videoAssets },
    { data: auditRows },
    { data: profileRows },
  ] = await Promise.all([
    db.from('projects').select('*').order('created_at'),
    db.from('approvals').select('id, kind, summary, created_at, project_id, projects(name, url)').eq('decision', 'pending').order('created_at', { ascending: false }),
    db.from('settings').select('key, value').in('key', ['global_paused', 'worker_heartbeat_cloud', 'worker_heartbeat_pc_video', 'worker_heartbeat']),
    db.from('usage').select('project_id, tokens_in, tokens_out, created_at').gte('created_at', start30dIso),
    db.from('tasks').select('id, project_id, agent, kind, worker_role, status, error, result, updated_at, projects(name)').order('updated_at', { ascending: false }).limit(40),
    db.from('content_assets').select('id, project_id, video_url, caption, claim_warnings, status, created_at').not('video_url', 'is', null).order('created_at', { ascending: false }).limit(30),
    db.from('audit_log').select('id, actor, action, created_at, detail').order('created_at', { ascending: false }).limit(12),
    db.from('project_profiles').select('project_id, verified_facts'),
  ]);

  const settingsMap = Object.fromEntries((settingsRows ?? []).map((r: any) => [r.key, r.value]));
  const paused = settingsMap.global_paused === true;
  const hbCloud = workerBadge(settingsMap.worker_heartbeat_cloud ?? settingsMap.worker_heartbeat ?? null);
  const hbPcVideo = workerBadge(settingsMap.worker_heartbeat_pc_video ?? null);

  let tokensToday = 0;
  let tokens7d = 0;
  let tokens30d = 0;
  const projectTokensToday: Record<string, number> = {};

  for (const r of usage30d ?? []) {
    const t = (r.tokens_in ?? 0) + (r.tokens_out ?? 0);
    tokens30d += t;
    if (r.created_at >= start7dIso) tokens7d += t;
    if (r.created_at >= startTodayIso) {
      tokensToday += t;
      if (r.project_id) {
        projectTokensToday[r.project_id] = (projectTokensToday[r.project_id] ?? 0) + t;
      }
    }
  }

  const projectMyrToday: Record<string, number> = {};
  for (const [pid, toks] of Object.entries(projectTokensToday)) {
    projectMyrToday[pid] = estimateMyr(toks);
  }

  const lastRunByProject: Record<string, string> = {};
  for (const t of recentTasks ?? []) {
    if (t.project_id && !lastRunByProject[t.project_id]) {
      lastRunByProject[t.project_id] = t.updated_at;
    }
  }

  const storyboardByProject: Record<string, any> = {};
  const priceByProject: Record<string, { price_myr: number; price_cycle: string }> = {};
  const tiersByProject: Record<string, Array<{ name: string; price_myr: number; cycle: string }>> = {};
  for (const pr of profileRows ?? []) {
    if (!pr.project_id) continue;
    const vf = (pr.verified_facts as any) ?? {};
    if (vf.storyboard) {
      storyboardByProject[pr.project_id] = vf.storyboard;
    }
    priceByProject[pr.project_id] = {
      price_myr: Number(vf.price_myr ?? 0) || 0,
      price_cycle: String(vf.price_cycle ?? 'once'),
    };
    if (Array.isArray(vf.pricing_tiers)) {
      tiersByProject[pr.project_id] = vf.pricing_tiers;
    }
  }

  return (
    <MobileWorkspace
      paused={paused}
      hbCloud={hbCloud}
      hbPcVideo={hbPcVideo}
      tokensToday={tokensToday}
      tokens7d={tokens7d}
      tokens30d={tokens30d}
      estTodayMyr={estimateMyr(tokensToday)}
      est7dMyr={estimateMyr(tokens7d)}
      est30dMyr={estimateMyr(tokens30d)}
      projects={projects ?? []}
      approvals={approvals ?? []}
      tasks={recentTasks ?? []}
      videoAssets={videoAssets ?? []}
      auditRows={auditRows ?? []}
      storyboardByProject={storyboardByProject}
      priceByProject={priceByProject}
      tiersByProject={tiersByProject}
      projectMyrToday={projectMyrToday}
      lastRunByProject={lastRunByProject}
    />
  );
}
