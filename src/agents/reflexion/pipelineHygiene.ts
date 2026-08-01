// Deal-pipeline hygiene for Reflexion: judge each deal's dates/timeline against the current time and
// decide whether an obsolete-looking status should be flipped. The THRESHOLDS here are the single
// source of truth shared by the seed builder (what Reflexion sees), hasHygieneWork (whether a quiet
// day still warrants a run), and the write-tool guard (the code backstop, charter §10.1). Reflexion
// may only make the two evidence-supported DEMOTIONS — →closed and →prospect; promotions and 'dead'
// belong to the user (update_deal_status Ops tool) or the executed-termination hook.

import { findDealsByAgent } from '../../db/repositories/deals.js';
import { getContractFactsForDeals } from '../../db/repositories/contractFacts.js';
import { listAutomations } from '../../db/repositories/automations.js';
import { isGroupHandle } from '../../memory/identity.js';
import { describeDateVsToday, describeAgeDays, daysBetween } from '../../pipeline/dateAge.js';
import type { Deal } from '../../db/types.js';

export const DEAL_HYGIENE_ENABLED = process.env.REFLEXION_DEAL_HYGIENE !== 'false';
export const CLOSE_MIN_DAYS = Number(process.env.REFLEXION_DEAL_CLOSE_MIN_DAYS) || 3;
export const STALE_DAYS = Number(process.env.REFLEXION_DEAL_STALE_DAYS) || 7;
export const DEMOTE_DAYS = Number(process.env.REFLEXION_DEAL_DEMOTE_DAYS) || 21;
export const DEAL_FLIP_CAP = Number(process.env.REFLEXION_DEAL_FLIP_CAP) || 5;
export const DEAL_ASK_CAP = Number(process.env.REFLEXION_DEAL_ASK_CAP) || 2;

const ACTIVE: Deal['status'][] = ['active', 'under_contract', 'pending'];

export interface DealHygieneView {
  deal: Deal;
  hasFacts: boolean;
  suggestClosed: boolean;   // thresholds justify an autonomous →closed flip
  suggestProspect: boolean; // thresholds justify an autonomous →prospect demotion
  ambiguous: boolean;       // looks stale but has a countervailing signal → ask, don't flip
}

/** Pure per-deal threshold evaluation. `nowMs` is explicit so callers/tests pin it. */
export function evaluateDeal(deal: Deal, hasFacts: boolean, nowMs: number): DealHygieneView {
  const closingDelta = deal.closingDate ? daysBetween(deal.closingDate, nowMs) : null;
  const age = deal.lastGmailActivityAt ? daysBetween(deal.lastGmailActivityAt, nowMs) : null;
  const isActive = ACTIVE.includes(deal.status);
  const closingPast = closingDelta != null && closingDelta >= CLOSE_MIN_DAYS;
  const stale = age == null || age >= STALE_DAYS; // never-active counts as stale
  // →closed: a closing date well past AND no recent email traffic on an active deal.
  const suggestClosed = isActive && closingPast && stale;
  // →prospect: an active row that never became a real deal — no contract facts, no closing date, and
  // long idle. These are the address-only rows lazily created 'active' from a stray mention. Require
  // REAL, aged activity (age != null && >= DEMOTE_DAYS): a null activity timestamp means no email was
  // ever indexed for it, which is a BRAND-NEW bare row (created by a party-map lookup or a failed
  // extraction) far more often than a genuinely-idle one — demoting that would silently kill a deal
  // the user just opened. A never-emailed junk row simply stays active until the user acts or an email
  // arrives; that safe miss beats a wrong autonomous demotion with no auto-recovery.
  const suggestProspect = isActive && !hasFacts && !deal.closingDate && age != null && age >= DEMOTE_DAYS;
  // Ambiguous: closing is past but there IS fresh email traffic (< STALE_DAYS) — a delayed close or a
  // renegotiation. Flag for a question, never an autonomous flip.
  const ambiguous = isActive && closingPast && !stale;
  return { deal, hasFacts, suggestClosed, suggestProspect, ambiguous };
}

async function loadViews(handle: string, nowMs: number): Promise<DealHygieneView[]> {
  if (isGroupHandle(handle)) return []; // group pseudo-handles own no deals
  const deals = await findDealsByAgent(handle);
  if (!deals.length) return [];
  const facts = await getContractFactsForDeals(deals.map(d => d.id));
  const factDealIds = new Set(facts.map(f => f.dealId));
  return deals.map(d => evaluateDeal(d, factDealIds.has(d.id), nowMs));
}

/** Is there ANY hygiene action the thresholds justify? Used to defeat the daily skip-if-quiet gate —
 *  deals age against the calendar, so a day with no chat can still need a status flip OR a first
 *  confirmation question. An ambiguous deal only counts until it has actually been asked (deduped by
 *  the deal-status-confirm automation), so a chat-silent handle gets the question once, not daily. */
export async function hasHygieneWork(handle: string, nowMs: number): Promise<boolean> {
  if (!DEAL_HYGIENE_ENABLED) return false;
  const views = await loadViews(handle, nowMs);
  if (views.some(v => v.suggestClosed || v.suggestProspect)) return true;
  const ambiguous = views.filter(v => v.ambiguous);
  if (!ambiguous.length) return false;
  const asked = new Set(
    (await listAutomations(handle))
      .filter(a => a.dedupeKey?.startsWith('deal-status-confirm:'))
      .map(a => a.dedupeKey!.slice('deal-status-confirm:'.length)),
  );
  return ambiguous.some(v => !asked.has(v.deal.id));
}

/** The <deal_pipeline> seed block: precomputed per-deal facts + deltas + a flag on the ones the
 *  thresholds already flag. null when there are no deals (group handle or empty book). */
export async function buildDealPipelineSeed(handle: string, nowMs: number, tz?: string): Promise<string | null> {
  if (!DEAL_HYGIENE_ENABLED) return null;
  const views = await loadViews(handle, nowMs);
  if (!views.length) return null;
  return views.map(v => {
    const d = v.deal;
    const closing = d.closingDate
      ? `closing ${d.closingDate.slice(0, 10)} (${describeDateVsToday(d.closingDate, nowMs, tz)})`
      : 'no closing date';
    const act = describeAgeDays(d.lastGmailActivityAt, nowMs) ?? 'no activity on record';
    const facts = v.hasFacts ? 'contract facts on file' : 'no contract facts';
    const flag = v.suggestClosed ? ' [looks CLOSED]'
      : v.suggestProspect ? ' [dead lead → prospect]'
      : v.ambiguous ? ' [closing past but fresh traffic — ASK, do not assume]' : '';
    return `- id=${d.id} | ${d.addressLine1} | status ${d.status} | ${closing} | last activity ${act} | ${facts}${flag}`;
  }).join('\n');
}
