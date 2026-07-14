// Autonome runner — the single in-process scheduler for ALL proactive outreach.
// Replaces the old deadline sweeper. Every minute it claims due automations
// (user-asked, email-triaged, or Ops-scheduled follow-ups), voices each through
// the Autonome agent (Maria's proactive persona, optionally running Ops first),
// and sends it via the same paced sender used for live replies. Self-healing
// across restarts: claims are leased, cron jobs reschedule, one-time jobs complete.
import {
  claimDueAutomations, rescheduleAutomation, completeAutomation, failAutomation, deferAutomation,
} from '../db/repositories/automations.js';
import { randomUUID } from 'node:crypto';
import { nextRunAt } from './cron.js';
import { inQuietHours } from './zonedTime.js';
import { sweepExpiredShortTerm } from '../db/repositories/memoryShort.js';
import { prepareAutonomeJob } from '../agents/autonome/client.js';
import { runReflexionQueued, reflexionEnabled } from '../agents/reflexion/client.js';
import type { Automation } from '../db/types.js';

/** Build + queue the silent Reflexion run for a claimed reflexion row. The row's schedule was
 *  already advanced by the caller (at-most-once); the per-handle queue inside runReflexionQueued
 *  serializes against any concurrent delegated run. */
function runReflexionForAutomation(a: Automation): Promise<void> {
  if (!reflexionEnabled()) return Promise.resolve();
  return runReflexionQueued({
    id: randomUUID(),
    chatId: a.chatId,
    agentHandle: a.agentHandle,
    kind: 'memory_update',
    trigger: a.scheduleKind === 'cron' ? 'daily' : 'self_wake',
    request: a.instruction,
    focus: a.scheduleKind === 'cron' ? undefined : a.instruction,
    attempt: 1,
    createdAt: Date.now(),
  });
}

// The mouth contract (state/mouth.ts): content may be a voicer thunk run under the per-chat lock.
type SendFollowUp = (chatId: string, content: string | (() => Promise<string | null>), opts?: { record?: boolean }) => Promise<unknown>;

const INTERVAL_MS = Number(process.env.AUTONOME_INTERVAL_MS || 60_000);
const BATCH = Number(process.env.AUTONOME_BATCH || 10);
const MAX_ATTEMPTS = 4;

// Quiet hours (9pm–8am, shared definition in zonedTime.ts) apply ONLY to rows with
// respect_quiet_hours=true (system-generated email reminders). User-set reminders fire
// at the exact time they chose.
function backoffMs(attempts: number): number {
  return Math.min(15 * 60_000, 60_000 * 2 ** attempts); // 1m, 2m, 4m, 8m … capped at 15m
}

export async function runAutonomeOnce(sendFollowUp: SendFollowUp): Promise<void> {
  const due = await claimDueAutomations(BATCH);
  for (const a of due) {
    // Quiet hours: push the row to the next 8am (local) and release the claim, so it
    // isn't held under a stale lease (or re-claimed every cycle) all night and fires
    // promptly once quiet hours end. Only respect_quiet_hours rows are gated.
    // deferAutomation re-arms status too — the atomic claim already retired a one-time
    // row to 'done', and a deferred row must be claimable again at 8am.
    if (a.respectQuietHours && inQuietHours(a.timezone)) {
      await deferAutomation(a, nextRunAt('0 8 * * *', a.timezone, new Date()));
      continue;
    }

    // SILENT lane: reflexion rows (the daily memory pass + self-wakes) never voice, never touch
    // the mouth. Advance the schedule FIRST — a deliberate at-most-once flip vs. the reminders'
    // at-least-once below: a missed curation pass is cheap (the next daily covers it), while a
    // lease-lapse re-claim mid-5-minute-Opus-run would double an expensive, already-running job.
    // Then run DETACHED so a long pass never blocks the user reminders behind it in this batch.
    if (a.source === 'reflexion') {
      if (a.scheduleKind === 'cron' && a.cron) await rescheduleAutomation(a, nextRunAt(a.cron, a.timezone, new Date()));
      else await completeAutomation(a);
      void runReflexionForAutomation(a).catch(e => console.error('[reflexion] scheduled run failed', e));
      continue;
    }

    try {
      // At-least-once: we mark the row done/rescheduled only AFTER the send. A crash
      // in the gap re-fires it after the lease lapses. That's the deliberate choice —
      // for reminders an occasional duplicate beats a silent miss.
      // Two-phase through the mouth: the (possibly minutes-long) Ops leg runs HERE, outside any
      // lock; the history-reading VOICE runs inside the per-chat lock via the thunk, so the
      // reach-out blends into the thread exactly as it is when it actually speaks — it can never
      // barge in voiced against a moment that a queued reply has already moved past.
      const { voice } = await prepareAutonomeJob(a);
      await sendFollowUp(a.chatId, voice, { record: true });

      if (a.scheduleKind === 'cron' && a.cron) {
        await rescheduleAutomation(a, nextRunAt(a.cron, a.timezone, new Date()));
      } else {
        await completeAutomation(a);
      }
      console.log(`[autonome] fired automation ${a.id} (${a.scheduleKind}, source=${a.source})`);
    } catch (err) {
      const msg = (err as Error)?.message ?? 'job failed';
      console.error(`[autonome] automation ${a.id} failed`, err);
      if (a.scheduleKind === 'cron' && a.cron) {
        if (a.attempts + 1 < MAX_ATTEMPTS) {
          // Transient failure — back off and retry this occurrence.
          await failAutomation(a, msg, new Date(Date.now() + backoffMs(a.attempts)).toISOString());
        } else {
          // Out of retries: skip this occurrence, reset the counter, keep the series alive.
          await failAutomation(a, msg, nextRunAt(a.cron, a.timezone, new Date()), true);
        }
      }
      // One-time rows were already retired ('done') by the atomic claim, so a failed
      // send is NOT retried — they fire at most once. A rare miss beats the repeat loop.
    }
  }
}

// Hourly janitor piggybacked on the runner tick: hard-delete short-term memory rows well
// past expiry (the 48h grace keeps ≥24h of context available for Reflexion's daily pass).
const SWEEP_INTERVAL_MS = 60 * 60 * 1000;
let lastSweepAt = 0;

function maybeSweepShortTerm(): void {
  if (Date.now() - lastSweepAt < SWEEP_INTERVAL_MS) return;
  lastSweepAt = Date.now();
  void sweepExpiredShortTerm()
    .then(n => { if (n > 0) console.log(`[memory-short] swept ${n} expired row(s)`); })
    .catch(e => console.error('[memory-short] sweep failed', e));
}

export function startAutonome(sendFollowUp: SendFollowUp): void {
  if (process.env.AUTONOME_ENABLED === 'false') {
    console.log('[autonome] disabled (AUTONOME_ENABLED=false)');
    return;
  }
  console.log(`[autonome] starting — every ${Math.round(INTERVAL_MS / 1000)}s`);
  // First pass shortly after boot, then on the interval.
  setTimeout(() => {
    void runAutonomeOnce(sendFollowUp).catch(e => console.error('[autonome] tick failed', e));
    maybeSweepShortTerm();
  }, 10_000);
  setInterval(() => {
    void runAutonomeOnce(sendFollowUp).catch(e => console.error('[autonome] tick failed', e));
    maybeSweepShortTerm();
  }, INTERVAL_MS);
}
