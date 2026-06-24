import { searchDealsByAddress } from '../db/repositories/deals.js';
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
