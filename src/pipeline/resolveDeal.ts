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

// Street-type suffixes carry no identifying signal — "Maple Street" and "Elm Street" share "street"
// but are different deals. Excluded when checking a WRITE-path match so a lone shared suffix token
// can't single-match the wrong deal.
const STREET_TYPES = new Set([
  'st', 'street', 'ave', 'avenue', 'blvd', 'boulevard', 'rd', 'road', 'ln', 'lane', 'dr', 'drive',
  'ct', 'court', 'pl', 'place', 'way', 'cir', 'circle', 'ter', 'terrace', 'hwy', 'highway', 'pkwy',
  'parkway', 'trl', 'trail', 'loop', 'pike', 'row', 'the', 'deal', 'place',
]);
function meaningfulTokens(norm: string): string[] {
  return norm.split(' ').filter(t => t.length > 2 && !STREET_TYPES.has(t) && !/^\d+$/.test(t));
}

/**
 * STRICT resolve for the WRITE path (update_deal_status). searchDealsByAddress is deliberately fuzzy
 * (any token >2 chars) for read queries, but as a write matcher it flips the WRONG deal: "mark 999
 * Oak closed" with only "456 Oak Avenue" on file single-matches on "oak", and "the Maple Street place"
 * single-matches "123 Elm Street" on the shared "street" suffix. So here a candidate counts only if it
 * shares a real (non-suffix, non-number) name token with the query AND — when the query names a street
 * number — that number agrees. 0/1/many strict matches → none/found/ambiguous.
 */
export async function resolveDealForWrite(agentHandle: string, query: string): Promise<DealResolution> {
  const qNorm = normalizeAddress(query);
  const qTokens = new Set(meaningfulTokens(qNorm));
  const qNum = streetNumber(qNorm);
  const strict = (await searchDealsByAddress(agentHandle, query)).filter(d => {
    const shareName = meaningfulTokens(d.addressNorm).some(t => qTokens.has(t))
      || (d.nickname ? meaningfulTokens(normalizeAddress(d.nickname)).some(t => qTokens.has(t)) : false);
    if (!shareName) return false;
    const dNum = streetNumber(d.addressNorm);
    return qNum && dNum ? qNum === dNum : true; // if the user gave a number, it must match
  });
  if (strict.length === 0) return { status: 'none' };
  if (strict.length === 1) return { status: 'found', deal: strict[0] };
  return { status: 'ambiguous', candidates: strict };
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
