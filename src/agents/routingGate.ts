// Routing floor. Convo decides on its own whether to delegate to Ops; when it answers a data
// question ITSELF from general knowledge (no delegation), that answer bypasses Ops' grounding
// backstop entirely — the one fabrication path nothing else catches ("anything from the MLS this
// week?" → invented). needsGrounding is a conservative, high-precision regex screen that flags the
// messages which MUST run through Ops. 'maybe' is reserved for a future bounded-classify tier; the
// first cut only forces on a confident 'yes' (over-delegation costs a round-trip, so we stay strict).

export type GroundingNeed = 'yes' | 'no' | 'maybe';

// A street address anywhere is a strong signal the question is about a specific property/deal.
const STREET = /\b\d+\s+[A-Za-z0-9]+(?:\s+[A-Za-z0-9]+)*\s+(?:st|street|ave|avenue|blvd|boulevard|rd|road|ln|lane|dr|drive|ct|court|pl|place|way|cir|circle|ter|terrace|hwy|pkwy)\b/i;

// Data-lookup phrasings that need the user's own email / records / deals.
const STRONG: RegExp[] = [
  // Determiner immediately followed by a deal/pipeline noun (the original adjacency pattern).
  /\b(my|any|all|which|the|every|each)\s+(deal|deals|closing|closings|contingenc\w*|deadlines?|listings?)\b/i,
  // Determiner + one or two adjectives + a PLURAL portfolio noun ("all ACTIVE deals", "my
  // UNDER-CONTRACT deals", "my open contingencies") — the cross-deal case the adjacency pattern
  // missed, which let "total earnest across all active deals" reach the user un-grounded. Restricted
  // to PLURAL nouns and to plural determiners (excludes "the"/"any") so singular idioms ("the real
  // deal", "the best deal", "the whole deal", "the big deal") don't force a needless Ops round-trip.
  /\b(my|all|which)\s+(?:[\w-]+\s+){1,2}(deals|closings|contingencies|deadlines|listings)\b/i,
  /\b(who'?s|who is|whose)\b[^?]*\b(lender|title|escrow|attorney|inspector|appraiser|agent|buyer|seller|owner|number|email|contact)\b/i,
  /\b(who owns|owner of|pull up|pull the|look up|find (?:the )?email|did (?:we|i) get|has .*\b(responded|sent|replied)\b|when did (?:i|we) last|last contact)\b/i,
  // Transaction-history questions about the agent's own past work ("when did I sell the
  // Martinezes", "did we ever close on Pine") — answerable only from their records, and the exact
  // shape Convo has been seen role-playing an inbox check for instead of delegating.
  /\bdid (?:i|we) (?:ever |already |just )?(?:sell|buy|close|list|represent|work with)\b/i,
  /\b(what'?s|what is)\s+the\s+(?:(?:total|combined|overall|sum of)\s+)?(earnest|price|closing|deadline|counter|commission|rent-?back|appraisal|survey|title commitment|hoa)\b/i,
  /\b(inbox|my (?:gmail|email)|the contract|the counter|the addendum|the inspection report|party map|parties on|who'?s on)\b/i,
  /\b(closing (?:this|next) week|deadlines?\b[^?]*\b(?:this|next|coming|72|hours|week)|anything (?:due|closing|stalled|open|missing)|from (?:zillow|the mls|mls))\b/i,
];

// Leading conversational acks must not shield a data question from the gate: "ok What/when did I
// sell the Martinezes" is a lookup with a throat-clear in front, not a greeting. Stripped (possibly
// repeatedly: "ok cool, who owns …") before classification; a message that is NOTHING but acks
// stays social. Only bare acknowledgment words — not steering words like "no"/"wait"/"actually".
const ACK_PREFIX = /^(?:(?:ok(?:ay)?|kk?|cool|nice|got it|gotcha|thanks|thank you|thx|ty|yeah|yep|yes|sure|alright|right|oh|hey|hi|hello)\b[\s,.!-]*)+/i;

// Definitional / arithmetic / social — answered locally; never force these to Ops (unless an address
// rides along, which flips it back to a data lookup).
const NEGATIVE = /^(?:\s*)(?:hi|hey|hello|thanks|thank you|ok|okay|got it|cool|nice)\b|\b(what does|what is (?:a|an|the term)|explain|means?\b|how do i|difference between|define)\b/i;

export function needsGrounding(text: string): GroundingNeed {
  const t = (text || '').trim();
  if (t.length < 4) return 'no';
  if (STREET.test(t)) return 'yes';                 // an address always wins
  const core = t.replace(ACK_PREFIX, '').trim();
  if (core.length < 4) return 'no';                 // the message WAS just the ack/greeting
  if (NEGATIVE.test(core)) return 'no';             // terminology/math/greeting
  for (const re of STRONG) if (re.test(core)) return 'yes';
  return 'no';
}

// ── Draft salvage for a delegation turn ─────────────────────────────────────────────────────────
// When a turn delegates to Ops, the model's direct draft can't ship as-is (any RESULT it wrote is
// un-grounded — Convo is single-shot and never sees the tool output). But the draft's OPENING is
// usually Maria's own genuinely human holding text ("okay that's a real question", "pulling the
// comps on 412 Maple now") — and per user directive that voice must SHIP whenever it's safe, never
// be replaced by a generated line. So: keep the leading run of safe holding/acknowledgment bubbles
// (holding texts are 1–3 bubbles by persona design) and cut at the first bubble that asserts an
// outcome or carries a figure the user themselves didn't say. Only when nothing safe survives does
// the caller fall to the Fallfirm-voiced line — Fallfirm is the fallback, never the override.

// A bubble that CLAIMS something happened / was found (or not found) — the fabrication surface.
const CLAIMS_RESULT = /\b(pulled|checked|searched|scanned|went through|found|surfaced|came (?:up|back)|turned up|shows?|says?|looks like|according to|no (?:results?|matches?|luck|record)|nothing (?:surfaced|came|found|matched|there)|couldn'?t find|didn'?t (?:find|see)|there'?s (?:no|nothing)|don'?t have|sold|closed|bought|listed)\b/i;

// A bubble that reads like an in-progress holding line or a still-on-it reassurance — future/
// progressive, no outcome. Mirrors the persona's own example range ("scanning your inbox now",
// "back in a bit", "almost there", "hang tight", "on it").
const HOLDING_LIKE = /\b(one sec|a sec|one more sec|hang on|hang tight|hold on|lemme|let me|gimme|give me|checking|pulling|digging|grabbing|running|scanning|searching|finding|combing|fetching|chasing|tracking down|working on|going through|looking (?:into|up|at|through)|on it|still (?:on|at|working|going)|almost (?:there|done)|back in a (?:bit|sec|min|minute|few)|be right back|won'?t be long|coming (?:up|right up))\b/i;

// A short acknowledgment/empathy beat that legitimately OPENS a multi-bubble holding text ("okay
// that's a real question", "oof, the martinez file again", "you're welcome!") — kept when it leads
// into a real holding bubble, but never sufficient on its own (an ack alone promises no look).
// Anchored to interjection openers so a lowercase ASSERTION ("the owner is the delgado trust")
// can't sneak in as an "ack".
const ACK_LIKE = /^(?:ok(?:ay)?|kk+|oo+f+|ugh+|ha(?:ha)*|heh+|lol|hm+|oh+|ooh+|whew|sheesh|yeah|yep|yes|sure(?: thing)?|alright|all right|right|fair(?: enough)?|good (?:one|question|call|shout)|got it|gotcha|nice|solid|bet|say less|no worries|no problem|np|of course|absolutely|honestly|anytime|my pleasure|you'?re welcome|welcome|love (?:it|that))\b/i;
const ACK_MAX_WORDS = 8; // an ack is a beat, not a paragraph — anything longer isn't one

// Digit-runs in `text` (e.g. "412", "410000" from "$410,000") — the unit of the grounding check.
const digitRuns = (text: string): string[] => (text.match(/\d+/g) ?? []).map(r => r.replace(/^0+(?=\d)/, ''));

/**
 * Keep the human part of a delegation-turn draft: its leading holding/ack bubbles (max 3 — the
 * persona's 1–3 bubble holding range), in the legacy `\n---\n` wire format in and out.
 *
 * `ground` is the user's OWN words for this ask (their message + address/deal hints): a figure the
 * user themselves said ("comps on 412 Maple" → "pulling comps on 412 Maple now") is an echo, not a
 * fabrication, so it survives; any digit NOT in the ground still ends the salvage. With no ground,
 * every figure breaks (the old conservative behavior).
 *
 * Returns null when no bubble actually holds the line (acks alone don't count — a draft that never
 * says "on it" salvages nothing, and the voiced fallback line takes over).
 */
export function salvageHoldingText(legacyText: string | null, ground?: string): string | null {
  if (!legacyText) return null;
  const groundRuns = ground ? digitRuns(ground) : [];
  const kept: string[] = [];
  let hasHolding = false;
  for (const bubble of legacyText.split(/\n---\n/).map(b => b.trim()).filter(Boolean)) {
    if (kept.length >= 3) break;
    if (CLAIMS_RESULT.test(bubble)) break;          // an asserted outcome — the un-grounded part
    if (bubble.includes('?')) break;                // a question isn't a holding line
    // Figures: safe only when every digit-run is an echo of the user's own ask.
    const runs = digitRuns(bubble);
    if (runs.length && (bubble.includes('$') || !runs.every(r => groundRuns.some(g => g.includes(r))))) break;
    if (HOLDING_LIKE.test(bubble)) hasHolding = true;
    else if (!(ACK_LIKE.test(bubble) && bubble.split(/\s+/).length <= ACK_MAX_WORDS)) break; // neither holding nor a short ack — stop rather than guess
    kept.push(bubble);
  }
  return hasHolding && kept.length ? kept.join('\n---\n') : null;
}
