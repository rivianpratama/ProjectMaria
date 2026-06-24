import { randomUUID } from 'node:crypto';
import { getSupabase, logDbError } from '../client.js';
import { mem } from '../memory.js';
import type { Contact, NewContact, ContactRole } from '../types.js';

/** Best-effort E.164-ish normalization for phone matching. */
export function normalizePhone(raw: string): string {
  const digits = raw.replace(/[^\d+]/g, '');
  if (digits.startsWith('+')) return digits;
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith('1')) return `+${digits}`;
  return digits;
}

function rowToContact(r: any): Contact {
  return {
    id: r.id,
    agentHandle: r.agent_handle,
    name: r.name ?? null,
    email: r.email ?? null,
    phone: r.phone ?? null,
    phoneNorm: r.phone_norm ?? null,
    company: r.company ?? null,
    role: r.role ?? null,
    firstSeen: r.first_seen,
    lastSeen: r.last_seen,
  };
}

/** Insert or update a contact, deduping on (agent, phone) / (agent, email). */
export async function upsertContact(agentHandle: string, c: NewContact): Promise<Contact> {
  const phoneNorm = c.phone ? normalizePhone(c.phone) : null;
  const supabase = getSupabase();
  if (supabase) {
    try {
      // Find an existing match first.
      let existing: any = null;
      if (phoneNorm) {
        const { data } = await supabase.from('contacts').select('*')
          .eq('agent_handle', agentHandle).eq('phone_norm', phoneNorm).maybeSingle();
        existing = data;
      }
      if (!existing && c.email) {
        const { data } = await supabase.from('contacts').select('*')
          .eq('agent_handle', agentHandle).ilike('email', c.email).maybeSingle();
        existing = data;
      }
      const now = new Date().toISOString();
      if (existing) {
        const { data, error } = await supabase.from('contacts').update({
          name: c.name ?? existing.name,
          email: c.email ?? existing.email,
          phone: c.phone ?? existing.phone,
          phone_norm: phoneNorm ?? existing.phone_norm,
          company: c.company ?? existing.company,
          role: c.role ?? existing.role,
          last_seen: now,
        }).eq('id', existing.id).select().single();
        if (error) throw error;
        return rowToContact(data);
      }
      const { data, error } = await supabase.from('contacts').insert({
        agent_handle: agentHandle,
        name: c.name ?? null, email: c.email ?? null, phone: c.phone ?? null,
        phone_norm: phoneNorm, company: c.company ?? null, role: c.role ?? null,
      }).select().single();
      if (error) throw error;
      return rowToContact(data);
    } catch (error) {
      logDbError('upsertContact', error);
    }
  }
  // memory
  const match = [...mem.contacts.values()].find(x =>
    x.agentHandle === agentHandle && ((phoneNorm && x.phoneNorm === phoneNorm) || (c.email && x.email?.toLowerCase() === c.email.toLowerCase())));
  const now = new Date().toISOString();
  if (match) {
    const updated: Contact = { ...match, name: c.name ?? match.name, email: c.email ?? match.email, phone: c.phone ?? match.phone, phoneNorm: phoneNorm ?? match.phoneNorm, company: c.company ?? match.company, role: c.role ?? match.role, lastSeen: now };
    mem.contacts.set(updated.id, updated);
    return updated;
  }
  const contact: Contact = {
    id: randomUUID(), agentHandle, name: c.name ?? null, email: c.email ?? null,
    phone: c.phone ?? null, phoneNorm, company: c.company ?? null, role: c.role ?? null,
    firstSeen: now, lastSeen: now,
  };
  mem.contacts.set(contact.id, contact);
  return contact;
}

export async function findContactByPhone(agentHandle: string, phone: string): Promise<Contact | null> {
  const phoneNorm = normalizePhone(phone);
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase.from('contacts').select('*')
        .eq('agent_handle', agentHandle).eq('phone_norm', phoneNorm).maybeSingle();
      if (error) throw error;
      return data ? rowToContact(data) : null;
    } catch (error) {
      logDbError('findContactByPhone', error);
    }
  }
  return [...mem.contacts.values()].find(c => c.agentHandle === agentHandle && c.phoneNorm === phoneNorm) ?? null;
}

export async function findContactByEmail(agentHandle: string, email: string): Promise<Contact | null> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase.from('contacts').select('*')
        .eq('agent_handle', agentHandle).ilike('email', email).maybeSingle();
      if (error) throw error;
      return data ? rowToContact(data) : null;
    } catch (error) {
      logDbError('findContactByEmail', error);
    }
  }
  return [...mem.contacts.values()].find(c => c.agentHandle === agentHandle && c.email?.toLowerCase() === email.toLowerCase()) ?? null;
}

export async function linkParty(dealId: string, contactId: string, role: ContactRole): Promise<void> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { error } = await supabase.from('deal_parties')
        .upsert({ deal_id: dealId, contact_id: contactId, role }, { onConflict: 'deal_id,contact_id,role' });
      if (error) throw error;
      return;
    } catch (error) {
      logDbError('linkParty', error);
    }
  }
  mem.dealParties.set(`${dealId}|${contactId}|${role}`, { dealId, contactId, role });
}

export async function getPartiesForDeal(dealId: string): Promise<Array<Contact & { partyRole: ContactRole }>> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase.from('deal_parties')
        .select('role, contacts(*)').eq('deal_id', dealId);
      if (error) throw error;
      return (data ?? []).map((r: any) => ({ ...rowToContact(r.contacts), partyRole: r.role }));
    } catch (error) {
      logDbError('getPartiesForDeal', error);
    }
  }
  return [...mem.dealParties.values()]
    .filter(p => p.dealId === dealId)
    .map(p => {
      const c = mem.contacts.get(p.contactId);
      return c ? { ...c, partyRole: p.role as ContactRole } : null;
    })
    .filter((x): x is Contact & { partyRole: ContactRole } => x !== null);
}
