/**
 * Cross-provider fallback policy: when a primary-lane error may be salvaged by re-running the
 * request on the OTHER provider, vs when it must fail loud.
 *
 * The stakes are cost, not just correctness. The fallback lane can carry a completely different
 * billing profile (July 24: a dead Anthropic lane silently rerouted every Ops call to an
 * OpenRouter deep-research model at 100-880x the token bill). A deterministic error — a config
 * mistake, an SDK guard, an abort — re-fires on every call, so "fall back and hope" turns a loud
 * one-time failure into a permanent silent reroute. Only genuinely transient errors fall back.
 */

/** Deterministic SDK/client guards that a retry cannot fix (they re-throw identically forever).
 *  The Anthropic SDK's non-streaming 10-minute guard is the canonical one: it is thrown
 *  client-side with NO status, so without this check it looks exactly like a network blip. */
const CONFIG_GUARD_PATTERNS = [/streaming is strongly recommended/i];

/** Errors marked by callers (budget guards) that must fail loud instead of re-billing elsewhere. */
export function isNonFallbackable(err: unknown): boolean {
  return (err as { nonFallbackable?: boolean })?.nonFallbackable === true;
}

/** Retryable = transient. 4xx auth/validation must fail loud (no silent double-billing). */
export function shouldFallback(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  if (typeof status === 'number') return status >= 500 || status === 429;

  // Statusless from here down: could be a network drop (retryable) or a client-side guard (not).
  if (isNonFallbackable(err)) return false;

  // A cancelled request must not spawn a second billed call on the other provider. Abort errors
  // are shape-shifters: DOM aborts carry name 'AbortError', but Anthropic's APIUserAbortError never
  // sets .name (runtime name is 'Error'), so match the constructor and the SDKs' fixed messages
  // too. Belt only — callLLM's req.signal.aborted check is the authoritative guard.
  const name = (err as { name?: string })?.name ?? '';
  const ctor = (err as object)?.constructor?.name ?? '';
  if (name === 'AbortError' || name === 'APIUserAbortError' || ctor === 'APIUserAbortError') return false;
  const message = String((err as Error)?.message ?? err);
  if (/request was aborted|user aborted a request/i.test(message)) return false;

  if (CONFIG_GUARD_PATTERNS.some(p => p.test(message))) return false;

  // Network/connection errors (no status) are retryable.
  return true;
}
