// Contact enrichment (inventory bucket 3).
//
// FLAG (verified): Linq Blue has NO person/network lookup endpoint — only the
// agent's own card, share-to-chat, and GET /chats. So enrichment is sourced from
// (a) our contacts table, (b) Gmail, and (c) DealMachine's people-enrichment
// endpoints (public records, Gmail-free). findChatByHandle is a weak "already
// have a thread with this number" proxy only. Unknown numbers not in any of
// those degrade honestly to "unknown".
import { findContactByPhone, findContactByEmail, upsertContact } from '../db/repositories/contacts.js';
import { findDealEmails } from '../services/gmail.js';
import { dealmachineRequest } from '../services/dealmachine.js';
import { getPreference } from '../db/repositories/memory.js';
import { parseBusinessStates } from '../memory/stateContext.js';
import { findChatByHandle } from '../linq/client.js';

export interface IdentifyResult {
  status: 'known' | 'gmail_only' | 'public_records' | 'has_thread' | 'unknown';
  name: string | null;
  email: string | null;
  phone: string | null;
  role: string | null;
  company: string | null;
  website: string | null;
  note: string;
}

/** Best-effort field extraction from a DealMachine person record (shape not fully documented). */
function personFromRecord(raw: Record<string, unknown>): { name: string | null; email: string | null; company: string | null } {
  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const name = str(raw.full_name ?? raw.name)
    ?? ([str(raw.first_name), str(raw.last_name)].filter(Boolean).join(' ') || null);
  const emails = raw.emails;
  const email = str(raw.email) ?? (Array.isArray(emails) ? str((emails[0] as Record<string, unknown>)?.email ?? emails[0]) : null);
  const company = str(raw.company ?? raw.company_name ?? raw.employer);
  return { name, email, company };
}

function firstRecord(json: unknown): Record<string, unknown> | null {
  if (Array.isArray(json)) return json.length ? (json[0] as Record<string, unknown>) : null;
  if (json && typeof json === 'object') {
    const data = (json as Record<string, unknown>).data;
    if (Array.isArray(data)) return data.length ? (data[0] as Record<string, unknown>) : null;
  }
  return null;
}

/** Public-records person lookup by phone via DealMachine. Null on miss/not-configured/error. */
async function lookupPersonByPhone(phone: string): Promise<{ name: string | null; email: string | null; company: string | null } | null> {
  try {
    const digits = phone.replace(/[^\d+]/g, '');
    if (digits.replace(/\D/g, '').length < 10) return null;
    const r = await dealmachineRequest({ method: 'POST', path: '/v1/enrichment/phone', body: { data: [{ phone: digits }] } });
    if (r.status !== 'ok') return null;
    const rec = firstRecord(r.json);
    if (!rec) return null;
    const person = personFromRecord(rec);
    return person.name || person.email ? person : null;
  } catch {
    return null;
  }
}

export async function identifyInbound(handle: string, phone: string): Promise<IdentifyResult> {
  const none = { role: null as string | null, company: null as string | null, website: null as string | null };

  // 1. Our contacts table (network memory).
  const contact = await findContactByPhone(handle, phone);
  if (contact) {
    return {
      status: 'known', name: contact.name, email: contact.email, phone: contact.phone,
      role: contact.role, company: contact.company, website: null,
      note: 'found in your contacts from a prior deal',
    };
  }

  // 2. Gmail (search the number).
  try {
    const emails = await findDealEmails(handle, { query: `"${phone}"`, newerThanDays: 365, maxResults: 5 });
    if (emails.length) {
      return {
        status: 'gmail_only', name: null, email: emails[0].from, phone, ...none,
        note: `seen in an email: "${emails[0].subject}"`,
      };
    }
  } catch { /* gmail not connected / error — fall through */ }

  // 3. Public records (DealMachine phone enrichment, Gmail-free). Remember a hit so the
  //    next lookup of this number is instant and the network memory compounds.
  const publicPerson = await lookupPersonByPhone(phone);
  if (publicPerson) {
    void upsertContact(handle, { name: publicPerson.name ?? undefined, phone, email: publicPerson.email ?? undefined, company: publicPerson.company ?? undefined })
      .catch(() => { /* best-effort memory */ });
    return {
      status: 'public_records', name: publicPerson.name, email: publicPerson.email, phone,
      role: null, company: publicPerson.company, website: null,
      note: 'matched in public records',
    };
  }

  // 4. Linq existing-thread proxy.
  const chat = await findChatByHandle(phone);
  if (chat) {
    return { status: 'has_thread', name: null, email: null, phone, ...none, note: 'you already have a thread with this number' };
  }

  return { status: 'unknown', name: null, email: null, phone, ...none, note: 'no match in your contacts, email, or public records' };
}

/** Manually capture a shared contact (text-paste fallback until the Linq vCard webhook shape is known). */
export async function captureContact(handle: string, c: { name?: string; phone?: string; email?: string; role?: string; company?: string }): Promise<void> {
  await upsertContact(handle, { name: c.name, phone: c.phone, email: c.email, role: c.role as never, company: c.company });
}

export async function findEmailForPerson(handle: string, person: string): Promise<{ found: boolean; email: string | null; subject?: string; snippet?: string; source?: string }> {
  const byEmail = person.includes('@') ? await findContactByEmail(handle, person) : null;
  if (byEmail) return { found: true, email: byEmail.email, source: 'contacts' };
  try {
    const emails = await findDealEmails(handle, {
      query: person.includes('@') ? `(from:${person} OR to:${person})` : `"${person}"`,
      newerThanDays: 365, maxResults: 5,
    });
    if (emails.length) return { found: true, email: emails[0].from, subject: emails[0].subject, snippet: emails[0].snippet, source: 'gmail' };
  } catch { /* gmail not connected */ }

  // Public-records fallback by name (DealMachine). Name enrichment is broad, so only try it
  // when we can narrow by the user's business state (captured at onboarding).
  if (!person.includes('@')) {
    try {
      const states = parseBusinessStates(await getPreference(handle, 'business_state'));
      const parts = person.trim().split(/\s+/);
      if (states.length && parts.length >= 2) {
        const r = await dealmachineRequest({
          method: 'POST',
          path: '/v1/enrichment/name',
          body: {
            data: [{ first_name: parts[0], last_name: parts[parts.length - 1] }],
            location: { type: 'state', code: states[0] },
          },
        });
        if (r.status === 'ok') {
          const rec = firstRecord(r.json);
          const found = rec ? personFromRecord(rec) : null;
          if (found?.email) return { found: true, email: found.email, source: 'public records' };
        }
      }
    } catch { /* not configured / error — degrade to not-found */ }
  }
  return { found: false, email: null };
}
