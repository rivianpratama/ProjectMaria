// Contact enrichment (inventory bucket 3).
//
// FLAG (verified): Linq Blue has NO person/network lookup endpoint — only the
// agent's own card, share-to-chat, and GET /chats. So enrichment is sourced from
// (a) our contacts table and (b) Gmail. findChatByHandle is a weak "already have a
// thread with this number" proxy only. Unknown numbers not in either degrade to
// "unknown" — a documented capability gap vs. the inventory's expectation.
import { findContactByPhone, findContactByEmail, upsertContact } from '../db/repositories/contacts.js';
import { findDealEmails } from '../services/gmail.js';
import { findChatByHandle } from '../linq/client.js';

export interface IdentifyResult {
  status: 'known' | 'gmail_only' | 'has_thread' | 'unknown';
  name: string | null;
  email: string | null;
  phone: string | null;
  role: string | null;
  note: string;
}

export async function identifyInbound(handle: string, phone: string): Promise<IdentifyResult> {
  // 1. Our contacts table (network memory).
  const contact = await findContactByPhone(handle, phone);
  if (contact) {
    return {
      status: 'known', name: contact.name, email: contact.email, phone: contact.phone,
      role: contact.role, note: 'found in your contacts from a prior deal',
    };
  }

  // 2. Gmail (search the number).
  try {
    const emails = await findDealEmails(handle, { query: `"${phone}"`, newerThanDays: 365, maxResults: 5 });
    if (emails.length) {
      return {
        status: 'gmail_only', name: null, email: emails[0].from, phone, role: null,
        note: `seen in an email: "${emails[0].subject}"`,
      };
    }
  } catch { /* gmail not connected / error — fall through */ }

  // 3. Linq existing-thread proxy.
  const chat = await findChatByHandle(phone);
  if (chat) {
    return { status: 'has_thread', name: null, email: null, phone, role: null, note: 'you already have a thread with this number' };
  }

  return { status: 'unknown', name: null, email: null, phone, role: null, note: 'no match in your contacts or email' };
}

/** Manually capture a shared contact (text-paste fallback until the Linq vCard webhook shape is known). */
export async function captureContact(handle: string, c: { name?: string; phone?: string; email?: string; role?: string }): Promise<void> {
  await upsertContact(handle, { name: c.name, phone: c.phone, email: c.email, role: c.role as never });
}

export async function findEmailForPerson(handle: string, person: string): Promise<{ found: boolean; email: string | null; subject?: string; snippet?: string }> {
  const byEmail = person.includes('@') ? await findContactByEmail(handle, person) : null;
  if (byEmail) return { found: true, email: byEmail.email };
  try {
    const emails = await findDealEmails(handle, {
      query: person.includes('@') ? `(from:${person} OR to:${person})` : `"${person}"`,
      newerThanDays: 365, maxResults: 5,
    });
    if (emails.length) return { found: true, email: emails[0].from, subject: emails[0].subject, snippet: emails[0].snippet };
  } catch { /* gmail not connected */ }
  return { found: false, email: null };
}
