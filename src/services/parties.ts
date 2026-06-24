// Party map (inventory bucket 6). Assembles deal parties from Gmail headers +
// extracted facts and persists them as contacts + deal_parties.
import { findDealEmails } from './gmail.js';
import { upsertContact, linkParty, getPartiesForDeal } from '../db/repositories/contacts.js';
import { getDeal } from '../db/repositories/deals.js';
import type { ContactRole } from '../db/types.js';

const ROLE_SIGNALS: Array<{ role: ContactRole; re: RegExp }> = [
  { role: 'lender', re: /\b(loan|mortgage|lender|underwrit|commitment letter|pre-?approv)\b/i },
  { role: 'title', re: /\b(title|escrow|closing disclosure|settlement)\b/i },
  { role: 'inspector', re: /\b(inspection|inspector|report)\b/i },
  { role: 'appraiser', re: /\b(appraisal|appraiser)\b/i },
  { role: 'attorney', re: /\b(attorney|law|esq|counsel)\b/i },
];

function parseEmailHeader(h: string): { name: string | null; email: string | null } {
  const m = h.match(/^\s*"?([^"<]*)"?\s*<?([^>]+@[^>]+)>?\s*$/);
  if (m) return { name: m[1].trim() || null, email: m[2].trim().toLowerCase() };
  if (h.includes('@')) return { name: null, email: h.trim().toLowerCase() };
  return { name: h.trim() || null, email: null };
}

export interface PartyMapResult {
  status: 'ok' | 'no_deal' | 'no_email_match';
  parties: Array<{ name: string | null; email: string | null; role: ContactRole }>;
}

export async function assemblePartyMap(handle: string, dealId: string): Promise<PartyMapResult> {
  const deal = await getDeal(dealId);
  if (!deal) return { status: 'no_deal', parties: [] };

  const emails = await findDealEmails(handle, { address: deal.addressLine1, maxResults: 40, newerThanDays: 365 });
  if (!emails.length) {
    const existing = await getPartiesForDeal(dealId);
    return {
      status: existing.length ? 'ok' : 'no_email_match',
      parties: existing.map(p => ({ name: p.name, email: p.email, role: p.partyRole })),
    };
  }

  const seen = new Map<string, { name: string | null; email: string | null; role: ContactRole }>();
  for (const e of emails) {
    const subjectAndBody = `${e.subject} ${e.snippet}`;
    let role: ContactRole = 'other';
    for (const sig of ROLE_SIGNALS) { if (sig.re.test(subjectAndBody)) { role = sig.role; break; } }
    for (const raw of [e.from, ...e.to]) {
      const { name, email } = parseEmailHeader(raw);
      if (!email) continue;
      if (!seen.has(email)) seen.set(email, { name, email, role });
    }
  }

  for (const p of seen.values()) {
    if (!p.email) continue;
    const contact = await upsertContact(deal.agentHandle, { name: p.name, email: p.email, role: p.role });
    await linkParty(dealId, contact.id, p.role);
  }

  return { status: 'ok', parties: [...seen.values()] };
}
