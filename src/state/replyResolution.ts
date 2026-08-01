import { lookupSentBubble, listSentBubblesByReplyRoot } from '../db/repositories/sentMessages.js';
import { lookupInboundMessage } from '../db/repositories/inboundMessages.js';
import { getMessage } from '../linq/client.js';
import { record, noteTurnReply } from '../diagnostics/trace.js';

// Thread-aware resolution of a tapped reply's target. Linq reports a tapped reply by the message's
// THREAD ROOT id; since Maria's Ops answers are themselves sent threaded to the user's originating
// question, that root is often the USER'S OWN message rather than the bubble they actually tapped.
// The bare "is this one of Maria's bubbles?" lookup nulls out on those and the turn used to fall
// back to answering the latest sends. This resolver names all three outcomes explicitly instead.

export const THREAD_BUBBLE_CAP = 6;

export type ResolvedReply =
  // The tapped id is one of Maria's own bubbles — the exact bubble they replied to. `sentAtMs`/
  // `viaLiveFetch` are set only when recovered from Linq live (an old message past the local index),
  // which is also how the prompt decides the exchange is beyond Maria's visible recall window.
  | { kind: 'maria'; text: string; sentAtMs?: number; viaLiveFetch?: boolean }
  // The tapped id is the user's own earlier message — the root of a thread. What they tapped is
  // almost always one of Maria's answer bubbles IN that thread (mariaBubbles), send-ordered.
  | { kind: 'own-thread'; rootText: string; rootSenderHandle?: string; mariaBubbles: string[]; sentAtMs?: number; viaLiveFetch?: boolean }
  // The tapped id resolves to nothing — not local, and Linq couldn't return it (deleted, network
  // failure, or a cross-chat/forged id). Honest unknown: acknowledge and ask, never guess.
  | { kind: 'unresolved' };

/**
 * Resolve an inbound reply_to.message_id, thread-aware. Never throws; never returns null —
 * 'unresolved' IS the honest answer. Emits the dashboard turn:reply note itself (and, on an
 * unresolved target, a convo:reply_unresolved tripwire + a console warn), so both call sites in
 * index.ts stay one-liners.
 */
export async function resolveTappedReply(messageId: string, chatId: string): Promise<ResolvedReply> {
  // Parallel: the two point-reads add no wall time over a single lookup on the common paths.
  const [maria, inbound] = await Promise.all([
    lookupSentBubble(messageId, chatId),
    lookupInboundMessage(messageId, chatId),
  ]);

  let resolved: ResolvedReply;
  if (maria != null) {
    // A Maria bubble wins on any collision — it's the most specific, least ambiguous target.
    resolved = { kind: 'maria', text: maria };
  } else if (inbound != null) {
    const mariaBubbles = await listSentBubblesByReplyRoot(messageId, chatId, THREAD_BUBBLE_CAP);
    resolved = { kind: 'own-thread', rootText: inbound.content, rootSenderHandle: inbound.senderHandle, mariaBubbles };
  } else {
    // Local index aged out (older than ~7 days, or from before this feature shipped). The message
    // still lives on Linq's servers — pull it directly so an old tapped reply is still recoverable.
    resolved = await resolveViaLiveFetch(messageId, chatId);
  }

  noteTurnReply(chatId, {
    targetId: messageId,
    kind: resolved.kind,
    snippet: resolved.kind === 'maria' ? resolved.text.slice(0, 80)
      : resolved.kind === 'own-thread' ? resolved.rootText.slice(0, 80)
      : undefined,
  });
  return resolved;
}

/**
 * Live fallback: fetch the tapped message straight from Linq when neither local index knows it. Only
 * reached on a double-miss (old thread), so the one HTTP call it costs is rare. Chat-scoped like the
 * local lookups — a message from another chat (id collision, forged webhook body) must never leak in.
 * A true miss here (deleted / network failure / cross-chat) is the honest 'unresolved' + tripwire.
 */
async function resolveViaLiveFetch(messageId: string, chatId: string): Promise<ResolvedReply> {
  const fetched = await getMessage(messageId);
  if (!fetched || fetched.chatId !== chatId) {
    console.warn(`[reply] tapped-reply target could not be resolved (chat ${chatId}, id ${messageId})`);
    record({ type: 'event', label: 'convo:reply_unresolved', chatId, detail: { messageId, liveFetchMiss: true } });
    return { kind: 'unresolved' };
  }
  const sentAtMs = fetched.sentAtMs || undefined;
  if (fetched.isFromMe) {
    return { kind: 'maria', text: fetched.text, sentAtMs, viaLiveFetch: true };
  }
  // Their own message: still try to attach Maria's recorded answer bubbles in that thread (usually
  // empty for a pre-feature thread — the prompt section handles that honestly).
  const mariaBubbles = await listSentBubblesByReplyRoot(messageId, chatId, THREAD_BUBBLE_CAP);
  return { kind: 'own-thread', rootText: fetched.text, rootSenderHandle: fetched.senderHandle, mariaBubbles, sentAtMs, viaLiveFetch: true };
}
