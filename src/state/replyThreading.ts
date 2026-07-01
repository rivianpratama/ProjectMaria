// Per-bubble native reply threading. Pure, side-effect-free logic so the WHEN-rule and all the
// fallbacks are unit-testable without the network (mirrors batchTiming.ts / interveningMessages.ts).
//
// The model prefixes a bubble with a hidden routing tag `[[re:N]]` (N = 1-based index of the incoming
// message that bubble answers). It is stripped before sending, never shown, and never counts toward
// the word limit. The tag survives splitIntoBubbles/cleanResponse (those touch only ---, newlines,
// spaced dashes, markdown, and number ranges — none touch `[[re:N]]`).
//
// See src/agents/convo/Context.md ("Which incoming message each bubble answers") for the model side.

import type { ReplyTo } from '../webhook/types.js';

// A well-formed tag at the very START of a bubble → the message index it answers.
export const REPLY_TAG_HEAD = /^\s*\[\[re:(\d{1,2})\]\]\s*/;
// Backstop: ANY `[[re:...]]` shape anywhere (even malformed like `[[re:none]]` or a mid-bubble slip),
// scrubbed defensively so a routing tag can never reach the user — mirrors redactInternalTools.
export const STRAY_TAG = /\[\[re:[^\]]*\]\]/gi;

/**
 * Remove any reply-routing tag from a single bubble. Idempotent and safe on already-clean text:
 * returns the input untouched when there's no tag, so it never mangles normal bubbles.
 */
export function stripReplyTag(text: string | null | undefined): string {
  if (!text) return text ?? '';
  const out = text.replace(STRAY_TAG, '');
  if (out === text) return text;                       // fast path: nothing removed, don't touch spacing
  return out.replace(/[ \t]{2,}/g, ' ').trim();        // tidy the gap the removed tag left; keep newlines
}

/**
 * Parse a leading `[[re:N]]` off a bubble. Returns the 1-based index (or null if untagged) and the
 * tag-stripped text (also scrubbed of any stray tags further in).
 */
export function parseReplyTag(segment: string): { index: number | null; text: string } {
  const m = segment.match(REPLY_TAG_HEAD);
  if (!m) return { index: null, text: stripReplyTag(segment) };
  const index = parseInt(m[1], 10);
  return { index: Number.isNaN(index) ? null : index, text: stripReplyTag(segment.slice(m[0].length)) };
}

export interface ResolveOpts {
  // True when the user sent 2+ messages this turn: every bubble threads to the message it answers.
  isBurst: boolean;
  // When the user tapped reply on a past/non-latest bubble: the target their reply threads back to.
  tappedReplyTo?: ReplyTo;
}

/**
 * Turn the raw split segments of a reply into the bubbles we actually send plus their per-bubble
 * native-reply targets, applying the WHEN-rule and all the fallbacks in ONE place.
 *
 * - Tags are stripped; a segment that is ONLY a tag (e.g. the model put `[[re:1]]` on its own line)
 *   carries its index onto the NEXT content bubble and is itself dropped — so an accidental newline
 *   between the tag and its text still threads correctly instead of silently misfiring.
 * - Burst: a bubble tagged with a valid N threads to that message; an untagged/out-of-range bubble
 *   falls back to the tapped-reply target if present, else the LAST incoming message (so no burst
 *   bubble is ever left unthreaded — the user's "every bubble" rule).
 * - Single message: tags are ignored; thread only when the user tapped reply, else clean (undefined).
 * - An index that maps to no real incoming id never produces a bogus/empty message_id.
 */
export function resolveOutboundBubbles(
  segments: string[],
  incomingMessageIds: string[],
  opts: ResolveOpts,
): { bubbles: string[]; targets: (ReplyTo | undefined)[] } {
  const bubbles: string[] = [];
  const targets: (ReplyTo | undefined)[] = [];
  let pendingIndex: number | null = null; // from a tag-only segment, applied to the next content bubble

  const idFor = (index: number | null): ReplyTo | undefined => {
    if (index == null) return undefined;
    const id = incomingMessageIds[index - 1]; // 1-based
    return id ? { message_id: id } : undefined;
  };
  const lastId = incomingMessageIds.length ? incomingMessageIds[incomingMessageIds.length - 1] : undefined;
  const lastTarget: ReplyTo | undefined = lastId ? { message_id: lastId } : undefined;

  for (const seg of segments) {
    const { index, text } = parseReplyTag(seg);
    if (!text) {
      if (index != null) pendingIndex = index; // carry the tag forward; drop this empty segment
      continue;
    }
    const effIndex = index ?? pendingIndex;
    pendingIndex = null;

    const target = opts.isBurst
      ? (idFor(effIndex) ?? opts.tappedReplyTo ?? lastTarget) // burst: always thread to something recent
      : opts.tappedReplyTo;                                    // single: thread only when they tapped reply

    bubbles.push(text);
    targets.push(target);
  }

  return { bubbles, targets };
}
