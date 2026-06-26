// Autonome runner — the single in-process scheduler for ALL proactive outreach.
// Replaces the old deadline sweeper. Every minute it claims due automations
// (user-asked, email-triaged, or Ops-scheduled follow-ups), voices each through
// the Autonome agent (Maria's proactive persona, optionally running Ops first),
// and sends it via the same paced sender used for live replies. Self-healing
// across restarts: claims are leased, cron jobs reschedule, one-time jobs complete.
import {
  claimDueAutomations, rescheduleAutomation, completeAutomation, failAutomation, deferAutomation,
} from '../db/repositories/automations.js';
import { nextRunAt } from './cron.js';
import { runAutonomeJob } from '../agents/autonome/client.js';

type SendFollowUp = (chatId: string, text: string, opts?: { record?: boolean }) => Promise<void>;

const INTERVAL_MS = Number(process.env.AUTONOME_INTERVAL_MS || 60_000);
const BATCH = Number(process.env.AUTONOME_BATCH || 10);
const MAX_ATTEMPTS = 4;

// Quiet hours apply ONLY to rows with respect_quiet_hours=true (system-generated
// email reminders). User-set reminders fire at the exact time they chose.
function inQuietHours(timezone: string): boolean {
  try {
    const hour = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: timezone }).format(new Date()));
    return hour >= 21 || hour < 8;
  } catch {
    return false;
  }
}

function backoffMs(attempts: number): number {
  return Math.min(15 * 60_000, 60_000 * 2 ** attempts); // 1m, 2m, 4m, 8m … capped at 15m
}

export async function runAutonomeOnce(sendFollowUp: SendFollowUp): Promise<void> {
  const due = await claimDueAutomations(BATCH);
  for (const a of due) {
    // Quiet hours: push the row to the next 8am (local) and release the claim, so it
    // isn't held under a stale lease (or re-claimed every cycle) all night and fires
    // promptly once quiet hours end. Only respect_quiet_hours rows are gated.
    if (a.respectQuietHours && inQuietHours(a.timezone)) {
      await deferAutomation(a, nextRunAt('0 8 * * *', a.timezone, new Date()));
      continue;
    }

    try {
      // At-least-once: we mark the row done/rescheduled only AFTER the send. A crash
      // in the gap re-fires it after the lease lapses. That's the deliberate choice —
      // for reminders an occasional duplicate beats a silent miss.
      const text = await runAutonomeJob(a);
      if (text) await sendFollowUp(a.chatId, text, { record: true });

      if (a.scheduleKind === 'cron' && a.cron) {
        await rescheduleAutomation(a, nextRunAt(a.cron, a.timezone, new Date()));
      } else {
        await completeAutomation(a);
      }
      console.log(`[autonome] fired automation ${a.id} (${a.scheduleKind}, source=${a.source})`);
    } catch (err) {
      const msg = (err as Error)?.message ?? 'job failed';
      console.error(`[autonome] automation ${a.id} failed`, err);
      if (a.attempts + 1 < MAX_ATTEMPTS) {
        // Transient failure — back off and retry the SAME occurrence.
        await failAutomation(a, msg, new Date(Date.now() + backoffMs(a.attempts)).toISOString());
      } else if (a.scheduleKind === 'cron' && a.cron) {
        // A recurring job out of retries: don't kill the series over one bad day.
        // Skip this occurrence, reset the counter, and arm the next scheduled run.
        await failAutomation(a, msg, nextRunAt(a.cron, a.timezone, new Date()), true);
      } else {
        // A one-time job out of retries: park it as failed.
        await failAutomation(a, msg);
      }
    }
  }
}

export function startAutonome(sendFollowUp: SendFollowUp): void {
  if (process.env.AUTONOME_ENABLED === 'false') {
    console.log('[autonome] disabled (AUTONOME_ENABLED=false)');
    return;
  }
  console.log(`[autonome] starting — every ${Math.round(INTERVAL_MS / 1000)}s`);
  // First pass shortly after boot, then on the interval.
  setTimeout(() => void runAutonomeOnce(sendFollowUp).catch(e => console.error('[autonome] tick failed', e)), 10_000);
  setInterval(() => void runAutonomeOnce(sendFollowUp).catch(e => console.error('[autonome] tick failed', e)), INTERVAL_MS);
}
