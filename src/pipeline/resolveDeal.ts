import { searchDealsByAddress, createDeal, findDealsByAgent, normalizeAddress } from '../db/repositories/deals.js';
import type { Deal } from '../db/types.js';

export interface DealResolution {
  status: 'found' | 'ambiguous' | 'none';
  deal?: Deal;
  candidates?: Deal[];
}

/** Map free text ("Oak Ave", "the Johnson deal") to a single deal, or flag ambiguity. */
export async function resolveDeal(agentHandle: string, query: string): Promise<DealResolution> {
  const matches = await searchDealsByAddress(agentHandle, query);
  if (matches.length === 0) return { status: 'none' };
  if (matches.length === 1) return { status: 'found', deal: matches[0] };
  return { status: 'ambiguous', candidates: matches };
}

/** Leading street number of a normalized address, or null ("123 main street" → "123"). */
function streetNumber(norm: string): string | null {
  const m = norm.match(/^(\d+)\b/);
  return m ? m[1] : null;
}

/**
 * STRICT address→deal match for the write path. searchDealsByAddress is deliberately fuzzy (any
 * token >2 chars) for free-text USER queries — but as a write-path matcher it merged "456 Main
 * Street" into "123 Main Street"'s deal (matched on "main"). Here two addresses are the same deal
 * only if one normalized form contains the other AND their street numbers agree.
 */
function sameDealAddress(aNorm: string, bNorm: string): boolean {
  if (!(aNorm.includes(bNorm) || bNorm.includes(aNorm))) return false;
  const an = streetNumber(aNorm);
  const bn = streetNumber(bNorm);
  return an !== null && an === bn;
}

// Serialize create-if-missing per HANDLE: resolveOrCreateDeal is called fire-and-forget from the
// ingestion path, and a concurrent check-then-insert created DUPLICATE deal rows (no unique
// constraint on deals(agent_handle, address_norm)). Keying by handle — not by exact address — also
// covers abbreviation variants ("45 Elm Street" vs "45 Elm St") that would use different address
// keys yet must still resolve to one row. Deal creation is low-volume, so per-agent serialization
// costs nothing. Single-VM deployment → an in-process chain is authoritative.
const createLocks = new Map<string, Promise<string>>();

/**
 * Find the deal for an address, or create a lightweight row so facts/parties can attach to it.
 * Shared by the Ops tools (on-demand extraction) and the ingestion indexer, so both anchor to the
 * SAME deal row for a given address (no divergent lazy-created duplicates).
 */
export async function resolveOrCreateDeal(agentHandle: string, chatId: string, address: string): Promise<string> {
  const norm = normalizeAddress(address);
  const key = agentHandle;
  const prev = createLocks.get(key) ?? Promise.resolve('');
  const next = prev.catch(() => '').then(async () => {
    const all = await findDealsByAgent(agentHandle);
    const match = all.find(d => sameDealAddress(d.addressNorm, norm));
    if (match) return match.id;
    const deal = await createDeal({ agentHandle, chatId, addressLine1: address, addressNorm: norm });
    return deal.id;
  });
  createLocks.set(key, next);
  void next.finally(() => { if (createLocks.get(key) === next) createLocks.delete(key); });
  return next;
}
