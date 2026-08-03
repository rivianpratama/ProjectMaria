// Cross-deal pipeline reads (inventory bucket 5). Pure DB reads scoped by agent.
import { findDealsByAgent, parseStatusMoves, type DealStatusMove } from '../db/repositories/deals.js';
import { getDeadlinesForDeal, sweepUpcomingDeadlines } from '../db/repositories/deadlines.js';
import { getContractFactsForDeal, getContractFactsForDeals, type ContractFactsRecord } from '../db/repositories/contractFacts.js';
import { resolveDeal } from './resolveDeal.js';
import type { Deal, Deadline, DeadlineKind, DeadlineWithDeal } from '../db/types.js';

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

export interface DealStatusMoveLine {
  address: string;
  move: DealStatusMove;
}

/** Cross-deal status-change feed since `sinceMs`, parsed from each deal's notes audit trail and
 *  sorted newest-first. Lets Reflexion's daily pass see WHAT moved and WHO moved it — distinguishing
 *  a heuristic hygiene flip from a real contract/user change — instead of inferring it from prose. */
export async function dealStatusMoves(agentHandle: string, sinceMs: number): Promise<DealStatusMoveLine[]> {
  const deals = await findDealsByAgent(agentHandle);
  const out: DealStatusMoveLine[] = [];
  for (const d of deals) {
    for (const move of parseStatusMoves(d.notes, sinceMs)) out.push({ address: d.addressLine1, move });
  }
  return out.sort((a, b) => b.move.at - a.move.at);
}

// ── Cross-deal financial rollup (pipeline_financial_summary) ──────────────────────────────────
// The money question ("total earnest across my deals") that no single-deal tool could answer:
// enumerate the agent's deals, bulk-read their contract facts, and reduce to a per-deal line plus a
// computed total. The TOTAL is rendered verbatim into tool output so fidelity grounds it (a sum the
// model computes itself never appears in any tool corpus and would be withheld as ungrounded).

export interface DealFinancialLine {
  address: string;
  status: string;
  side: string | null;
  earnest: number | null;
  earnestDocKind: string | null;        // doc_kind of the document the operative earnest came from
  earnestConflicts: number[];           // OTHER distinct non-null earnest values on file for this deal
  price: number | null;                 // accepted purchase price, operative document
  closingDate: string | null;
  hasFacts: boolean;                     // any contract facts extracted for this deal at all
}

export interface FinancialSummary {
  activeOnly: boolean;
  lines: DealFinancialLine[];
  totalEarnest: number;
  dealsWithEarnest: number;
  dealsWithoutEarnest: number;
  totalPrice: number;                   // combined contract value across deals with a price on file
  dealsWithPrice: number;
}

function asFactNumber(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    // Strip currency punctuation, then require an actual number — '' and '$' must NOT coerce to 0
    // (Number('') === 0), which would render a phantom "$0" and hide a real value in an older doc.
    const cleaned = v.replace(/[$,\s]/g, '');
    if (!/^-?(?:\d+\.?\d*|\.\d+)$/.test(cleaned)) return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function factDocKind(record: ContractFactsRecord | null): string | null {
  const dk = record?.facts?.doc_kind;
  return typeof dk === 'string' && dk ? dk : null;
}

/**
 * Operative value for a field across a deal's extracted documents: the first non-null value in
 * newest-extraction-first order. A later document that simply omits the field (null) does NOT erase
 * an earlier stated value — it just didn't restate it. Exported so get_deal_facts can adopt the same
 * precedence later. `records` must be pre-sorted newest-first.
 */
export function operativeFactValue(
  records: ContractFactsRecord[], key: string,
): { value: unknown; record: ContractFactsRecord | null } {
  for (const r of records) {
    const v = r.facts?.[key];
    if (v !== null && v !== undefined) return { value: v, record: r };
  }
  return { value: null, record: null };
}

/**
 * Operative NUMERIC value for a money field: the first value that coerces to a real number, newest
 * first. Distinct from operativeFactValue so a newest document with a non-numeric earnest ("TBD",
 * "see PA") can't mask a real dollar figure stated in an older document (and can't leave a phantom
 * $0 line). Returns the source record so the caller can read its doc_kind.
 */
function operativeNumber(
  records: ContractFactsRecord[], key: string,
): { value: number | null; record: ContractFactsRecord | null } {
  for (const r of records) {
    const n = asFactNumber(r.facts?.[key]);
    if (n != null) return { value: n, record: r };
  }
  return { value: null, record: null };
}

/** Per-deal earnest/price/closing across the agent's pipeline, plus a computed earnest total. */
export async function financialSummary(
  agentHandle: string, opts: { activeOnly?: boolean } = {},
): Promise<FinancialSummary> {
  const activeOnly = opts.activeOnly !== false; // default true
  let deals = await findDealsByAgent(agentHandle);
  if (activeOnly) deals = deals.filter(d => ACTIVE.includes(d.status));
  deals = [...deals].sort((a, b) => a.addressLine1.localeCompare(b.addressLine1));

  const factsByDeal = new Map<string, ContractFactsRecord[]>();
  for (const f of await getContractFactsForDeals(deals.map(d => d.id))) {
    (factsByDeal.get(f.dealId) ?? factsByDeal.set(f.dealId, []).get(f.dealId)!).push(f);
  }

  const lines: DealFinancialLine[] = deals.map(d => {
    // Re-sort per deal so the operative pick is correct on any backend, even if the bulk read's
    // global ordering doesn't guarantee per-deal order (memory fallback, mixed sources).
    const recs = (factsByDeal.get(d.id) ?? []).slice().sort((a, b) => b.extractedAt - a.extractedAt);
    const earnestPick = operativeNumber(recs, 'earnest_money_amount');
    const earnest = earnestPick.value;
    const price = operativeNumber(recs, 'accepted_purchase_price').value;
    const conflicts = [...new Set(
      recs.map(r => asFactNumber(r.facts?.earnest_money_amount)).filter((n): n is number => n != null),
    )].filter(n => n !== earnest);
    const closingFact = operativeFactValue(recs, 'closing_date').value;
    return {
      address: d.addressLine1,
      status: d.status,
      side: d.side ?? null,
      earnest,
      earnestDocKind: earnest != null ? factDocKind(earnestPick.record) : null,
      earnestConflicts: conflicts,
      price,
      closingDate: d.closingDate ?? (typeof closingFact === 'string' ? closingFact : null),
      hasFacts: recs.length > 0,
    };
  });

  const withEarnest = lines.filter(l => l.earnest != null);
  const withPrice = lines.filter(l => l.price != null);
  return {
    activeOnly,
    lines,
    totalEarnest: withEarnest.reduce((s, l) => s + (l.earnest ?? 0), 0),
    dealsWithEarnest: withEarnest.length,
    dealsWithoutEarnest: lines.length - withEarnest.length,
    totalPrice: withPrice.reduce((s, l) => s + (l.price ?? 0), 0),
    dealsWithPrice: withPrice.length,
  };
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

// ── Per-deal critical-date ledger (deal_date_ledger) ──────────────────────────────────────────
// The COMPLETE date spine for ONE deal: every deadline row (open AND completed) reconciled against
// the operative contract-document date for the same milestone. A MISMATCH means the tracked deadline
// (what reminders fire on) disagrees with the newest contract document — the classic silent failure
// where an addendum moved a date and the calendar never caught up. Also surfaces contract dates that
// have NO tracked deadline at all: a date the file states but nothing is reminding the agent about.
// Distinct from dealStatus (open-only, no contract reconciliation) and get_deal_facts (raw JSON dump).

/** Deadline kinds whose date has a direct counterpart field in extracted contract_facts. Only these
 *  four are reconciled; possession is frequently a phrase ("at closing"), and earnest_money/option/
 *  title_review/etc. have no single contract-date field, so they list without a contract comparison. */
const KIND_FACT_KEY: Partial<Record<DeadlineKind, string>> = {
  inspection: 'inspection_deadline',
  financing: 'financing_contingency_expiry',
  appraisal: 'appraisal_deadline',
  closing: 'closing_date',
};

const isDateLike = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v);

export interface LedgerRow {
  kind: DeadlineKind;
  dueAt: string;
  completed: boolean;
  label: string | null;
  source: string | null;
  contractDate: string | null; // operative contract-document date for this milestone, if the file states one
  mismatch: boolean;           // the tracked deadline's date disagrees with the contract document
}

export interface UntrackedContractDate {
  kind: DeadlineKind;
  factKey: string;
  date: string;
}

export interface DealLedgerView {
  status: 'found' | 'ambiguous' | 'none';
  deal?: Deal;
  candidates?: Deal[];
  rows?: LedgerRow[];
  untracked?: UntrackedContractDate[]; // contract dates with no deadline row tracking them
  operativeClosing?: string | null;    // operative closing date from the newest contract document
}

/** Reconcile a deal's tracked deadlines against the dates in its extracted contract documents. */
export async function dealDateLedger(agentHandle: string, dealRef: string): Promise<DealLedgerView> {
  const res = await resolveDeal(agentHandle, dealRef);
  if (res.status !== 'found' || !res.deal) return { status: res.status, candidates: res.candidates };

  const [deadlines, facts] = await Promise.all([
    getDeadlinesForDeal(res.deal.id),
    getContractFactsForDeal(res.deal.id),
  ]);
  // operativeFactValue expects newest-extraction-first; the single-deal read isn't ordered, so sort.
  const recs = [...facts].sort((a, b) => b.extractedAt - a.extractedAt);
  const factDate = (key: string): string | null => {
    const v = operativeFactValue(recs, key).value;
    return isDateLike(v) ? v.slice(0, 10) : null;
  };

  const rows: LedgerRow[] = deadlines.map(d => {
    const key = KIND_FACT_KEY[d.kind];
    const contractDate = key ? factDate(key) : null;
    return {
      kind: d.kind,
      dueAt: d.dueAt,
      completed: d.completed,
      label: d.label,
      source: d.source,
      contractDate,
      mismatch: contractDate != null && contractDate !== d.dueAt.slice(0, 10),
    };
  });

  // Contract dates the file states but no deadline row tracks — a milestone the agent would otherwise
  // only rediscover by re-reading the contract (nothing is reminding them about it).
  const trackedKinds = new Set(deadlines.map(d => d.kind));
  const untracked: UntrackedContractDate[] = [];
  for (const [kind, key] of Object.entries(KIND_FACT_KEY) as Array<[DeadlineKind, string]>) {
    if (trackedKinds.has(kind)) continue;
    const dt = factDate(key);
    if (dt) untracked.push({ kind, factKey: key, date: dt });
  }

  return { status: 'found', deal: res.deal, rows, untracked, operativeClosing: factDate('closing_date') };
}
