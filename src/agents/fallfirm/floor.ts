// The irreducible floor — the ONLY hardcoded user-facing copy left in the codebase.
//
// Fallfirm (client.ts) re-voices every failure and confirmation through the LLM so the user never
// sees dev copy. But Fallfirm is itself an LLM call, and "never go silent" is absolute — so when even
// Fallfirm's call throws or comes back empty (provider down, timeout), we still have to say SOMETHING.
// That backup-to-the-backup lives here: a tiny, generic, in-character line per outcome kind, all in
// one audited place. If you're adding a hardcoded user-facing string anywhere else, don't — route it
// through voiceOutcome() instead. Output is the legacy `\n---\n` bubble wire format the send path
// consumes; the per-bubble guardrails (redactInternalTools / stripOpsScaffolding) still run downstream.

import type { TaskKind } from '../types.js';

/** What happened, from the user's point of view — the thing Fallfirm (or this floor) must relay. */
export type OutcomeKind = 'confirmed' | 'failed' | 'needs_auth' | 'nothing_found';

export interface Outcome {
  kind: OutcomeKind;
  /** Plain description of what happened, for Fallfirm to VOICE (never shown to the user verbatim). */
  summary: string;
  /** Hard facts that must be relayed EXACTLY if voiced (a time, an amount) — fidelity. */
  facts?: string;
  /** A read-only consent URL, relayed verbatim on its own line (needs_auth). */
  consentUrl?: string;
  /** Optional steer for the failure ("ask them for the timing again"). */
  nextStep?: string;
  /** What the user originally asked, for seamless continuity. */
  originalRequest?: string;
}

/**
 * Last-resort line for when Fallfirm's own LLM call fails. Generic and in-voice; carries the one
 * fidelity-critical datum (the consent URL) but never fabricates specifics. Returns legacy bubble text.
 */
export function fallfirmFloor(o: Outcome): string {
  switch (o.kind) {
    case 'confirmed':
      return o.facts ? `done 👍\n---\n${o.facts}` : 'done 👍';
    case 'needs_auth':
      return o.consentUrl
        ? `that one needs your gmail\n---\ntap to connect, read-only:\n${o.consentUrl}`
        : 'that one needs your gmail connected first';
    case 'nothing_found':
      return "couldn't track that one down\n---\ni can come at it another way though";
    case 'failed':
    default:
      return "hit a snag on that just now\n---\ngive me a nudge in a bit and i'll sort it";
  }
}

// ── Instant progress/reassurance floor (no model turn to voice it) ────────────────────────────
// These are sent the INSTANT Convo delegates but wrote no line of its own (rare — the model normally
// writes one), or mid-run. Unlike a failure/confirmation, they precede a background Ops run and must
// go out immediately, so — like the long-wait heartbeat — they are NOT routed through Fallfirm's model
// call (that latency would defeat the reassurance). Centralized here so no instant copy is scattered.

const HOLDING: Partial<Record<TaskKind, string>> = {
  dealmachine: 'checking property records, one sec',
  contract_intel: 'finding that contract, one sec',
  pipeline_view: 'pulling your pipeline, one sec',
  party_map: "checking who's on the deal, one sec",
  contact_enrich: 'looking that up, one sec',
  email_draft: 'drafting that now',
  client_history: 'pulling their history, one sec',
  vision_escalation: 'taking a closer look at that photo',
};

/** Instant holding line when the model delegated without writing one. */
export function holdingFloor(kind: TaskKind): string {
  return HOLDING[kind] ?? 'on it, give me a sec';
}

/** Instant "still working" reassurance when a duplicate delegation was suppressed (nothing new to pull). */
export const STILL_ON_IT = 'still on that, hang tight';

/** Instant prompt when a consent link was generated but the model wrote no text of its own. */
export const GMAIL_CONNECT_PROMPT = 'tap the link to connect your gmail (read-only) and i can dig in';

/** The one long-wait heartbeat, fired by a timer mid-Ops-run (progress, not a failure/confirmation). */
export const LONG_WAIT_HEARTBEAT = "still on it — this one's a bigger pull";

/** Label floor for the whimsical text that accompanies an iMessage effect, when the tiny classifier
 *  that writes it fails. Mostly the effect's own name — no model turn worth spending on the fallback. */
export const effectLabelFloor = (effectName: string): string => `${effectName}!`;
