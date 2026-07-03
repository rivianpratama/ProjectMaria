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
  /\b(what'?s|what is)\s+the\s+(earnest|price|closing|deadline|counter|commission|rent-?back|appraisal|survey|title commitment|hoa)\b/i,
  /\b(inbox|my (?:gmail|email)|the contract|the counter|the addendum|the inspection report|party map|parties on|who'?s on)\b/i,
  /\b(closing (?:this|next) week|deadlines?\b[^?]*\b(?:this|next|coming|72|hours|week)|anything (?:due|closing|stalled|open|missing)|from (?:zillow|the mls|mls))\b/i,
];

// Definitional / arithmetic / social — answered locally; never force these to Ops (unless an address
// rides along, which flips it back to a data lookup).
const NEGATIVE = /^(?:\s*)(?:hi|hey|hello|thanks|thank you|ok|okay|got it|cool|nice)\b|\b(what does|what is (?:a|an|the term)|explain|means?\b|how do i|difference between|define)\b/i;

export function needsGrounding(text: string): GroundingNeed {
  const t = (text || '').trim();
  if (t.length < 4) return 'no';
  if (STREET.test(t)) return 'yes';                 // an address always wins
  if (NEGATIVE.test(t)) return 'no';                // terminology/math/greeting
  for (const re of STRONG) if (re.test(t)) return 'yes';
  return 'no';
}
