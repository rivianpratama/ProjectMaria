// Party map (inventory bucket 6). Assembles deal parties from Gmail headers +
// extracted facts and persists them as contacts + deal_parties.
import { findDealEmails } from './gmail.js';
import { upsertContact, linkParty, getPartiesForDeal } from '../db/repositories/contacts.js';
import { getDeal } from '../db/repositories/deals.js';
import type { ContactRole } from '../db/types.js';

const ROLE_SIGNALS: Array<{ role: ContactRole; re: RegExp }> = [
  { role: 'lender', re: /\b(loan|mortgage|lender|lending|underwrit|commitment letter|pre-?approv|nmls)\b/i },
  { role: 'title', re: /\b(title|escrow|closing disclosure|settlement)\b/i },
  { role: 'inspector', re: /\b(inspections?|inspector)\b/i },
  { role: 'appraiser', re: /\b(appraisal|appraiser)\b/i },
  { role: 'attorney', re: /\b(attorney|\blaw\b|esq|counsel|pllc|\bllp\b)\b/i },
];

export function roleFromText(text: string): ContactRole | null {
  for (const sig of ROLE_SIGNALS) if (sig.re.test(text)) return sig.role;
  return null;
}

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

  // Role is a property of the SENDER, inferred from THEIR own from-line/name/content — not stamped
  // onto everyone an email touches. The old code assigned one keyword-guessed role to the sender AND
  // every recipient, so the agent (a recipient of a "title" email) got mislabeled "title" and a
  // lender in a thread that mentioned "inspection" got mislabeled. Recipients are recorded as
  // parties too, but with role 'other' (never a guess) — a later email FROM them upgrades their role.
  const seen = new Map<string, { name: string | null; email: string | null; role: ContactRole }>();
  const noteRole = (raw: string, role: ContactRole) => {
    const { name, email } = parseEmailHeader(raw);
    if (!email) return;
    const prev = seen.get(email);
    if (!prev) { seen.set(email, { name, email, role }); return; }
    if (!prev.name && name) prev.name = name;
    if (prev.role === 'other' && role !== 'other') prev.role = role; // keep the most specific role seen
  };

  for (const e of emails) {
    // The sender's role: from their own address/display name first (a title co's domain is decisive),
    // then the message content as a weaker fallback.
    const senderRole = roleFromText(e.from) ?? roleFromText(`${e.subject} ${e.bodyText.slice(0, 600)}`) ?? 'other';
    noteRole(e.from, senderRole);
    for (const to of e.to) noteRole(to, 'other');
  }

  for (const p of seen.values()) {
    if (!p.email) continue;
    // Do NOT pass role here: contacts.role is GLOBAL across deals, and a person can be a lender on
    // one deal and something else on another. The per-deal role lives on deal_parties via linkParty.
    const contact = await upsertContact(deal.agentHandle, { name: p.name ?? undefined, email: p.email });
    await linkParty(dealId, contact.id, p.role);
  }

  return { status: 'ok', parties: [...seen.values()] };
}
