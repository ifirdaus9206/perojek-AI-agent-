import os from 'node:os';
import { db, claimNext, isGloballyPaused, reapStaleTasks, updateHeartbeat, audit, Task } from './db.js';
import { runTask, Outcome } from './agents.js';
import { schedule } from './scheduler.js';
import { isNonRetryableError } from './errors.js';

const POLL_MS = 5000;
const SCHEDULE_EVERY_MS = 60_000;
const REAP_EVERY_MS = 5 * 60_000;
const HEARTBEAT_EVERY_MS = 30_000;
const WORKER_ID = process.env.RAILWAY_REPLICA_ID || `${os.hostname()}-${process.pid}`;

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
      attempts: nextAttempts,
      non_retryable: nonRetryable,
      error: message,
    });
    return;
  }

  if (out?.approval) {
    await db.from('approvals').insert({
      task_id: task.id,
      project_id: task.project_id,
      kind: out.approval.kind,
      summary: out.approval.summary,
    });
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
  console.log(`Worker Hab Agent bermula (${WORKER_ID})`);
  let lastSchedule = 0;
  let lastReap = 0;
  let lastHeartbeat = 0;

  while (running) {
    try {
      const nowMs = Date.now();

      if (nowMs - lastHeartbeat > HEARTBEAT_EVERY_MS) {
        lastHeartbeat = nowMs;
        await updateHeartbeat(WORKER_ID);
      }

      if (nowMs - lastReap > REAP_EVERY_MS) {
        lastReap = nowMs;
        await reapStaleTasks(15);
      }

      // WAJIB semak Kill Switch SEBELUM schedule() atau tuntutan tugas
      if (await isGloballyPaused()) {
        await sleep(POLL_MS);
        continue;
      }

      if (nowMs - lastSchedule > SCHEDULE_EVERY_MS) {
        lastSchedule = nowMs;
        await schedule();
      }

      const task = await claimNext(WORKER_ID);
      if (!task) {
        await sleep(POLL_MS);
        continue;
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
