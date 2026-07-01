// Pure decision logic for the burst batcher (the timer plumbing lives in index.ts). Kept
// side-effect-free so the rules can be unit-tested directly. Batching does NOT consult the user's
// typing indicator — it proved unreliable (Linq/iMessage). It's a plain ROLLING window:
//  - flush `settleMs` (5s) after the LAST message,
//  - every new message RESETS the window to 5s (it never accumulates to 10/15s, and there is no
//    total-time ceiling — a burst is fully compiled no matter how long, then answered once it's
//    been quiet for 5s).

export interface TypingEntry { isTyping: boolean; at: number }
export interface BatchState { lastActivityAt: number }

/**
 * Whether the user is (freshly) typing — used ONLY by the opt-in waitForUserQuiet send-pause, NOT
 * by batching. "Typing" counts as fresh only for one window after the last event, so a stale
 * 'started' with no matching 'stopped' self-expires.
 */
export function isTypingFresh(t: TypingEntry | undefined, now: number, freshMs: number): boolean {
  return !!t?.isTyping && now - t.at < freshMs;
}

/** Flush once it's been quiet for `settleMs` since the last message. Rolling; no ceiling. */
export function shouldFlush(state: BatchState, now: number, settleMs: number): boolean {
  return now - state.lastActivityAt >= settleMs;
}
