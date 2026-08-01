import { randomUUID } from 'node:crypto';
import { getSupabase, logDbError } from '../client.js';
import { mem } from '../memory.js';
import type { Deal, NewDeal, DealStatus } from '../types.js';

/** Normalize an address for matching/caching: lowercase, collapse whitespace, strip punctuation. */
export function normalizeAddress(raw: string): string {
  return raw.toLowerCase().replace(/[.,#]/g, ' ').replace(/\s+/g, ' ').trim();
}

function rowToDeal(r: any): Deal {
  return {
    id: r.id,
    agentHandle: r.agent_handle,
    chatId: r.chat_id ?? null,
    addressLine1: r.address_line1,
    city: r.city ?? null,
    state: r.state ?? null,
    postalCode: r.postal_code ?? null,
    addressNorm: r.address_norm,
    nickname: r.nickname ?? null,
    side: r.side ?? null,
    status: r.status,
    listPrice: r.list_price ?? null,
    contractPrice: r.contract_price ?? null,
    earnestAmount: r.earnest_amount ?? null,
    closingDate: r.closing_date ?? null,
    lastGmailActivityAt: r.last_gmail_activity_at ?? null,
    propertyId: r.property_id ?? null,
    contractFacts: r.contract_facts ?? {},
    notes: r.notes ?? null,
  };
}

export async function createDeal(input: NewDeal): Promise<Deal> {
  const supabase = getSupabase();
  const row = {
    agent_handle: input.agentHandle,
    chat_id: input.chatId ?? null,
    address_line1: input.addressLine1,
    city: input.city ?? null,
    state: input.state ?? null,
    postal_code: input.postalCode ?? null,
    address_norm: input.addressNorm,
    nickname: input.nickname ?? null,
    side: input.side ?? null,
    status: input.status ?? 'active',
  };
  if (supabase) {
    try {
      const { data, error } = await supabase.from('deals').insert(row).select().single();
      if (error) throw error;
      return rowToDeal(data);
    } catch (error) {
      logDbError('createDeal', error);
    }
  }
  const deal: Deal = {
    id: randomUUID(),
    agentHandle: row.agent_handle,
    chatId: row.chat_id,
    addressLine1: row.address_line1,
    city: row.city,
    state: row.state,
    postalCode: row.postal_code,
    addressNorm: row.address_norm,
    nickname: row.nickname,
    side: row.side,
    status: row.status as DealStatus,
    listPrice: null, contractPrice: null, earnestAmount: null,
    closingDate: null, lastGmailActivityAt: null, propertyId: null,
    contractFacts: {}, notes: null,
  };
  mem.deals.set(deal.id, deal);
  return deal;
}

export async function getDeal(id: string): Promise<Deal | null> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase.from('deals').select('*').eq('id', id).maybeSingle();
      if (error) throw error;
      return data ? rowToDeal(data) : null;
    } catch (error) {
      logDbError('getDeal', error);
    }
  }
  return mem.deals.get(id) ?? null;
}

export async function findDealsByAgent(handle: string, status?: DealStatus): Promise<Deal[]> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      let q = supabase.from('deals').select('*').eq('agent_handle', handle);
      if (status) q = q.eq('status', status);
      const { data, error } = await q.order('closing_date', { ascending: true, nullsFirst: false });
      if (error) throw error;
      return (data ?? []).map(rowToDeal);
    } catch (error) {
      logDbError('findDealsByAgent', error);
    }
  }
  return [...mem.deals.values()].filter(d => d.agentHandle === handle && (!status || d.status === status));
}

/** Admin/dashboard only: EVERY deal across ALL handles (read-only; the caller is password-gated).
 *  Paginated past the supabase-js 1000-row cap so a large book isn't silently truncated. */
export async function listDealsAllHandles(): Promise<Deal[]> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const out: Deal[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase.from('deals').select('*')
          .order('closing_date', { ascending: true, nullsFirst: false }).range(from, from + 999);
        if (error) throw error;
        out.push(...(data ?? []).map(rowToDeal));
        if (!data || data.length < 1000) return out;
      }
    } catch (error) {
      logDbError('listDealsAllHandles', error);
    }
  }
  return [...mem.deals.values()];
}

/** Resolve free-text like "Oak Ave" / "the Johnson deal" to candidate deals. */
export async function searchDealsByAddress(handle: string, query: string): Promise<Deal[]> {
  const norm = normalizeAddress(query);
  const all = await findDealsByAgent(handle);
  const tokens = norm.split(' ').filter(Boolean);
  return all.filter(d => {
    const hay = `${d.addressNorm} ${d.nickname ?? ''}`.toLowerCase();
    return hay.includes(norm) || tokens.some(t => t.length > 2 && hay.includes(t));
  });
}

// Per-deal write serialization for status changes. Both status writers (the user-driven Ops tool
// and the autonomous Reflexion sweep) do a read-modify-write on `notes` (append an audit line), and
// updateDeal is a full-column overwrite with no CAS — so without this a cron flip and a user request
// landing on the same deal within a round-trip would clobber each other (last-write-wins drops an
// audit line and a status change). Single-VM deployment → an in-process chain is authoritative.
const dealStatusLocks = new Map<string, Promise<unknown>>();

/**
 * Set a deal's status and append an audit line to its notes, serialized per deal id. The notes are
 * re-read INSIDE the lock so no writer works from a stale snapshot. Returns the prior status (read
 * inside the lock) so the caller can report the true from→to, or null if the deal vanished.
 */
export async function updateDealStatus(id: string, newStatus: DealStatus, auditLineFor: (prev: DealStatus) => string): Promise<DealStatus | null> {
  const prev = dealStatusLocks.get(id) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(async (): Promise<DealStatus | null> => {
    const deal = await getDeal(id);
    if (!deal) return null;
    const auditLine = auditLineFor(deal.status);
    await updateDeal(id, { status: newStatus, notes: deal.notes ? `${deal.notes}\n${auditLine}` : auditLine });
    return deal.status;
  });
  dealStatusLocks.set(id, next);
  void next.catch(() => {}).finally(() => { if (dealStatusLocks.get(id) === next) dealStatusLocks.delete(id); });
  return next;
}

export async function updateDeal(id: string, patch: Partial<Deal>): Promise<void> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const row: Record<string, unknown> = {};
      if (patch.status !== undefined) row.status = patch.status;
      if (patch.chatId !== undefined) row.chat_id = patch.chatId;
      if (patch.closingDate !== undefined) row.closing_date = patch.closingDate;
      if (patch.contractPrice !== undefined) row.contract_price = patch.contractPrice;
      if (patch.earnestAmount !== undefined) row.earnest_amount = patch.earnestAmount;
      if (patch.listPrice !== undefined) row.list_price = patch.listPrice;
      if (patch.lastGmailActivityAt !== undefined) row.last_gmail_activity_at = patch.lastGmailActivityAt;
      if (patch.propertyId !== undefined) row.property_id = patch.propertyId;
      if (patch.contractFacts !== undefined) row.contract_facts = patch.contractFacts;
      if (patch.nickname !== undefined) row.nickname = patch.nickname;
      if (patch.notes !== undefined) row.notes = patch.notes;
      if (Object.keys(row).length === 0) return;
      const { error } = await supabase.from('deals').update(row).eq('id', id);
      if (error) throw error;
      return;
    } catch (error) {
      logDbError('updateDeal', error);
    }
  }
  const existing = mem.deals.get(id);
  if (existing) mem.deals.set(id, { ...existing, ...patch });
}
