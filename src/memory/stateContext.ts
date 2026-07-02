// Per-state transaction conventions, keyed by the user's business_state preference.
// US real estate rules differ by state — some close with attorneys, some with title/escrow
// companies, and several have distinctive mechanics (TX option fee, NC due diligence fee,
// NJ/IL attorney review). Once onboarding learns where the user does business, this block is
// injected into every user-facing agent so Maria frames parties, deadlines, and terminology
// the way that state actually works.
//
// These are widely-known CONVENTIONS, not legal advice: practice varies by county and deal,
// and the rendered block says so. Keep entries short — this ships in every prompt.

type ClosingStyle = 'attorney' | 'title/escrow' | 'mixed';

interface StateInfo {
  name: string;
  closing: ClosingStyle;
  note?: string;
}

const STATE_INFO: Record<string, StateInfo> = {
  AL: { name: 'Alabama', closing: 'attorney' },
  AK: { name: 'Alaska', closing: 'title/escrow' },
  AZ: { name: 'Arizona', closing: 'title/escrow' },
  AR: { name: 'Arkansas', closing: 'title/escrow' },
  CA: { name: 'California', closing: 'title/escrow', note: 'escrow companies in the south, title companies in the north, by convention' },
  CO: { name: 'Colorado', closing: 'title/escrow', note: 'brokers may fill standard contract forms; title companies close' },
  CT: { name: 'Connecticut', closing: 'attorney' },
  DE: { name: 'Delaware', closing: 'attorney' },
  DC: { name: 'District of Columbia', closing: 'attorney' },
  FL: { name: 'Florida', closing: 'mixed', note: 'title companies common; attorneys customary in some counties' },
  GA: { name: 'Georgia', closing: 'attorney', note: 'closing attorney represents the lender; in-person closings customary' },
  HI: { name: 'Hawaii', closing: 'title/escrow' },
  ID: { name: 'Idaho', closing: 'title/escrow' },
  IL: { name: 'Illinois', closing: 'mixed', note: 'attorney review/modification period (~5 business days) customary in Chicagoland' },
  IN: { name: 'Indiana', closing: 'title/escrow' },
  IA: { name: 'Iowa', closing: 'mixed', note: 'attorney title opinions common; no title insurance mandate (Iowa Title Guaranty instead)' },
  KS: { name: 'Kansas', closing: 'title/escrow' },
  KY: { name: 'Kentucky', closing: 'attorney' },
  LA: { name: 'Louisiana', closing: 'attorney', note: 'civil-law state; notaries/attorneys handle the act of sale' },
  ME: { name: 'Maine', closing: 'attorney' },
  MD: { name: 'Maryland', closing: 'mixed', note: 'title companies common; attorneys customary in some counties' },
  MA: { name: 'Massachusetts', closing: 'attorney', note: 'offer first, then a separate Purchase & Sale agreement drafted with attorneys' },
  MI: { name: 'Michigan', closing: 'title/escrow' },
  MN: { name: 'Minnesota', closing: 'title/escrow' },
  MS: { name: 'Mississippi', closing: 'attorney' },
  MO: { name: 'Missouri', closing: 'title/escrow' },
  MT: { name: 'Montana', closing: 'title/escrow' },
  NE: { name: 'Nebraska', closing: 'title/escrow' },
  NV: { name: 'Nevada', closing: 'title/escrow' },
  NH: { name: 'New Hampshire', closing: 'attorney' },
  NJ: { name: 'New Jersey', closing: 'mixed', note: '3-business-day attorney review period after signing is standard' },
  NM: { name: 'New Mexico', closing: 'title/escrow' },
  NY: { name: 'New York', closing: 'attorney', note: 'attorneys draft/negotiate the contract after an accepted offer; longer close timelines' },
  NC: { name: 'North Carolina', closing: 'attorney', note: 'due diligence fee + due diligence period instead of typical contingencies' },
  ND: { name: 'North Dakota', closing: 'attorney' },
  OH: { name: 'Ohio', closing: 'title/escrow' },
  OK: { name: 'Oklahoma', closing: 'mixed', note: 'attorney title opinions common alongside title companies' },
  OR: { name: 'Oregon', closing: 'title/escrow' },
  PA: { name: 'Pennsylvania', closing: 'title/escrow' },
  RI: { name: 'Rhode Island', closing: 'attorney' },
  SC: { name: 'South Carolina', closing: 'attorney', note: 'attorney must supervise the closing' },
  SD: { name: 'South Dakota', closing: 'title/escrow' },
  TN: { name: 'Tennessee', closing: 'title/escrow' },
  TX: { name: 'Texas', closing: 'title/escrow', note: 'option fee buys an unrestricted termination option period — distinct from earnest money' },
  UT: { name: 'Utah', closing: 'title/escrow' },
  VT: { name: 'Vermont', closing: 'attorney' },
  VA: { name: 'Virginia', closing: 'mixed', note: 'buyer chooses a settlement agent — attorney or title company' },
  WA: { name: 'Washington', closing: 'title/escrow', note: 'limited practice officers at escrow companies may prepare closing docs' },
  WV: { name: 'West Virginia', closing: 'attorney' },
  WI: { name: 'Wisconsin', closing: 'title/escrow', note: 'attorneys optional; state-approved offer forms are standard' },
  WY: { name: 'Wyoming', closing: 'title/escrow' },
};

// Full state names → codes, so "Wisconsin" stored by the model still resolves.
const NAME_TO_CODE: Record<string, string> = Object.fromEntries(
  Object.entries(STATE_INFO).map(([code, info]) => [info.name.toLowerCase(), code]),
);

/** Parse a stored business_state value ("WI", "wisconsin", "WI, IL", ["TX","OK"]) into codes. */
export function parseBusinessStates(value: unknown): string[] {
  const parts = Array.isArray(value)
    ? value.map(v => String(v))
    : typeof value === 'string' ? value.split(/[,;/&+]|\band\b/i) : [];
  const codes: string[] = [];
  for (const part of parts) {
    const t = part.trim();
    if (!t) continue;
    const upper = t.toUpperCase();
    if (STATE_INFO[upper]) { if (!codes.includes(upper)) codes.push(upper); continue; }
    const byName = NAME_TO_CODE[t.toLowerCase()];
    if (byName && !codes.includes(byName)) codes.push(byName);
  }
  return codes;
}

function describeClosing(info: StateInfo): string {
  switch (info.closing) {
    case 'attorney': return 'attorney-close state — a closing attorney coordinates the transaction';
    case 'title/escrow': return 'title/escrow-close state — a title or escrow company handles closing';
    case 'mixed': return 'mixed practice — attorney or title company depending on county/custom';
  }
}

/**
 * The per-state working-context block, or '' when no business_state is stored.
 * Injected via renderUserContextBlock so every user-facing agent frames parties,
 * deadlines, and terminology the way the user's state actually works.
 */
export function renderStateContext(prefs: Record<string, unknown> | undefined): string {
  const codes = parseBusinessStates(prefs?.business_state);
  if (!codes.length) return '';
  const lines = codes.map(code => {
    const info = STATE_INFO[code];
    return `- ${info.name} (${code}): ${describeClosing(info)}.${info.note ? ` ${info.note}.` : ''}`;
  });
  return [
    `## Where they do business (frame your real-estate answers for ${codes.length > 1 ? 'these states' : 'this state'})`,
    ...lines,
    'These are common conventions, not legal advice — practice varies by county and deal, so hedge specifics and defer to their local attorney/title contact when it matters. Use the right vocabulary for their market (e.g. closing attorney vs title company, option fee vs earnest money).',
  ].join('\n');
}
