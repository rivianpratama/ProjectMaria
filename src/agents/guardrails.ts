// Output guardrails for anything heading OUT to the user.
//
// Charter (docs/PROMPTING_CHARTER.md): Law 12 / §10.1 "back unrecoverable rules with code" —
// a tool-name leak is classified unrecoverable (a brand reaches the user once and trust is
// dented), so it gets a deterministic backstop. §3 Invariant Core ("never name internal
// machinery"); §9.4 the deliberately triple-guarded hand-back.
//
// This is a TRIPWIRE, not the primary defense. The persona prompts are the primary defense;
// every warning logged below means one of them slipped and needs reinforcing (§10.1, §13).
//
// Policy: the user must never see the name of an internal back-office tool. Right now that is
// DealMachine, the public-records property/people data source the Ops engine queries. The
// agents may name it freely to EACH OTHER (Convo's meta-prompt to Ops, the `dealmachine` task
// kind, Ops's own reasoning and tool calls); none of that is scrubbed. This only rewrites text
// on its way to the user, so a model slip — or the composer-failure path that relays Ops's raw
// summary with no model in the loop — can never leak the brand.
//
// Replacement keeps the sentence natural and on-voice ("from DealMachine" -> "from public
// records"). Matches DealMachine / "Deal Machine" / "deal-machine", any case, with an
// optional possessive. The trailing \b means tool identifiers like `dealmachine_request`
// (underscore is a word char, so no boundary after "machine") are left untouched — they
// only ever appear in internal prompts, never in user text, but this keeps us safe anyway.

interface RedactionRule {
  pattern: RegExp;
  replacement: string;
}

const INTERNAL_TOOL_REDACTIONS: RedactionRule[] = [
  { pattern: /\bdeal[\s-]?machine(?:['’]s)?\b/gi, replacement: 'public records' },
  // "Ops" is the second banned name — the back-line agent. To the user there is only Maria, so a
  // leaked "ops is pulling that up" cracks the single-entity seam the same way a brand does. The
  // rules are ordered most-specific-first and grammar-aware, so the common leak shapes degrade to
  // first-person Maria instead of garbled text. Bare "ops" is guarded against "co-ops" (the real
  // estate term) by the hyphen lookbehind; "oops"/"stops"/"workshops" never match \bops\b at all.
  { pattern: /\b(?:(?:my|the|our)\s+)?ops(?:\s+(?:engine|agent|team|side|system))?\s+is\b/gi, replacement: "i'm" },
  { pattern: /\b(?:(?:my|the|our)\s+)?ops(?:\s+(?:engine|agent|team|side|system))?\s+(came back|found|pulled|says|said|has|got)\b/gi, replacement: 'i $1' },
  { pattern: /\s+(?:off\s+)?to\s+(?:(?:my|the|our)\s+)?ops(?:\s+(?:engine|agent|team|side|system))?\b/gi, replacement: '' },
  { pattern: /\b(?:(?:my|the|our)\s+)?ops\s+(?:engine|agent|team|side|system)\b/gi, replacement: 'me' },
  { pattern: /(?<!-)\bops\b/gi, replacement: 'i' },
];

/**
 * Scrub internal tool names from a single piece of user-facing text. Idempotent and
 * safe to call on every outbound bubble. Logs once per hit so a leak that reaches this
 * far is visible (it means a persona prompt needs reinforcing), without throwing.
 */
export function redactInternalTools(text: string | null | undefined): string {
  if (!text) return text ?? '';
  let out = text;
  for (const { pattern, replacement } of INTERNAL_TOOL_REDACTIONS) {
    out = out.replace(pattern, replacement);
  }
  if (out !== text) {
    console.warn('[guardrail] redacted an internal tool name from user-facing text');
  }
  return out;
}

// The SECOND user-facing invariant, backed by code for the same reason (§10.1): the Ops engine
// writes its result as a labeled, machine-shaped block — "ANSWER:", "SOURCE:", "FLAGS:",
// "NO RESULT:", and, for email findings, "Subject:"/"Sender:"/"Summary:" (see ops/Context.md).
// The Composer persona is supposed to strip every one of those and re-voice into Maria's chat
// voice. When that primary defense doesn't run — the composer-failure fallback that would relay
// Ops' raw summary with no model in the loop (orchestrator.composeFollowUp / autonome fallbackText)
// — this is the deterministic tripwire that keeps the scaffolding off the user's phone.
//
// It does NOT re-voice (no third-person→second-person, no reshaping) — that stays the persona's
// job. It only removes the machine labels so a slipped summary can't land as a labeled block.
// Applied per line because the send path has already split the text into bubbles on newlines/---.

// Whole lines that are pure back-office machinery (the "how"/where the Composer always drops).
const OPS_DROP_LINE = /^\s*(?:SOURCE|FLAGS)\s*:/i;
// Labels that prefix a real value — drop the label, keep the value.
const OPS_STRIP_LABEL = /^\s*(?:ANSWER|NO RESULT|SUMMARY|SUBJECT|SENDER)\s*:\s*/i;

/**
 * Strip an echoed holding line off the front of a composed reply. The Composer is handed Maria's
 * exact holding text ("checking your inbox for repair requests now") as a continuity anchor; a
 * literal-minded model sometimes RETYPES it and glues its answer on with no whitespace
 * ("...a Pine property nownothing under 'Pine'..."), which ships as one fused bubble — the line
 * is already on the user's screen, so the echo doubles it AND fuses the seam. This tripwire cuts
 * the echo when (and only when) the reply's normalized head is the ENTIRE normalized holding line:
 * partial word reuse is never touched, and if the reply IS just the echo we return it unchanged
 * rather than send nothing. Logs on hit (persona-slip telemetry, §10.1/§13).
 */
export function stripEchoedHolding(reply: string, holdingText: string | null | undefined): string {
  if (!reply || !holdingText) return reply ?? '';
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/gi, '');
  const target = norm(holdingText);
  if (!target) return reply;
  // Walk the raw reply, normalizing as we go, until we've matched the whole holding line (or
  // provably can't). `i` ends just past the raw chars that spelled the echo.
  let matched = 0;
  let i = 0;
  for (; i < reply.length && matched < target.length; i++) {
    const c = reply[i].toLowerCase();
    if (!/[a-z0-9]/.test(c)) continue;           // separators/punctuation never break the match
    if (c !== target[matched]) return reply;     // diverged: not an echo, leave it alone
    matched++;
  }
  if (matched < target.length) return reply;     // reply is shorter than the holding line
  // Trim the seam: leftover whitespace, --- separators, and leading punctuation the echo left.
  const rest = reply.slice(i).replace(/^[\s\-–—.,:;!?]+/, '').trim();
  if (!rest) return reply;                       // the reply WAS the echo — never send blank
  console.warn('[guardrail] stripped an echoed holding line from a composed reply');
  return rest;
}

/**
 * Strip raw Ops summary scaffolding (ANSWER:/SOURCE:/FLAGS:/NO RESULT:/Subject:/Sender:/Summary:
 * labels) from a single piece of user-facing text. Idempotent, never throws, and safe to call on
 * every outbound bubble alongside redactInternalTools. Logs once per hit — a hit means the Composer
 * was bypassed and a persona/fallback path needs reinforcing (§10.1, §13). Never re-voices; only
 * removes the labels so a leaked scaffold degrades to plain text instead of a labeled block.
 */
export function stripOpsScaffolding(text: string | null | undefined): string {
  if (!text) return text ?? '';
  let hit = false;
  const kept: string[] = [];
  for (const line of text.split('\n')) {
    if (OPS_DROP_LINE.test(line)) { hit = true; continue; }        // SOURCE:/FLAGS: → drop the line
    const stripped = line.replace(OPS_STRIP_LABEL, '');            // ANSWER:/Subject:/… → keep value
    if (stripped !== line) hit = true;
    kept.push(stripped);
  }
  if (!hit) return text;
  console.warn('[guardrail] stripped raw Ops scaffolding from user-facing text');
  // Collapse blank lines a dropped SOURCE/FLAGS line may have left behind.
  return kept.join('\n').replace(/\n{2,}/g, '\n').trim();
}
