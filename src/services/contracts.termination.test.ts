// Exercises the executed-termination write hook in persistFactsForDeal on the in-memory backend.
// DATA_BACKEND must be 'memory' BEFORE the db client module loads (same pattern as resolveDeal.test.ts).
process.env.DATA_BACKEND = 'memory';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { persistFactsForDeal, type ContractFacts } from './contracts.js';
import { mem } from '../db/memory.js';
import type { Deal, Deadline, Automation } from '../db/types.js';

const H = '+15550007000';

function activeDeal(id: string): Deal {
  return {
    id, agentHandle: H, chatId: 'c1', addressLine1: '900 Pine Street', city: null, state: null,
    postalCode: null, addressNorm: '900 pine street', nickname: null, side: null, status: 'active',
    listPrice: null, contractPrice: null, earnestAmount: null, closingDate: null,
    lastGmailActivityAt: null, propertyId: null, contractFacts: {}, notes: null,
  };
}

function facts(over: Partial<ContractFacts>): ContractFacts {
  // Only the fields the hook/promotion read matter; the rest ride as nulls via the cast.
  return { doc_kind: 'other', earnest_money_amount: null, closing_date: null, ...over } as ContractFacts;
}

function reset(): void {
  mem.deals.clear();
  mem.deadlines.clear();
  mem.automations.clear();
  mem.contractFacts.clear();
}

test('an executed termination flips the deal dead and skips promotion, REVERSIBLY (no deadline/reminder destruction)', async () => {
  reset();
  mem.deals.set('d9', activeDeal('d9'));
  const dl: Deadline = {
    id: 'dl9', dealId: 'd9', kind: 'inspection', dueAt: '2030-01-01T17:00:00.000Z',
    isAllDay: false, label: 'inspection contingency', completed: false, source: 'contract', sourceRef: null,
  };
  mem.deadlines.set(dl.id, dl);
  mem.automations.set('a9', { id: 'a9', agentHandle: H, dedupeKey: 'dl9|48h', status: 'active', claimedAt: null } as unknown as Automation);

  await persistFactsForDeal('d9', facts({ doc_kind: 'termination', earnest_money_amount: 4000, closing_date: '2030-06-01' }), { messageId: 'm1', attachmentId: 'a1' });

  assert.equal(mem.deals.get('d9')!.status, 'dead', 'the terminated deal must go dead');
  // Reversibility: the single LLM-gated flip must NOT destroy state that has no inverse. Since the
  // ACTIVE filter already hides a dead deal from every sweep, we leave its deadlines/reminders intact
  // so a misclassified live deal recovers fully on a status flip-back.
  assert.equal(mem.deadlines.get('dl9')!.completed, false, 'open deadline left intact (no irreversible completion)');
  assert.equal(mem.automations.get('a9')!.status, 'active', 'reminder left intact (recoverable on flip-back)');
  // Promotion is skipped: the facts carry a closing_date, but no 'closing' deadline should appear.
  assert.ok(![...mem.deadlines.values()].some(d => d.dealId === 'd9' && d.kind === 'closing'), 'no deadlines promoted off a release doc');
  // Facts are still persisted (the refunded-earnest figure stays on file for history).
  assert.ok([...mem.contractFacts.values()].some(f => f.dealId === 'd9'), 'termination facts are still saved');
});

test('a normal purchase agreement keeps the deal active and DOES promote its closing deadline', async () => {
  reset();
  mem.deals.set('d1', activeDeal('d1'));

  await persistFactsForDeal('d1', facts({ doc_kind: 'purchase_agreement', earnest_money_amount: 5000, closing_date: '2030-01-01' }), { messageId: 'm2', attachmentId: 'a2' });

  assert.equal(mem.deals.get('d1')!.status, 'active', 'a live contract must not go dead');
  assert.ok([...mem.deadlines.values()].some(d => d.dealId === 'd1' && d.kind === 'closing'), 'closing deadline promoted as usual');
});

test('a new purchase agreement on a previously-dead deal REVIVES it (property re-listed)', async () => {
  reset();
  const revived = activeDeal('dR');
  revived.status = 'dead'; // terminated earlier
  mem.deals.set('dR', revived);

  await persistFactsForDeal('dR', facts({ doc_kind: 'purchase_agreement', earnest_money_amount: 6000, closing_date: '2030-05-01' }), { messageId: 'm3', attachmentId: 'a3' });

  assert.equal(mem.deals.get('dR')!.status, 'active', 'a fresh executed contract must bring a dead deal back into the pipeline');
  assert.ok([...mem.deadlines.values()].some(d => d.dealId === 'dR' && d.kind === 'closing'), 'the revived deal promotes its new deadlines');
});

test('a non-contract doc (addendum) does NOT revive a dead deal (only an executed PA does)', async () => {
  reset();
  const dead = activeDeal('dD');
  dead.status = 'dead';
  mem.deals.set('dD', dead);

  await persistFactsForDeal('dD', facts({ doc_kind: 'addendum', earnest_money_amount: 6000 }), { messageId: 'm4', attachmentId: 'a4' });

  assert.equal(mem.deals.get('dD')!.status, 'dead', 'a stray addendum must not flip a dead deal active');
});
