// Run with: npm test   (TZ=UTC tsx --test)
// The search-result renderers ARE the tool contract the model sees: query echo, counts,
// ladder trail, pagination pressure, and zero-hit steering. Pin the load-bearing pieces.
process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  renderGmailSearch, renderLocalSearch, renderFinancialSummary, toolsForKind,
  renderDealLedger, renderScheduledOutreach, renderOutreachFailures,
} from './tools.js';
import type { EmailSearchResult, DealEmail } from '../../services/gmail.js';
import type { IndexedEmail } from '../../db/repositories/emails.js';
import type { FinancialSummary, DealFinancialLine, DealLedgerView } from '../../pipeline/queries.js';
import type { Deal, Automation } from '../../db/types.js';

function hit(id: string): DealEmail {
  return {
    id, threadId: `t-${id}`, from: 'jane@lender.com', to: ['me@x.com'],
    date: 'Mon, 06 Jul 2026 09:00:00 -0500', internalDate: 1, subject: 'Appraisal back',
    snippet: '', bodyText: 'The appraisal came in at value.', labelIds: [],
    attachments: [{ attachmentId: 'att-1', messageId: id, filename: 'appraisal.pdf', mimeType: 'application/pdf', sizeBytes: 9 }],
  };
}

function result(over: Partial<EmailSearchResult>): EmailSearchResult {
  return {
    emails: [], perVariant: [], ladderTrail: [], usedLadder: null,
    totalListed: 0, unhydrated: 0, nextPageToken: null, defaultWindowApplied: null,
    ...over,
  };
}

test('results echo every effective query with counts, and surface attachments + page pressure', () => {
  const out = renderGmailSearch(result({
    emails: [hit('m1')],
    perVariant: [
      { label: 'base', q: '"1042 Maple St" appraisal newer_than:365d', count: 1 },
      { label: 'variant-1', q: '"1042 Maple St" "appraised value"', count: 0 },
    ],
    totalListed: 1,
    defaultWindowApplied: 'newer_than:365d',
    nextPageToken: 'TOK123',
  }));
  assert.match(out, /searched \[base\]: .*appraisal.* → 1 hit/);
  assert.match(out, /searched \[variant-1\]: .* → 0 hit/);
  assert.match(out, /default window newer_than:365d/);
  assert.match(out, /id=m1/);
  assert.match(out, /appraisal\.pdf \(id=att-1/);
  assert.match(out, /MORE RESULTS EXIST — pass page_token: "TOK123"/);
});

test('a ladder rescue labels the results as coming from the broader net', () => {
  const out = renderGmailSearch(result({
    emails: [hit('m9')],
    perVariant: [{ label: 'base', q: '"1042 Maple St" survey', count: 0 }],
    usedLadder: { label: 'all-time', q: '"1042 Maple St" survey', count: 1 },
    ladderTrail: [{ label: 'all-time', q: '"1042 Maple St" survey', count: 1 }],
    totalListed: 1,
  }));
  assert.match(out, /auto-broadened \[all-time\]/);
  assert.match(out, /verify they match the ask/);
});

test('zero hits steer instead of terminating: trail, next moves, absence warning', () => {
  const out = renderGmailSearch(result({
    perVariant: [{ label: 'base', q: '"1042 Maple St" payoff', count: 0 }],
    ladderTrail: [
      { label: 'all-time', q: '"1042 Maple St" payoff', count: 0 },
      { label: 'wide-open', q: '"1042 Maple" payoff', count: 0 },
    ],
  }));
  assert.match(out, /no matching emails found/);
  assert.match(out, /auto-broadening also found nothing \(tried: all-time, wide-open\)/);
  assert.match(out, /search_inbox_local/);
  assert.match(out, /NOT "does not exist"/);
});

test('local search always leads with coverage; empty index redirects to live search', () => {
  const idx: IndexedEmail = {
    handle: 'h', id: 'L1', threadId: 't', from: 'bob@title.com', to: 'me@x.com',
    subject: 'Commitment', snippet: 's', bodyText: 'title commitment attached for Maplewood',
    haystack: '', labels: [], attachments: [], hasAttachments: false,
    internalDate: Date.parse('2026-07-01T00:00:00Z'),
  };
  const out = renderLocalSearch([idx], { count: 812, oldestMs: Date.parse('2024-08-01T00:00:00Z'), newestMs: Date.parse('2026-07-10T00:00:00Z') });
  assert.match(out, /local index coverage: 812 message\(s\), 2024-08-01 → 2026-07-10/);
  assert.match(out, /id=L1/);

  const empty = renderLocalSearch([], { count: 0, oldestMs: null, newestMs: null });
  assert.match(empty, /not been backfilled yet/);
  assert.match(empty, /search_deal_emails/);
});

// ── pipeline_financial_summary: the cross-deal money sweep. The rendered TOTAL is what fidelity
// grounds the model's quoted total against, so it must appear verbatim; gaps must be named. ──

function fline(over: Partial<DealFinancialLine> & { address: string }): DealFinancialLine {
  return {
    status: 'active', side: null, earnest: null, earnestDocKind: null,
    earnestConflicts: [], price: null, closingDate: null, hasFacts: false, ...over,
  };
}

function summary(over: Partial<FinancialSummary> & { lines: DealFinancialLine[] }): FinancialSummary {
  const withEarnest = over.lines.filter(l => l.earnest != null);
  const withPrice = over.lines.filter(l => l.price != null);
  return {
    activeOnly: true,
    totalEarnest: withEarnest.reduce((s, l) => s + (l.earnest ?? 0), 0),
    dealsWithEarnest: withEarnest.length,
    dealsWithoutEarnest: over.lines.length - withEarnest.length,
    totalPrice: withPrice.reduce((s, l) => s + (l.price ?? 0), 0),
    dealsWithPrice: withPrice.length,
    ...over,
  };
}

test('financial sweep renders a verbatim $ TOTAL, per-deal $ lines, and names the gaps', () => {
  const out = renderFinancialSummary(summary({
    lines: [
      fline({ address: '123 Main Street', earnest: 5000, earnestDocKind: 'purchase_agreement', closingDate: '2026-07-30', hasFacts: true }),
      fline({ address: '210 Cedar Avenue', earnest: 7500, hasFacts: true }),
      fline({ address: '312 Maple Street', hasFacts: false }),
    ],
  }));
  assert.match(out, /- 123 Main Street \| status: active \| earnest: \$5,000 \(purchase_agreement\) \| closing 2026-07-30/);
  assert.match(out, /- 210 Cedar Avenue \| status: active \| earnest: \$7,500/);
  assert.match(out, /- 312 Maple Street \| status: active \| no earnest money on file/);
  assert.match(out, /TOTAL earnest money on file across 2 deal\(s\): \$12,500/);
  assert.match(out, /No earnest money on file for 1 deal\(s\): 312 Maple Street/);
  assert.match(out, /Quote the relevant TOTAL line\(s\) above verbatim/);
});

test('financial sweep renders a combined contract-price TOTAL (the advertised "combined contract value")', () => {
  const out = renderFinancialSummary(summary({
    lines: [
      fline({ address: '123 Main Street', earnest: 5000, price: 400000, hasFacts: true }),
      fline({ address: '210 Cedar Avenue', earnest: 7500, price: 520000, hasFacts: true }),
      fline({ address: '312 Maple Street', hasFacts: false }), // no price -> not counted
    ],
  }));
  assert.match(out, /TOTAL contract price on file across 2 deal\(s\): \$920,000/);
  // No price total line at all when nothing has a price on file.
  assert.ok(!/TOTAL contract price/.test(renderFinancialSummary(summary({
    lines: [fline({ address: '1 A St', earnest: 1000, hasFacts: true })],
  }))));
});

test('financial sweep flags a conflicting earnest value between documents on one deal', () => {
  const out = renderFinancialSummary(summary({
    lines: [fline({ address: '123 Main Street', earnest: 5000, earnestConflicts: [4000], hasFacts: true })],
  }));
  assert.match(out, /CONFLICT: another extracted document shows earnest \$4,000/);
});

test('financial sweep with no deals steers instead of emitting a bare $0 total', () => {
  assert.match(renderFinancialSummary(summary({ lines: [] })), /no deals on record/);
});

test('the sweep tool is wired into the money-capable kinds (pipeline_view, contract_intel, general)', () => {
  for (const kind of ['pipeline_view', 'contract_intel', 'general'] as const) {
    assert.ok(
      toolsForKind(kind).some(t => t.name === 'pipeline_financial_summary'),
      `pipeline_financial_summary must be available to ${kind}`,
    );
  }
  // ...and NOT smuggled into an unrelated kind.
  assert.ok(!toolsForKind('dealmachine').some(t => t.name === 'pipeline_financial_summary'));
});

// ── deal_date_ledger: the mismatch flag is the safety-critical line the user actually sees. ──
const NOW = Date.parse('2026-08-02T12:00:00Z');
function ledgerDeal(over: Partial<Deal> = {}): Deal {
  return {
    id: 'd1', agentHandle: 'h', chatId: 'c', addressLine1: '900 Pine Street', city: null, state: null,
    postalCode: null, addressNorm: '900 pine street', nickname: null, side: null, status: 'under_contract',
    listPrice: null, contractPrice: null, earnestAmount: null, closingDate: null, lastGmailActivityAt: null,
    propertyId: null, contractFacts: {}, notes: null, ...over,
  };
}

test('deal_date_ledger render flags a MISMATCH and lists untracked contract dates, with grounded dates', () => {
  const v: DealLedgerView = {
    status: 'found',
    deal: ledgerDeal(),
    operativeClosing: '2026-10-01',
    rows: [
      { kind: 'closing', dueAt: '2026-09-15', completed: false, label: null, source: 'contract', contractDate: '2026-10-01', mismatch: true },
      { kind: 'inspection', dueAt: '2026-07-20', completed: true, label: null, source: 'contract', contractDate: '2026-07-20', mismatch: false },
    ],
    untracked: [{ kind: 'appraisal', factKey: 'appraisal_deadline', date: '2026-08-25' }],
  };
  const out = renderDealLedger(v, NOW, 'UTC');
  assert.match(out, /900 Pine Street \| status under_contract \| closing 2026-10-01/);
  assert.match(out, /- closing: due 2026-09-15 .*\[contract doc: 2026-10-01\] ⚠ MISMATCH/);
  assert.match(out, /- inspection: due 2026-07-20 .*— completed/);
  assert.ok(!/inspection.*MISMATCH/.test(out), 'agreeing dates are not flagged');
  assert.match(out, /Contract dates with NO tracked deadline/);
  assert.match(out, /- appraisal: 2026-08-25 .*not on the deadline calendar/);
});

test('deal_date_ledger render surfaces ambiguity instead of guessing a deal', () => {
  const out = renderDealLedger({ status: 'ambiguous', candidates: [ledgerDeal({ addressLine1: '1 Main St' }), ledgerDeal({ addressLine1: '2 Main St' })] });
  assert.match(out, /multiple deals match: 1 Main St \/ 2 Main St/);
  assert.match(out, /ask the user which one/);
});

// ── list_scheduled_outreach / outreach_failures ──
function autoRow(over: Partial<Automation> & { id: string }): Automation {
  return {
    agentHandle: 'h', chatId: 'c', source: 'ops', title: null, instruction: 'nudge about the inspection',
    needsOps: false, opsKind: null, dealId: null, deadlineId: null, scheduleKind: 'once',
    nextRunAt: '2026-08-05T00:00:00Z', cron: null, timezone: 'America/Chicago', respectQuietHours: false,
    status: 'active', lastRunAt: null, runCount: 0, attempts: 0, lastError: null, claimedAt: null, dedupeKey: null,
    ...over,
  };
}

test('list_scheduled_outreach render shows the cadence and the read-only note', () => {
  const out = renderScheduledOutreach([
    autoRow({ id: 'a1', title: 'Inspection deadline', nextRunAt: '2026-08-05T00:00:00Z' }),
    autoRow({ id: 'a2', title: 'Weekly check-in', scheduleKind: 'cron', cron: '0 9 * * 1', status: 'paused' }),
  ], NOW, 'UTC');
  assert.match(out, /Inspection deadline \| once on 2026-08-05 \(in 3d\)/);
  assert.match(out, /Weekly check-in \[PAUSED\] \| recurring \(cron 0 9 \* \* 1/);
  assert.match(out, /does not change, pause, or cancel/);
  assert.match(renderScheduledOutreach([], NOW), /no proactive follow-ups are scheduled/);
});

test('outreach_failures render distinguishes gave-up from mid-retry and shows the error', () => {
  const out = renderOutreachFailures([
    autoRow({ id: 'a1', title: 'EMD reminder', status: 'failed', lastError: 'smtp 550 rejected', lastRunAt: '2026-08-01T00:00:00Z' }),
    autoRow({ id: 'a2', title: 'Appraisal chase', status: 'active', attempts: 2, lastError: 'timeout' }),
  ]);
  assert.match(out, /EMD reminder \| GAVE UP \(failed\), last tried 2026-08-01 — smtp 550 rejected/);
  assert.match(out, /Appraisal chase \| retrying \(2 failed attempt\(s\)\) — timeout/);
  assert.match(out, /did NOT reach the user/);
  assert.match(renderOutreachFailures([]), /every scheduled outreach is healthy/);
});
