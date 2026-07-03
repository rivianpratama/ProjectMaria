// Cross-deal pipeline reads (inventory bucket 5). Pure DB reads scoped by agent.
import { findDealsByAgent } from '../db/repositories/deals.js';
import { getDeadlinesForDeal, sweepUpcomingDeadlines } from '../db/repositories/deadlines.js';
import { resolveDeal } from './resolveDeal.js';
import type { Deal, Deadline, DeadlineWithDeal } from '../db/types.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const ACTIVE: Deal['status'][] = ['active', 'under_contract', 'pending'];

export interface DealBrief {
  address: string;
  side: string | null;
  status: string;
  closingDate: string | null;
  lastActivity: string | null;
}

/** Enumerate ALL of an agent's deals — the "list all my deals" primitive that lets Ops answer
 *  cross-deal/portfolio questions by iterating a known set instead of guessing from one search. */
export async function listDeals(agentHandle: string, opts: { activeOnly?: boolean } = {}): Promise<DealBrief[]> {
  let deals = await findDealsByAgent(agentHandle);
  if (opts.activeOnly) deals = deals.filter(d => ACTIVE.includes(d.status));
  return deals.map(d => ({
    address: d.addressLine1,
    side: d.side ?? null,
    status: d.status,
    closingDate: d.closingDate ?? null,
    lastActivity: d.lastGmailActivityAt ?? null,
  }));
}

export async function deadlineSweep(agentHandle: string, withinHours = 72): Promise<DeadlineWithDeal[]> {
  return sweepUpcomingDeadlines(agentHandle, withinHours);
}

export async function closingThisWeek(agentHandle: string): Promise<Deal[]> {
  const end = Date.now() + 7 * DAY_MS;
  const deals = await findDealsByAgent(agentHandle);
  return deals.filter(d =>
    d.closingDate && ACTIVE.includes(d.status) &&
    Date.parse(d.closingDate) >= Date.now() && Date.parse(d.closingDate) <= end);
}

export async function openContingencies(
  agentHandle: string,
): Promise<Array<{ deal: Deal; deadline: Deadline }>> {
  const deals = (await findDealsByAgent(agentHandle)).filter(d => ACTIVE.includes(d.status));
  const out: Array<{ deal: Deal; deadline: Deadline }> = [];
  for (const deal of deals) {
    const dls = await getDeadlinesForDeal(deal.id);
    for (const dl of dls) {
      if (!dl.completed && dl.kind !== 'closing') out.push({ deal, deadline: dl });
    }
  }
  return out.sort((a, b) => a.deadline.dueAt.localeCompare(b.deadline.dueAt));
}

export interface DealStatusView {
  status: 'found' | 'ambiguous' | 'none';
  deal?: Deal;
  candidates?: Deal[];
  nextDeadline?: Deadline;
  openDeadlines?: Deadline[];
}

export async function dealStatus(agentHandle: string, dealRef: string): Promise<DealStatusView> {
  const res = await resolveDeal(agentHandle, dealRef);
  if (res.status !== 'found' || !res.deal) {
    return { status: res.status, candidates: res.candidates };
  }
  const dls = (await getDeadlinesForDeal(res.deal.id)).filter(d => !d.completed);
  return {
    status: 'found',
    deal: res.deal,
    openDeadlines: dls,
    nextDeadline: dls[0],
  };
}

export async function stalledDeals(agentHandle: string, idleDays = 7): Promise<Deal[]> {
  const cutoff = Date.now() - idleDays * DAY_MS;
  const deals = (await findDealsByAgent(agentHandle)).filter(d => ACTIVE.includes(d.status));
  return deals.filter(d => !d.lastGmailActivityAt || Date.parse(d.lastGmailActivityAt) < cutoff);
}

export interface SanityCheck {
  upcoming: DeadlineWithDeal[];
  closings: Deal[];
  stalled: Deal[];
}

export async function weeklySanityCheck(agentHandle: string): Promise<SanityCheck> {
  const [upcoming, closings, stalled] = await Promise.all([
    deadlineSweep(agentHandle, 168),
    closingThisWeek(agentHandle),
    stalledDeals(agentHandle),
  ]);
  return { upcoming, closings, stalled };
}
