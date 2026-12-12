import { db } from '@/lib/supabase';
import { MobileWorkspace } from './components/MobileWorkspace';

export const dynamic = 'force-dynamic';

// Kadar anggaran tepat Gemini Flash Lite (RM setiap 1 juta token input vs output)
const EST_MYR_PER_M_INPUT = 0.45;
const EST_MYR_PER_M_OUTPUT = 1.8;

function estimateMyr(tokensIn: number, tokensOut: number): number {
  return (tokensIn / 1_000_000) * EST_MYR_PER_M_INPUT + (tokensOut / 1_000_000) * EST_MYR_PER_M_OUTPUT;
}

function workerBadge(hb: { last_seen?: string } | null): { text: string; cls: string } {
  if (!hb?.last_seen) return { text: 'Offline', cls: 'badge badge-red' };
  const ageSec = Math.max(0, Math.round((Date.now() - new Date(hb.last_seen).getTime()) / 1000));
  if (ageSec < 120) return { text: `Aktif (${ageSec}s)`, cls: 'badge badge-green' };
  if (ageSec < 300) return { text: `Perlahan (${Math.round(ageSec / 60)}m)`, cls: 'badge badge-yellow' };
  return { text: `Offline (${Math.round(ageSec / 60)}m)`, cls: 'badge badge-red' };
}

export default async function Home() {
  // Kitaran 24 jam rasmi MYT: 6:00 pagi hingga 5:59 pagi keesokan hari (reset automatik jam 6:00 pagi)
  const now = new Date();
  const mytOffsetMs = 8 * 60 * 60 * 1000;
  const mytNow = new Date(now.getTime() + mytOffsetMs);
  if (mytNow.getUTCHours() < 6) {
    mytNow.setUTCDate(mytNow.getUTCDate() - 1);
  }
  mytNow.setUTCHours(6, 0, 0, 0);
  const startTodayMs = mytNow.getTime() - mytOffsetMs;
  const startTodayIso = new Date(startTodayMs).toISOString();
  const startYesterdayIso = new Date(startTodayMs - 24 * 3600 * 1000).toISOString();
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
    { data: paymentOrders },
  ] = await Promise.all([
    db.from('projects').select('*').order('created_at'),
    db.from('approvals').select('id, kind, summary, created_at, project_id, projects(name, url)').eq('decision', 'pending').order('created_at', { ascending: false }),
    db.from('settings').select('key, value').in('key', ['global_paused', 'worker_heartbeat_cloud', 'worker_heartbeat_pc_video', 'worker_heartbeat']),
    db.from('usage').select('project_id, tokens_in, tokens_out, created_at').gte('created_at', start30dIso),
    db.from('tasks').select('id, project_id, agent, kind, worker_role, status, error, result, updated_at, projects(name)').order('updated_at', { ascending: false }).limit(40),
    db.from('content_assets').select('id, project_id, video_url, caption, claim_warnings, status, created_at').not('video_url', 'is', null).order('created_at', { ascending: false }).limit(40),
    db.from('audit_log').select('id, actor, action, created_at, detail').order('created_at', { ascending: false }).limit(12),
    db.from('project_profiles').select('project_id, verified_facts'),
    db.from('payment_orders').select('id, email, customer_name, plan_id, plan_label, amount_sen, status, paid_at, created_at').order('created_at', { ascending: false }).limit(25),
  ]);

  const settingsMap = Object.fromEntries((settingsRows ?? []).map((r: any) => [r.key, r.value]));
  const paused = settingsMap.global_paused === true;
  const hbCloud = workerBadge(settingsMap.worker_heartbeat_cloud ?? settingsMap.worker_heartbeat ?? null);
  const hbPcVideo = workerBadge(settingsMap.worker_heartbeat_pc_video ?? null);

  let inToday = 0, outToday = 0;
  let inYest = 0, outYest = 0;
  let in7d = 0, out7d = 0;
  let in30d = 0, out30d = 0;
  const projTodayUsage: Record<string, { i: number; o: number }> = {};
  const projYestUsage: Record<string, { i: number; o: number }> = {};

  for (const r of usage30d ?? []) {
    const ti = r.tokens_in ?? 0;
    const to = r.tokens_out ?? 0;
    in30d += ti;
    out30d += to;
    if (r.created_at >= start7dIso) {
      in7d += ti;
      out7d += to;
    }
    if (r.created_at >= startTodayIso) {
      inToday += ti;
      outToday += to;
      if (r.project_id) {
        projTodayUsage[r.project_id] = projTodayUsage[r.project_id] ?? { i: 0, o: 0 };
        projTodayUsage[r.project_id].i += ti;
        projTodayUsage[r.project_id].o += to;
      }
    } else if (r.created_at >= startYesterdayIso) {
      inYest += ti;
      outYest += to;
      if (r.project_id) {
        projYestUsage[r.project_id] = projYestUsage[r.project_id] ?? { i: 0, o: 0 };
        projYestUsage[r.project_id].i += ti;
        projYestUsage[r.project_id].o += to;
      }
    }
  }

  const projectMyrToday: Record<string, number> = {};
  for (const [pid, u] of Object.entries(projTodayUsage)) {
    projectMyrToday[pid] = estimateMyr(u.i, u.o);
  }
  const projectMyrYesterday: Record<string, number> = {};
  for (const [pid, u] of Object.entries(projYestUsage)) {
    projectMyrYesterday[pid] = estimateMyr(u.i, u.o);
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
  const autoDailyByProject: Record<string, boolean> = {};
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
    autoDailyByProject[pr.project_id] = vf.auto_daily === true;
  }

  const totalPaidMyr = (paymentOrders ?? [])
    .filter((o: any) => o.status === 'paid')
    .reduce((sum: number, o: any) => sum + (Number(o.amount_sen ?? 0) / 100), 0);

  return (
    <MobileWorkspace
      paused={paused}
      hbCloud={hbCloud}
      hbPcVideo={hbPcVideo}
      tokensToday={inToday + outToday}
      tokensYesterday={inYest + outYest}
      tokens7d={in7d + out7d}
      tokens30d={in30d + out30d}
      estTodayMyr={estimateMyr(inToday, outToday)}
      estYesterdayMyr={estimateMyr(inYest, outYest)}
      est7dMyr={estimateMyr(in7d, out7d)}
      est30dMyr={estimateMyr(in30d, out30d)}
      projects={projects ?? []}
      approvals={approvals ?? []}
      tasks={recentTasks ?? []}
      videoAssets={videoAssets ?? []}
      auditRows={auditRows ?? []}
      paymentOrders={paymentOrders ?? []}
      totalPaidMyr={totalPaidMyr}
      storyboardByProject={storyboardByProject}
      priceByProject={priceByProject}
      tiersByProject={tiersByProject}
      autoDailyByProject={autoDailyByProject}
      projectMyrToday={projectMyrToday}
      projectMyrYesterday={projectMyrYesterday}
      lastRunByProject={lastRunByProject}
    />
  );
}
