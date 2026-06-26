// Gmail push subscription management. We register a users.watch on each connected agent's
// INBOX, pointing at a Cloud Pub/Sub topic; Google then POSTs a notification to /webhook/gmail
// whenever new mail arrives, which fires the Judge in real time. A watch lapses in <=7 days,
// so we renew daily. Requires GMAIL_PUBSUB_TOPIC (the fully-qualified topic name) to be set;
// without it, push is simply off and the backstop poll carries discovery.
import { watchMailbox } from '../services/gmail.js';
import { getMemory, setPreference } from '../db/repositories/memory.js';
import { listConnectedHandles } from '../db/repositories/tokens.js';
import { GmailReauthRequired } from '../oauth/google.js';

const RENEWAL_INTERVAL_MS = Number(process.env.GMAIL_WATCH_RENEWAL_MS || 24 * 60 * 60 * 1000);

function topicName(): string | undefined {
  return process.env.GMAIL_PUBSUB_TOPIC || undefined;
}

/**
 * Register/refresh the push watch for one handle and persist what we learned. The historyId is
 * only written the FIRST time (it's our sync cursor); on renewals we leave the advancing cursor
 * alone and just refresh the email mapping + expiration.
 */
export async function startWatchForHandle(handle: string): Promise<void> {
  const topic = topicName();
  if (!topic) return;
  try {
    const { emailAddress, historyId, expiration } = await watchMailbox(handle, topic);
    if (emailAddress) await setPreference(handle, 'gmail_address', emailAddress);
    if (expiration) await setPreference(handle, 'gmail_watch_expiration', expiration);
    const memory = await getMemory(handle);
    if (historyId && !memory?.prefs?.gmail_watch_history_id) {
      await setPreference(handle, 'gmail_watch_history_id', historyId);
    }
    console.log(`[watch] registered Gmail push for ${handle} (expires ${expiration ?? '?'})`);
  } catch (err) {
    if (err instanceof GmailReauthRequired) { console.log(`[watch] ${handle} needs re-auth; skipping watch`); return; }
    console.error(`[watch] failed to register watch for ${handle}`, err);
  }
}

/** Daily renewal sweep (also re-establishes every watch after a restart). */
export function startWatchRenewal(): void {
  if (!topicName()) {
    console.log('[watch] GMAIL_PUBSUB_TOPIC not set — Gmail push disabled (backstop poll only)');
    return;
  }
  console.log(`[watch] renewal sweep starting — every ${Math.round(RENEWAL_INTERVAL_MS / 3_600_000)}h`);
  const tick = async () => {
    try {
      const handles = await listConnectedHandles();
      for (const handle of handles) await startWatchForHandle(handle);
    } catch (err) {
      console.error('[watch] renewal tick failed', err);
    }
  };
  setTimeout(() => void tick(), 20_000);
  setInterval(() => void tick(), RENEWAL_INTERVAL_MS);
}
