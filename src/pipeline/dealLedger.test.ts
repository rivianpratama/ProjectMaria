// Exercises dealDateLedger on the in-memory backend. DATA_BACKEND must be 'memory' BEFORE the db
// client module loads (same pattern as financialSummary.test.ts / resolveDeal.test.ts).
process.env.DATA_BACKEND = 'memory';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dealDateLedger } from './queries.js';
import { mem } from '../db/memory.js';
import type { Deal, Deadline, DeadlineKind } from '../db/types.js';

const H = '+15550001111';

function deal(over: Partial<Deal> & { id: string; addressLine1: string }): Deal {
  return {
    agentHandle: H, chatId: 'c1', city: null, state: null, postalCode: null,
    addressNorm: over.addressLine1.toLowerCase(), nickname: null, side: null,
    status: 'under_contract', listPrice: null, contractPrice: null, earnestAmount: null,
    closingDate: null, lastGmailActivityAt: null, propertyId: null,
    contractFacts: {}, notes: null, ...over,
  };
}

let dlId = 0;
function seedDeadline(dealId: string, kind: DeadlineKind, dueAt: string, over: Partial<Deadline> = {}): void {
  const id = `dl${++dlId}`;
  mem.deadlines.set(id, {
    id, dealId, kind, dueAt, isAllDay: true, label: null, completed: false,
    source: 'contract', sourceRef: null, ...over,
  });
}

let factId = 0;
function seedFacts(dealId: string, facts: Record<string, unknown>, extractedAt: number): void {
  const id = `f${++factId}`;
  mem.contractFacts.set(id, { id, dealId, facts, extractedAt });
}

function reset(): void {
  mem.deals.clear();
  mem.deadlines.clear();
  mem.contractFacts.clear();
}

test('flags a deadline whose date disagrees with the newest contract document (the silent killer)', async () => {
  reset();
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: '900 Pine Street' }));
  seedDeadline('d1', 'closing', '2026-09-15');   // tracked date is STALE
  seedDeadline('d1', 'financing', '2026-08-20');
  // Newest doc (an addendum) moved closing to Oct 1 but kept financing at Aug 20; older PA still said 09-15.
  seedFacts('d1', { closing_date: '2026-10-01', financing_contingency_expiry: '2026-08-20', appraisal_deadline: '2026-08-25', doc_kind: 'addendum' }, 2000);
  seedFacts('d1', { closing_date: '2026-09-15', doc_kind: 'purchase_agreement' }, 1000);

  const v = await dealDateLedger(H, '900 Pine');
  assert.equal(v.status, 'found');

  const closing = v.rows!.find(r => r.kind === 'closing')!;
  assert.equal(closing.contractDate, '2026-10-01', 'operative contract date is the newest document');
  assert.equal(closing.mismatch, true, 'tracked 2026-09-15 disagrees with contract 2026-10-01');

  const fin = v.rows!.find(r => r.kind === 'financing')!;
  assert.equal(fin.mismatch, false, 'financing dates agree — no false alarm');

  assert.equal(v.operativeClosing, '2026-10-01', 'operative closing = newest document, not the stale one');
});

test('surfaces a contract date that has no tracked deadline at all', async () => {
  reset();
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: '900 Pine Street' }));
  seedDeadline('d1', 'closing', '2026-10-01');
  // The contract states an appraisal deadline, but nothing tracks it on the deadline calendar.
  seedFacts('d1', { closing_date: '2026-10-01', appraisal_deadline: '2026-08-25' }, 1000);

  const v = await dealDateLedger(H, '900 Pine');
  assert.ok(v.untracked!.some(u => u.kind === 'appraisal' && u.date === '2026-08-25'),
    'an untracked contract milestone is flagged so it is not silently missed');
  assert.ok(!v.untracked!.some(u => u.kind === 'closing'), 'a tracked kind is not reported as untracked');
});

test('a completed deadline is retained (open AND completed), and agreeing dates are not flagged', async () => {
  reset();
  mem.deals.set('d2', deal({ id: 'd2', addressLine1: '12 Oak Avenue' }));
  seedDeadline('d2', 'inspection', '2026-07-20', { completed: true });
  seedFacts('d2', { inspection_deadline: '2026-07-20' }, 1000);

  const v = await dealDateLedger(H, 'Oak');
  const insp = v.rows!.find(r => r.kind === 'inspection')!;
  assert.equal(insp.completed, true, 'completed deadlines stay in the ledger');
  assert.equal(insp.mismatch, false);
});

test('a non-date contract value (e.g. possession "at closing") never produces a false mismatch', async () => {
  reset();
  mem.deals.set('d3', deal({ id: 'd3', addressLine1: '5 Elm Court' }));
  seedDeadline('d3', 'possession', '2026-10-01');
  seedFacts('d3', { possession: 'at closing' }, 1000); // possession has no KIND_FACT_KEY mapping anyway

  const v = await dealDateLedger(H, 'Elm');
  const poss = v.rows!.find(r => r.kind === 'possession')!;
  assert.equal(poss.contractDate, null, 'possession is not reconciled against a date field');
  assert.equal(poss.mismatch, false);
});

test('unresolvable and ambiguous references return a status with no rows (never guess a deal)', async () => {
  reset();
  const none = await dealDateLedger(H, 'Nonexistent Blvd');
  assert.equal(none.status, 'none');
  assert.equal(none.rows, undefined);

  mem.deals.set('m1', deal({ id: 'm1', addressLine1: '1 Main Street' }));
  mem.deals.set('m2', deal({ id: 'm2', addressLine1: '2 Main Street' }));
  const amb = await dealDateLedger(H, 'Main');
  assert.equal(amb.status, 'ambiguous');
  assert.ok((amb.candidates ?? []).length >= 2, 'ambiguity surfaces the candidates instead of picking one');
});
