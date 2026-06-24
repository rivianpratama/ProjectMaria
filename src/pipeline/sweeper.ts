// Proactive deadline sweeper (inventory bucket 5). Runs in-process on the VM.
// Claims due reminders, sends an unprompted iMessage, and marks alerted_at so
// each reminder fires exactly once (self-healing across restarts).
import { claimDueReminders, markReminderAlerted, markReminderFailed } from '../db/repositories/reminders.js';

type SendFollowUp = (chatId: string, text: string) => Promise<void>;

const INTERVAL_MS = Number(process.env.SWEEP_INTERVAL_MS || 30 * 60 * 1000);
const BATCH = 20;
// FLAG: per-agent timezone not stored yet — use a constant until agents.agent_tz exists.
const QUIET_TZ = 'America/Chicago';

function inQuietHours(): boolean {
  try {
    const hour = Number(new Intl.DateTimeFormat('en-US', { hour: 'numeric', hour12: false, timeZone: QUIET_TZ }).format(new Date()));
    return hour >= 21 || hour < 8;
  } catch {
    return false;
  }
}

function voiceAlert(message: string | null): string {
  const body = message || 'you have a deadline coming up in the next 48h';
  return `heads up 👋\n---\n${body}\n---\njust flagging so you dont miss it`;
}

export async function runSweepOnce(sendFollowUp: SendFollowUp): Promise<void> {
  if (inQuietHours()) return; // defer; reminders stay pending and fire after 8am
  const due = await claimDueReminders(BATCH);
  for (const r of due) {
    if (!r.chatId) { await markReminderFailed(r.id, 'no chat_id on reminder'); continue; }
    try {
      await sendFollowUp(r.chatId, voiceAlert(r.message));
      await markReminderAlerted(r.id);
      console.log(`[sweeper] proactive alert sent for reminder ${r.id}`);
    } catch (err) {
      console.error(`[sweeper] failed to send reminder ${r.id}`, err);
      await markReminderFailed(r.id, (err as Error)?.message ?? 'send failed');
    }
  }
}

export function startSweeper(sendFollowUp: SendFollowUp): void {
  if (process.env.SWEEP_ENABLED === 'false') {
    console.log('[sweeper] disabled (SWEEP_ENABLED=false)');
    return;
  }
  console.log(`[sweeper] starting — every ${Math.round(INTERVAL_MS / 60000)} min`);
  // First pass shortly after boot, then on the interval.
  setTimeout(() => void runSweepOnce(sendFollowUp).catch(e => console.error('[sweeper] tick failed', e)), 15_000);
  setInterval(() => void runSweepOnce(sendFollowUp).catch(e => console.error('[sweeper] tick failed', e)), INTERVAL_MS);
}
