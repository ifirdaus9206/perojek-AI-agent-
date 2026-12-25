import os from 'node:os';
import {
  db,
  claimNext,
  isGloballyPaused,
  reapStaleTasks,
  updateHeartbeat,
  audit,
  Task,
  WorkerRole,
} from './db.js';
import { runTask, Outcome } from './agents.js';
import { schedule } from './scheduler.js';
import { isNonRetryableError } from './errors.js';
import { notifyOwner } from './notify.js';
import { archiveOldAssetsToDrive } from './driveArchive.js';

const POLL_MS = 5000;
const SCHEDULE_EVERY_MS = 60_000;
const REAP_EVERY_MS = 5 * 60_000;
const HEARTBEAT_EVERY_MS = 30_000;
const ARCHIVE_EVERY_MS = 30 * 60_000;
const WORKER_ROLE: WorkerRole = process.env.WORKER_ROLE === 'pc-video' ? 'pc-video' : 'cloud';
const WORKER_ID =
  process.env.RAILWAY_REPLICA_ID || `${WORKER_ROLE}-${os.hostname()}-${process.pid}`;

let running = true;
process.on('SIGTERM', () => { running = false; });
process.on('SIGINT', () => { running = false; });

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function finish(task: Task, out: Outcome | null, err?: unknown) {
  const now = new Date().toISOString();

  if (err) {
    const message = err instanceof Error ? err.message : String(err);
    const nonRetryable = isNonRetryableError(err);
    const nextAttempts = (task.attempts ?? 0) + 1;
    const maxAttempts = task.max_attempts ?? 3;
    const retry = !nonRetryable && nextAttempts < maxAttempts;

    await db.from('tasks').update({
      status: retry ? 'queued' : 'failed',
      attempts: nextAttempts,
      error: message,
      locked_at: null,
      worker_id: null,
      run_after: retry
        ? new Date(Date.now() + 10 * 60_000 * nextAttempts).toISOString()
        : now,
      updated_at: now,
    }).eq('id', task.id);

    await audit('worker', retry ? 'task_retry' : 'task_failed', task.project_id, {
      task_id: task.id,
      kind: task.kind,
      worker_role: WORKER_ROLE,
      attempts: nextAttempts,
      non_retryable: nonRetryable,
      error: message,
    });

    if (!retry) {
      await notifyOwner(`[Hab Agent · GAGAL]\nTugas: ${task.kind}\nRalat: ${message}`);
    }
    return;
  }

  if (out?.approval) {
    const { data: appr } = await db
      .from('approvals')
      .insert({
        task_id: task.id,
        project_id: task.project_id,
        kind: out.approval.kind,
        summary: out.approval.summary,
      })
      .select('id')
      .single();

    if (out.assetId && appr?.id) {
      await db
        .from('content_assets')
        .update({ approval_id: appr.id, updated_at: now })
        .eq('id', out.assetId);
    }

    await notifyOwner(
      `[Hab Agent · KELULUSAN BAHARU]\nJenis: ${out.approval.kind}\n\n${out.approval.summary.slice(0, 500)}`
    );
  }

  await db.from('tasks').update({
    status: out?.approval ? 'awaiting_approval' : 'done',
    result: out?.result ?? null,
    error: null,
    locked_at: null,
    worker_id: null,
    updated_at: now,
  }).eq('id', task.id);
}

async function main() {
  console.log(`Worker Hab Agent bermula [role=${WORKER_ROLE}] (${WORKER_ID})`);
  let lastSchedule = 0;
  let lastReap = 0;
  let lastHeartbeat = 0;
  let lastArchive = 0;

  while (running) {
    try {
      const nowMs = Date.now();

      if (nowMs - lastHeartbeat > HEARTBEAT_EVERY_MS) {
        lastHeartbeat = nowMs;
        await updateHeartbeat(WORKER_ID, WORKER_ROLE);
      }

      if (WORKER_ROLE === 'pc-video' && nowMs - lastArchive > ARCHIVE_EVERY_MS) {
        lastArchive = nowMs;
        await archiveOldAssetsToDrive().catch((e) => console.warn('[DriveArchive] Ralat semakan arkib:', e));
      }

      if (WORKER_ROLE === 'cloud' && nowMs - lastReap > REAP_EVERY_MS) {
        lastReap = nowMs;
        await reapStaleTasks(15);
      }

      // WAJIB semak Kill Switch SEBELUM schedule() atau tuntutan tugas
      if (await isGloballyPaused()) {
        await sleep(POLL_MS);
        continue;
      }

      if (WORKER_ROLE === 'cloud' && nowMs - lastSchedule > SCHEDULE_EVERY_MS) {
        lastSchedule = nowMs;
        await schedule();
      }

      const task = await claimNext(WORKER_ID, WORKER_ROLE);
      if (!task) {
        await sleep(POLL_MS);
        continue;
      }

      // Sekat keras: jika projek sedang dijeda (OFF), batalkan tugas serta-merta tanpa jana gambar/video
      if (task.project_id) {
        const { data: projRow } = await db
          .from('projects')
          .select('status')
          .eq('id', task.project_id)
          .maybeSingle();
        if (projRow?.status === 'paused') {
          await db
            .from('tasks')
            .update({
              status: 'cancelled',
              error: 'Projek dijeda (suis OFF)',
              finished_at: new Date().toISOString(),
            })
            .eq('id', task.id);
          continue;
        }
      }

      try {
        const out = await runTask(task);
        await finish(task, out);
      } catch (err) {
        await finish(task, null, err);
      }
    } catch (err) {
      console.error('Ralat gelung utama:', err);
      await sleep(POLL_MS);
    }
  }
  console.log('Worker berhenti dengan selamat');
}

main();
