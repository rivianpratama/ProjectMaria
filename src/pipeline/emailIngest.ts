// Email ingestion pipeline (gated on Gmail being connected).
// - On first connect: backfill recent inbox, triage, and set reminders for anything
//   time-bound or important (context-saving — we read history once).
// - Ongoing: a poller checks each connected agent's inbox for new mail, triages it,
//   discards spam/noise, and creates reminders whose cadence scales with severity.
import { fetchInbox } from '../services/gmail.js';
import { triageEmail, Severity, Triage } from './triage.js';
import { createAutomation } from '../db/repositories/automations.js';
import { getMemory, setPreference } from '../db/repositories/memory.js';
import { listConnectedHandles } from '../db/repositories/tokens.js';
import { GmailReauthRequired } from '../oauth/google.js';
import { dateTimeInZone } from './zonedTime.js';
import type { DealEmail } from '../services/gmail.js';

const DAY = 86_400_000;
const HOUR = 3_600_000;

const BACKFILL_DAYS = Number(process.env.EMAIL_BACKFILL_DAYS || 60);
const BACKFILL_MAX = Number(process.env.EMAIL_BACKFILL_MAX || 40);
const POLL_MAX = Number(process.env.EMAIL_POLL_MAX || 25);
const POLL_INTERVAL_MS = Number(process.env.EMAIL_POLL_INTERVAL_MS || 15 * 60 * 1000);

/**
 * Dynamic reminder cadence. With a concrete deadline: lead times before it, more
 * and earlier for higher severity. Without a date (but important): a few nudges
 * starting now, again scaled by severity. Low + no date → no reminder (just noise).
 */
function severitySchedule(severity: Severity, deadlineMs?: number): Array<{ fireAt: number; tag: string }> {
  const now = Date.now();
  if (deadlineMs && deadlineMs > now) {
    const leads: Record<Severity, number[]> = {
      critical: [7 * DAY, 3 * DAY, DAY, 4 * HOUR],
      high: [3 * DAY, DAY],
      medium: [2 * DAY],
      low: [DAY],
    };
    return leads[severity]
      .map(lead => deadlineMs - lead)
      .filter(t => t > now + 60_000)
      .map((fireAt, i) => ({ fireAt, tag: `d${i}` }));
  }
  const offsets: Record<Severity, number[]> = {
    critical: [0, DAY, 3 * DAY],
    high: [0, DAY],
    medium: [0],
    low: [],
  };
  return offsets[severity].map((o, i) => ({ fireAt: now + o, tag: `n${i}` }));
}

function reminderText(t: Triage, email: DealEmail): string {
  const urgent = t.severity === 'high' || t.severity === 'critical' ? '⚠️ ' : '';
  const what = t.deadlineLabel || t.summary;
  const due = t.deadlineDate ? ` (due ${t.deadlineDate})` : '';
  return `${urgent}${what}${due}\nfrom: "${email.subject}"`;
}

/** Ingest + triage emails for one agent and create severity-scaled reminders. */
export async function ingestForHandle(
  handle: string,
  chatId: string | undefined,
  opts: { backfill: boolean },
): Promise<void> {
  const memory = await getMemory(handle);
  const targetChat = chatId || (memory?.prefs?.chat_id as string | undefined);
  if (!targetChat) {
    console.log(`[email] no chat_id for ${handle}; skipping ingestion`);
    return;
  }

  const watermark = Number(memory?.prefs?.email_watermark || 0);
  const alreadyIngested = memory?.prefs?.email_ingested === true;
  const doBackfill = opts.backfill && !alreadyIngested;

  let emails: DealEmail[];
  try {
    emails = await fetchInbox(handle, doBackfill
      ? { newerThanDays: BACKFILL_DAYS, maxResults: BACKFILL_MAX }
      : { afterEpochMs: watermark, maxResults: POLL_MAX });
  } catch (err) {
    if (err instanceof GmailReauthRequired) { console.log(`[email] ${handle} needs Gmail re-auth; skipping`); return; }
    console.error(`[email] fetchInbox failed for ${handle}`, err);
    return;
  }

  emails.sort((a, b) => a.internalDate - b.internalDate);
  let newest = watermark;
  let queued = 0;

  for (const email of emails) {
    if (email.internalDate <= watermark) continue;
    newest = Math.max(newest, email.internalDate);

    const t = await triageEmail(email);
    if (!t.important || t.category === 'spam' || t.category === 'promo') continue;

    // Anchor "5pm on the deadline date" to the agent's IANA timezone, not the host's,
    // so severitySchedule's lead times are computed off the correct local instant.
    const deadlineMs = t.deadlineDate ? dateTimeInZone(t.deadlineDate, { hour: 17 }) : undefined;
    const fires = severitySchedule(t.severity, Number.isNaN(deadlineMs) ? undefined : deadlineMs);
    for (const fire of fires) {
      // Branch A automation: Autonome voices the triaged summary in Maria's tone
      // (a big upgrade over the old fixed template). respect_quiet_hours keeps the
      // old "no 3am pings" behavior for these system-generated nudges. We leave
      // needs_ops off because the email isn't linked to a concrete deal here, so a
      // fire-time Ops call would have nothing solid to anchor to; enrich later once
      // a deal_id is resolvable.
      await createAutomation({
        agentHandle: handle,
        chatId: targetChat,
        source: 'email',
        instruction: reminderText(t, email),
        scheduleKind: 'once',
        nextRunAt: new Date(fire.fireAt).toISOString(),
        respectQuietHours: true,
        dedupeKey: `email:${email.id}:${fire.tag}`,
      });
      queued++;
    }
  }

  if (newest > watermark) await setPreference(handle, 'email_watermark', newest);
  if (doBackfill || !alreadyIngested) await setPreference(handle, 'email_ingested', true);
  if (emails.length) console.log(`[email] ${handle}: processed ${emails.length} email(s)${doBackfill ? ' (backfill)' : ''}, queued ${queued} automation(s)`);
}

/** Poll every connected agent's inbox on an interval. */
export function startEmailPoller(): void {
  if (process.env.EMAIL_POLL_ENABLED === 'false') {
    console.log('[email] poller disabled (EMAIL_POLL_ENABLED=false)');
    return;
  }
  console.log(`[email] poller starting — every ${Math.round(POLL_INTERVAL_MS / 60000)} min`);
  const tick = async () => {
    try {
      const handles = await listConnectedHandles();
      for (const handle of handles) {
        const mem = await getMemory(handle);
        const chatId = mem?.prefs?.chat_id as string | undefined;
        if (chatId) await ingestForHandle(handle, chatId, { backfill: false });
      }
    } catch (err) {
      console.error('[email] poll tick failed', err);
    }
  };
  setTimeout(() => void tick(), 30_000);
  setInterval(() => void tick(), POLL_INTERVAL_MS);
}
