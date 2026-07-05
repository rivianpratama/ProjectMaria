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
  /\b(my|any|all|which|the)\s+(deal|deals|closing|closings|contingenc\w*|deadlines?|listings?)\b/i,
  /\b(who'?s|who is|whose)\b[^?]*\b(lender|title|escrow|attorney|inspector|appraiser|agent|buyer|seller|owner|number|email|contact)\b/i,
  /\b(who owns|owner of|pull up|pull the|look up|find (?:the )?email|did (?:we|i) get|has .*\b(responded|sent|replied)\b|when did (?:i|we) last|last contact)\b/i,
  // Transaction-history questions about the agent's own past work ("when did I sell the
  // Martinezes", "did we ever close on Pine") — answerable only from their records, and the exact
  // shape Convo has been seen role-playing an inbox check for instead of delegating.
  /\bdid (?:i|we) (?:ever |already |just )?(?:sell|buy|close|list|represent|work with)\b/i,
  /\b(what'?s|what is)\s+the\s+(earnest|price|closing|deadline|counter|commission|rent-?back|appraisal|survey|title commitment|hoa)\b/i,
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

// ── Draft salvage for a forced delegation ────────────────────────────────────────────────────────
// When the gate pushes a turn to Ops, the model's direct draft can't ship as-is (it may claim results
// it never had). But the model usually OPENS with a genuinely human holding line ("lemme check your
// records for martinez", "give me one sec") before the fabrication starts — and that voice is exactly
// what a generated one-liner can't match. So instead of discarding the whole draft, keep its leading
// holding-style bubbles and cut it off at the first bubble that asserts an outcome. Conservative by
// construction: any bubble that isn't clearly a safe holding line ends the salvage, and a draft with
// no safe opener salvages nothing (the voiced instant line takes over).

// A bubble that CLAIMS something happened / was found (or not found) — the fabrication surface.
const CLAIMS_RESULT = /\b(pulled|checked|searched|scanned|went through|found|surfaced|came (?:up|back)|turned up|shows?|says?|looks like|according to|no (?:results?|matches?|luck|record)|nothing (?:surfaced|came|found|matched|there)|couldn'?t find|didn'?t (?:find|see)|there'?s (?:no|nothing)|don'?t have|sold|closed|bought|listed)\b/i;

// A bubble that reads like an in-progress holding line — future/progressive, no outcome.
const HOLDING_LIKE = /\b(one sec|a sec|hang on|hold on|lemme|let me|gimme|give me|checking|pulling|digging|grabbing|running|looking (?:into|up|at|through))\b/i;

/**
 * Keep the human part of a discarded draft: its leading holding-style bubbles (max 2), in the legacy
 * `\n---\n` wire format in and out. Returns null when nothing is safely salvageable.
 */
export function salvageHoldingText(legacyText: string | null): string | null {
  if (!legacyText) return null;
  const kept: string[] = [];
  for (const bubble of legacyText.split(/\n---\n/).map(b => b.trim()).filter(Boolean)) {
    if (kept.length >= 2) break;
    if (CLAIMS_RESULT.test(bubble)) break;          // an asserted outcome — the un-grounded part
    if (bubble.includes('?') || /[$\d]/.test(bubble)) break; // questions/figures aren't holding lines
    if (!HOLDING_LIKE.test(bubble)) break;          // not clearly "on it" — stop rather than guess
    kept.push(bubble);
  }
  return kept.length ? kept.join('\n---\n') : null;
}
