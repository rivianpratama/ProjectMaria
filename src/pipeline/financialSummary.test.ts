// Exercises financialSummary on the in-memory backend. DATA_BACKEND must be 'memory' BEFORE the db
// client module loads (same pattern as resolveDeal.test.ts).
process.env.DATA_BACKEND = 'memory';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { financialSummary, operativeFactValue } from './queries.js';
import { mem } from '../db/memory.js';
import type { Deal } from '../db/types.js';

const H = '+15550009000';

function deal(over: Partial<Deal> & { id: string; addressLine1: string }): Deal {
  return {
    agentHandle: H, chatId: 'c1', city: null, state: null, postalCode: null,
    addressNorm: over.addressLine1.toLowerCase(), nickname: null, side: null,
    status: 'active', listPrice: null, contractPrice: null, earnestAmount: null,
    closingDate: null, lastGmailActivityAt: null, propertyId: null,
    contractFacts: {}, notes: null, ...over,
  };
}

let facticid = 0;
function seedFacts(dealId: string, facts: Record<string, unknown>, extractedAt: number): void {
  const id = `f${++facticid}`;
  mem.contractFacts.set(id, { id, dealId, facts, extractedAt });
}

function reset(): void {
  mem.deals.clear();
  mem.contractFacts.clear();
}

const lineFor = (s: { lines: { address: string }[] }, addr: string) =>
  s.lines.find(l => l.address === addr)!;

test('operative earnest = most-recent non-null; older distinct value surfaces as a conflict', async () => {
  reset();
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: '123 Main Street' }));
  seedFacts('d1', { earnest_money_amount: 4000, doc_kind: 'purchase_agreement' }, 1000); // older
  seedFacts('d1', { earnest_money_amount: 5000, doc_kind: 'counter' }, 2000);            // newer

  const s = await financialSummary(H);
  const l = lineFor(s, '123 Main Street');
  assert.equal(l.earnest, 5000, 'newest extraction wins');
  assert.equal(l.earnestDocKind, 'counter');
  assert.deepEqual(l.earnestConflicts, [4000], 'the superseded value is flagged, not silently dropped');
});

test('a newer document that omits earnest (null) does NOT erase an earlier stated value', async () => {
  reset();
  mem.deals.set('d2', deal({ id: 'd2', addressLine1: '210 Cedar Avenue' }));
  seedFacts('d2', { earnest_money_amount: 7500, doc_kind: 'purchase_agreement' }, 1000);
  seedFacts('d2', { earnest_money_amount: null, doc_kind: 'inspection_report' }, 2000); // newer, silent on earnest

  const s = await financialSummary(H);
  const l = lineFor(s, '210 Cedar Avenue');
  assert.equal(l.earnest, 7500);
  assert.deepEqual(l.earnestConflicts, [], 'the null row is not a conflicting value');
});

test('a deal with no extracted facts reports hasFacts:false and null earnest (an honest gap)', async () => {
  reset();
  mem.deals.set('d3', deal({ id: 'd3', addressLine1: '312 Maple Street' }));

  const s = await financialSummary(H);
  const l = lineFor(s, '312 Maple Street');
  assert.equal(l.hasFacts, false);
  assert.equal(l.earnest, null);
});

test('total sums only operative earnest values; gap count is exact', async () => {
  reset();
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: '123 Main Street' }));
  mem.deals.set('d2', deal({ id: 'd2', addressLine1: '210 Cedar Avenue' }));
  mem.deals.set('d3', deal({ id: 'd3', addressLine1: '312 Maple Street' })); // no facts
  seedFacts('d1', { earnest_money_amount: 5000 }, 2000);
  seedFacts('d1', { earnest_money_amount: 4000 }, 1000); // conflict, must NOT be added to the total
  seedFacts('d2', { earnest_money_amount: 7500 }, 1000);

  const s = await financialSummary(H);
  assert.equal(s.totalEarnest, 12500, 'operative 5000 + 7500, never the superseded 4000');
  assert.equal(s.dealsWithEarnest, 2);
  assert.equal(s.dealsWithoutEarnest, 1);
});

test('active_only (the default) excludes a dead deal from both the lines and the total', async () => {
  reset();
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: '123 Main Street', status: 'active' }));
  mem.deals.set('d9', deal({ id: 'd9', addressLine1: '900 Pine Street', status: 'dead' }));
  seedFacts('d1', { earnest_money_amount: 5000 }, 1000);
  seedFacts('d9', { earnest_money_amount: 4000 }, 1000);

  const activeOnly = await financialSummary(H); // default true
  assert.equal(activeOnly.lines.length, 1);
  assert.equal(activeOnly.totalEarnest, 5000, 'the terminated deal is not counted');
  assert.ok(!activeOnly.lines.some(l => l.address === '900 Pine Street'));

  const all = await financialSummary(H, { activeOnly: false });
  assert.equal(all.lines.length, 2);
  assert.equal(all.totalEarnest, 9000, 'active_only:false brings the dead deal back');
});

test('active_only includes under_contract + pending, excludes closed/prospect (the full ACTIVE set)', async () => {
  reset();
  mem.deals.set('a', deal({ id: 'a', addressLine1: '1 Active Ave', status: 'active' }));
  mem.deals.set('u', deal({ id: 'u', addressLine1: '2 Under Ct', status: 'under_contract' }));
  mem.deals.set('p', deal({ id: 'p', addressLine1: '3 Pending Pl', status: 'pending' }));
  mem.deals.set('c', deal({ id: 'c', addressLine1: '4 Closed Cir', status: 'closed' }));
  mem.deals.set('r', deal({ id: 'r', addressLine1: '5 Prospect Rd', status: 'prospect' }));
  for (const id of ['a', 'u', 'p', 'c', 'r']) seedFacts(id, { earnest_money_amount: 1000 }, 1000);

  const s = await financialSummary(H); // active_only default
  const addrs = s.lines.map(l => l.address).sort();
  assert.deepEqual(addrs, ['1 Active Ave', '2 Under Ct', '3 Pending Pl'], 'under_contract + pending count; closed/prospect do not');
  assert.equal(s.totalEarnest, 3000, 'only the three active-set statuses contribute earnest');
});

test('a non-numeric newest earnest ("TBD") does not mask an older real value or emit a phantom $0/conflict', async () => {
  reset();
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: '123 Main Street' }));
  seedFacts('d1', { earnest_money_amount: 5000 }, 1000);       // older, real
  seedFacts('d1', { earnest_money_amount: 'TBD' }, 2000);      // newest, non-numeric

  const s = await financialSummary(H);
  const l = lineFor(s, '123 Main Street');
  assert.equal(l.earnest, 5000, 'the non-numeric newest value is skipped, the real older value stands');
  assert.deepEqual(l.earnestConflicts, [], 'no phantom conflict against a null/0 operative');
  assert.equal(s.totalEarnest, 5000);
});

test('empty/symbol-only earnest strings coerce to null, not 0 (no phantom $0 line)', async () => {
  reset();
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: '123 Main Street' }));
  seedFacts('d1', { earnest_money_amount: '' }, 2000);   // newest, empty string — must NOT become 0
  seedFacts('d1', { earnest_money_amount: 6000 }, 1000); // older, real

  const s = await financialSummary(H);
  assert.equal(lineFor(s, '123 Main Street').earnest, 6000, "'' must not coerce to $0 and shadow the real value");
});

test('string-formatted money ("$7,500") coerces and totals correctly', async () => {
  reset();
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: '210 Cedar Avenue' }));
  seedFacts('d1', { earnest_money_amount: '$7,500', accepted_purchase_price: '525,000' }, 1000);

  const s = await financialSummary(H);
  const l = lineFor(s, '210 Cedar Avenue');
  assert.equal(l.earnest, 7500);
  assert.equal(l.price, 525000);
  assert.equal(s.totalPrice, 525000);
});

test('combined contract price total sums only deals with a price on file', async () => {
  reset();
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: '123 Main Street' }));
  mem.deals.set('d2', deal({ id: 'd2', addressLine1: '210 Cedar Avenue' }));
  mem.deals.set('d3', deal({ id: 'd3', addressLine1: '312 Maple Street' })); // no facts
  seedFacts('d1', { accepted_purchase_price: 400000, earnest_money_amount: 5000 }, 1000);
  seedFacts('d2', { accepted_purchase_price: 520000 }, 1000);

  const s = await financialSummary(H);
  assert.equal(s.totalPrice, 920000);
  assert.equal(s.dealsWithPrice, 2);
});

test('operativeFactValue returns the first non-null in the given (newest-first) order', () => {
  const recs = [
    { id: 'a', dealId: 'd', facts: { earnest_money_amount: null }, extractedAt: 3 },
    { id: 'b', dealId: 'd', facts: { earnest_money_amount: 6000 }, extractedAt: 2 },
    { id: 'c', dealId: 'd', facts: { earnest_money_amount: 5000 }, extractedAt: 1 },
  ];
  assert.equal(operativeFactValue(recs, 'earnest_money_amount').value, 6000);
  assert.equal(operativeFactValue(recs, 'missing_key').value, null);
});
