// Pure decision logic for the adaptive burst batcher (the timer plumbing lives in index.ts).
// Kept side-effect-free so the reliability-critical rules can be unit-tested directly:
//  - a quick multi-message burst is collected and answered once,
//  - a lone message is answered after a short settle (snappy),
//  - and crucially, a flush can NEVER hang on a flaky typing indicator.

export interface TypingEntry { isTyping: boolean; at: number }
export interface BatchState { firstQueuedAt: number | null; lastActivityAt: number }

/**
 * "Typing" only counts as fresh for one settle window after the last typing event. A stale
 * 'started' with no matching 'stopped' (common on iMessage) therefore self-expires and can never
 * hold the batch open indefinitely.
 */
export function isTypingFresh(t: TypingEntry | undefined, now: number, settleMs: number): boolean {
  return !!t?.isTyping && now - t.at < settleMs;
}

/**
 * Whether the batch should be flushed NOW. Two independent triggers:
 *  - CAP: firstQueuedAt is older than maxWaitMs. NOT gated on typing — this is the guarantee that a
 *    missing typing.stopped can never stall the reply past the ceiling.
 *  - SETTLE: no activity for settleMs AND the user isn't (freshly) typing — the common, snappy path.
 */
export function shouldFlush(
  state: BatchState,
  typing: TypingEntry | undefined,
  now: number,
  settleMs: number,
  maxWaitMs: number,
): boolean {
  const capReached = state.firstQueuedAt != null && now - state.firstQueuedAt >= maxWaitMs;
  const settleReached = !isTypingFresh(typing, now, settleMs) && now - state.lastActivityAt >= settleMs;
  return capReached || settleReached;
}
