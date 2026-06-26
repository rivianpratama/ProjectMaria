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
