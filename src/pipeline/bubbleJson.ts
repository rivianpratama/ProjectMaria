// The JSON-bubble boundary. Every user-facing agent now REPLIES with a JSON envelope
// (`{"bubbles":[{"text":"…","re"?:N}]}`) instead of `---`-separated prose — JSON is far more
// steerable than a prose "put --- between thoughts" rule. This module is the ONE place that turns
// that envelope back into the legacy internal wire format (`[[re:N]]first\n---\nsecond`), so every
// downstream consumer — guardrails, splitIntoBubbles, resolveOutboundBubbles, sendBubbles, history
// recording — stays byte-for-byte unchanged (they already speak that format).
//
// Design (mirrors the sibling AICommenter parser in Martins-Crib): a validation-gated 4-tier parse
// (fenced JSON → direct parse → outermost-brace extract → jsonrepair) so a truncated or lightly
// malformed reply still lands, and — critically — anything that ISN'T a valid envelope falls back to
// the raw text unchanged, which the legacy splitter (bubbles.ts) then handles. No user turn is ever
// dropped, and a persona that hasn't been flipped to JSON yet (plain `---` prose) passes straight
// through. See docs/PROMPTING_CHARTER.md §10.1 (code backstops) and the plan for the full rationale.

import { jsonrepair } from 'jsonrepair';

/** One chat bubble. `re` (optional) is the 1-based index of the burst message this bubble answers —
 *  it renders back into the legacy `[[re:N]]` routing prefix that replyThreading.ts resolves. */
export interface BubbleJson {
  text: string;
  re?: number;
}

/** The full parsed reply: bridged text plus the optional per-turn self-reported confidence.
 *  `confidenceLevel` is the AICommenter `convinced_level` analog (0–100) — how confident the model
 *  is in the facts/answer this turn. undefined when the model omitted it or it was out of range. */
export interface ParsedReply {
  legacyText: string | null;
  confidenceLevel?: number;
}

/** Internal: a validated envelope — bubbles + optional confidence — before it's bridged to text. */
interface Envelope {
  bubbles: BubbleJson[];
  confidenceLevel?: number;
}

// A reply over this many bubbles is a persona failure, not a real text — cap it so a runaway model
// can't fan out hundreds of sends. Generous: no genuine reply (even a multi-part Judge surfacing)
// approaches it, so hitting the cap is logged as a slip rather than silently swallowed.
export const MAX_BUBBLES = 12;

// The exact envelope shape, as a JSON Schema for OpenRouter structured outputs (response_format:
// json_schema). This ENFORCES valid JSON at the API — the fix for weaker tool-calling models
// (deepseek-v4-flash) that otherwise emit prose text when a tool set is present. Verified to coexist
// with `tools`: the model still emits a tool_call when it needs one (content null); otherwise it emits
// schema-valid JSON. Strict mode requires every property listed in `required` + additionalProperties
// false, so the two optionals are nullable-and-required (`confidence_level` / `re` = null when N/A) —
// parseReply already drops a null/out-of-range value. Kept in lockstep with validateEnvelope above.
export const BUBBLE_ENVELOPE_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['confidence_level', 'bubbles'],
  properties: {
    confidence_level: { type: ['integer', 'null'], description: '0-100, how sure you are of what they mean and the answer; null if not applicable to this reply' },
    bubbles: {
      type: 'array',
      description: 'each item is one short text bubble you send, in order',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 're'],
        properties: {
          text: { type: 'string', description: 'one short thought — one sentence or question, ideally 5-12 words, never past 20' },
          re: { type: ['integer', 'null'], description: '1-based index of the incoming burst message this bubble quotes, or null' },
        },
      },
    },
  },
};

// re is a 1..2-digit index into the burst manifest; anything else is a model slip and is dropped
// (the bubble still sends, just unthreaded) rather than producing a bogus quote target.
const MAX_RE = 99;

function tryParse(s: string): unknown | undefined {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}

// jsonrepair throws on input it can't rescue; swallow to '' so the follow-up JSON.parse just misses.
function safeRepair(s: string): string {
  try {
    return jsonrepair(s);
  } catch {
    return '';
  }
}

// Pull the outermost {...} or [...] out of prose-wrapped output ("sure! {…} hope that helps").
// Picks whichever bracket opens FIRST so a bare-array envelope isn't mis-sliced into its first object.
function extractOutermost(s: string): string | null {
  const firstObj = s.indexOf('{');
  const firstArr = s.indexOf('[');
  if (firstObj === -1 && firstArr === -1) return null;
  const useObj = firstArr === -1 || (firstObj !== -1 && firstObj < firstArr);
  const open = useObj ? firstObj : firstArr;
  const close = s.lastIndexOf(useObj ? '}' : ']');
  return close > open ? s.slice(open, close + 1) : null;
}

// Index of the first opening bracket ({ or [) in the string, or -1. Used to anchor tier-4 repair.
function firstBracketIndex(s: string): number {
  const o = s.indexOf('{');
  const a = s.indexOf('[');
  if (o === -1) return a;
  if (a === -1) return o;
  return Math.min(o, a);
}

function isBubblesObject(v: unknown): v is { bubbles: unknown[] } {
  return !!v && typeof v === 'object' && !Array.isArray(v)
    && Array.isArray((v as { bubbles?: unknown }).bubbles);
}

// Pull the envelope-level confidence (0–100) off a canonical object, or undefined. Tolerant of a
// couple of key/format variants a model might emit; a numeric value is rounded and CLAMPED into
// [0,100] (so "150" → 100, "-5" → 0), a non-numeric ("high") is dropped. Never fails the envelope —
// the bubbles ship regardless, this is a side signal (charter §4.1 calibration).
function extractConfidence(v: Record<string, unknown>): number | undefined {
  const raw = v.confidence_level ?? v.confidenceLevel ?? v.confidence;
  let n: number | undefined;
  if (typeof raw === 'number' && Number.isFinite(raw)) n = raw;
  else if (typeof raw === 'string' && /^-?\d+(?:\.\d+)?$/.test(raw.trim())) n = parseFloat(raw);
  if (n == null) return undefined;
  return Math.min(100, Math.max(0, Math.round(n)));
}

// Extract one bubble from a raw item — an object with a `text` field, or a bare string. Returns null
// for an item with no usable text (dropped, not fatal). `re` is coerced from an int or numeric string
// and range-checked; anything else is dropped so the bubble still sends, just unthreaded.
function coerceBubble(item: unknown): BubbleJson | null {
  let text: string | undefined;
  let re: number | undefined;

  if (typeof item === 'string') {
    text = item;
  } else if (item && typeof item === 'object') {
    const t = (item as { text?: unknown }).text;
    if (typeof t === 'string') text = t;
    else if (typeof t === 'number' || typeof t === 'boolean') text = String(t);

    const r = (item as { re?: unknown }).re;
    if (typeof r === 'number' && Number.isInteger(r) && r >= 1 && r <= MAX_RE) re = r;
    else if (typeof r === 'string' && /^\d{1,2}$/.test(r.trim())) {
      const n = parseInt(r, 10);
      if (n >= 1 && n <= MAX_RE) re = n;
    }
  }

  if (text == null) return null;
  const trimmed = text.trim();
  if (!trimmed) return null;
  return re != null ? { text: trimmed, re } : { text: trimmed };
}

// Collect items into bubbles. Over the cap we keep the first MAX_BUBBLES-1 PLUS the final bubble —
// personas put the action/question/consent link last, and the send path's contract is "never drop a
// word" — rather than truncating the tail. A cap hit is a persona slip, so it's logged.
function collectBubbles(items: unknown[]): BubbleJson[] {
  const all: BubbleJson[] = [];
  for (const item of items) {
    const b = coerceBubble(item);
    if (b) all.push(b);
  }
  if (all.length <= MAX_BUBBLES) return all;
  console.warn(`[bubbles] capped a reply at ${MAX_BUBBLES} bubbles (model overran) — kept the last one`);
  return [...all.slice(0, MAX_BUBBLES - 1), all[all.length - 1]];
}

/**
 * Coerce a parsed value into a clean bubble list, or null if it isn't an envelope. Shape rules:
 *   - canonical `{bubbles:[...]}` object  → always an envelope (empty `[]` = a deliberate tool-only turn)
 *   - array whose items are ALL canonical objects (jsonrepair wraps `\n`-joined multi-block replies
 *     into such an array) → merge their bubbles
 *   - a BARE array of bubble items        → ONLY when `allowBareArray` (tier 1, the whole input parsed
 *     cleanly) AND it yields ≥1 bubble
 * Requiring the canonical OBJECT shape for anything EXTRACTED or REPAIRED (tiers 2–4) is the load-
 * bearing safety property: it stops jsonrepair from manufacturing envelopes out of bracketed prose
 * ("[1]" citations, "[done]", "[$1,800 - $2,000]" ranges, a legacy "[[re:N]]" tag) — all of which can
 * only ever produce a bare array, which is rejected here and falls through to raw passthrough.
 */
function validateEnvelope(v: unknown, allowBareArray: boolean): Envelope | null {
  if (isBubblesObject(v)) {
    return { bubbles: collectBubbles(v.bubbles), confidenceLevel: extractConfidence(v as Record<string, unknown>) };
  }
  if (Array.isArray(v) && v.length > 0 && v.every(isBubblesObject)) {
    const merged: unknown[] = [];
    let confidenceLevel: number | undefined;
    for (const o of v) {
      merged.push(...(o as { bubbles: unknown[] }).bubbles);
      if (confidenceLevel == null) confidenceLevel = extractConfidence(o as Record<string, unknown>);
    }
    return { bubbles: collectBubbles(merged), confidenceLevel };
  }
  if (allowBareArray && Array.isArray(v)) {
    const out = collectBubbles(v);
    return out.length ? { bubbles: out } : null;   // a bare array that yields no bubble is not a meaningful envelope
  }
  return null;
}

/**
 * Parse a model reply into bubbles, or null if it isn't a JSON envelope. Four tiers, each gated by
 * validateEnvelope so prose that merely contains braces (or a jsonrepair "fix" of plain text) can't
 * masquerade as an envelope:
 *   1. strip ```json fences → JSON.parse
 *   2. extract the outermost {…}/[…] → JSON.parse   (prose-wrapped JSON)
 *   3. jsonrepair that candidate                     (trailing commas, single quotes, unquoted keys)
 *   4. jsonrepair the whole string                   (rescues a max_tokens-truncated envelope)
 * Returns the {bubbles, confidenceLevel?} envelope (bubbles may be `[]` for a tool-only turn), or
 * null when nothing validates.
 */
function parseEnvelope(raw: string | null | undefined): Envelope | null {
  if (!raw || !raw.trim()) return null;

  const stripped = raw
    .replace(/^﻿/, '')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();

  // tier 1 — direct parse of the WHOLE string. The only tier that accepts a bare top-level array,
  // since here the array IS the entire reply (not something scraped out of surrounding prose).
  const t1 = tryParse(stripped);
  if (t1 !== undefined) {
    const v = validateEnvelope(t1, true);
    if (v) return v;
  }

  // tiers 2 + 3 — the outermost brace-delimited candidate → parse, then jsonrepair. Canonical object
  // required (allowBareArray=false), so a bracketed prose fragment can't slip through.
  const candidate = extractOutermost(stripped);
  if (candidate && candidate !== stripped) {
    const t2 = tryParse(candidate);
    if (t2 !== undefined) {
      const v = validateEnvelope(t2, false);
      if (v) return v;
    }
    const repaired = safeRepair(candidate);
    if (repaired) {
      const t3 = tryParse(repaired);
      if (t3 !== undefined) {
        const v = validateEnvelope(t3, false);
        if (v) return v;
      }
    }
  }

  // tier 4 — jsonrepair from the first opening bracket to the end. Rescues a max_tokens-truncated
  // envelope (even with a stray leading char or short prose prefix) and `\n`-joined multi-block
  // replies (jsonrepair wraps those into an array of canonical objects, which validateEnvelope merges).
  // Safe on ordinary prose precisely because validateEnvelope(…, false) demands the canonical
  // `{bubbles:[…]}` shape here — prose (even bracketed prose) can only ever repair into a bare array.
  const open = firstBracketIndex(stripped);
  if (open !== -1) {
    const repairedTail = safeRepair(stripped.slice(open));
    if (repairedTail) {
      const t4 = tryParse(repairedTail);
      if (t4 !== undefined) {
        const v = validateEnvelope(t4, false);
        if (v) return v;
      }
    }
  }

  return null;
}

/**
 * Back-compatible bubbles-only parse: the {bubbles} of a valid envelope (possibly `[]` for a
 * tool-only turn), or null when the reply isn't a JSON envelope. `parseReply` exposes the confidence.
 */
export function parseBubblesJson(raw: string | null | undefined): BubbleJson[] | null {
  const e = parseEnvelope(raw);
  return e ? e.bubbles : null;
}

/**
 * Render parsed bubbles into the legacy internal wire format the send path already consumes:
 * `[[re:2]]first\n---\nsecond`. Returns null for an empty list (a tool-only turn → the caller's
 * never-go-silent fallbacks take over). The `\n---\n` join and `[[re:N]]` prefix are exactly what
 * splitIntoBubbles + resolveOutboundBubbles re-split and resolve, so the round trip is lossless and
 * the per-bubble backstops (splitLongBubble, cleanResponse) still fire on each.
 */
export function bubblesToLegacyText(bubbles: BubbleJson[]): string | null {
  if (!bubbles.length) return null;
  return bubbles
    .map(b => (b.re != null ? `[[re:${b.re}]]${b.text}` : b.text))
    .join('\n---\n');
}

/**
 * The single entry point every user-facing producer calls on `res.text`. Format-agnostic:
 *   - a JSON envelope → legacy `---` text (ready for the unchanged send path)
 *   - a valid EMPTY envelope (`{"bubbles":[]}`) → null (tool-only turn; caller's fallbacks fire)
 *   - anything that isn't an envelope (incl. plain `---` prose from a not-yet-flipped persona, or a
 *     garbled reply) → the raw text UNCHANGED, so the legacy splitter handles it and no turn is lost
 */
export function normalizeLlmText(raw: string | null | undefined): string | null {
  return parseReply(raw).legacyText;
}

/**
 * The full parse every user-facing producer needs: bridged `legacyText` (for the send path) PLUS the
 * self-reported `confidenceLevel` (0–100, for the calibration loop). Same format-agnostic fallback as
 * normalizeLlmText:
 *   - a JSON envelope → { legacyText: bridged `---` text (or null if empty/tool-only), confidenceLevel }
 *   - non-envelope prose (not-yet-flipped persona or garble) → { legacyText: raw } (no confidence)
 *   - empty/whitespace/null → { legacyText: null }
 */
export function parseReply(raw: string | null | undefined): ParsedReply {
  if (raw == null) return { legacyText: null };
  const env = parseEnvelope(raw);
  if (env == null) {
    if (!raw.trim()) return { legacyText: null };
    // Every user-facing persona is on the JSON envelope now, so a non-JSON reply reaching here is a
    // persona slip (not a routine legacy passthrough). Log it — the legacy splitter still ships the
    // reply, so nothing breaks, but this is the flip-week telemetry signal (charter §13). One line,
    // never throws (mirrors the guardrail tripwire logs). No confidence is available from prose.
    console.warn('[bubbles] reply did not parse as a JSON envelope — using the legacy splitter');
    return { legacyText: raw };
  }
  return { legacyText: bubblesToLegacyText(env.bubbles), confidenceLevel: env.confidenceLevel };
}
