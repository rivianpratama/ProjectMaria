// Ops clock + date-vs-now render annotations + the user-driven update_deal_status tool.
// DATA_BACKEND must be 'memory' BEFORE the db client module loads.
process.env.DATA_BACKEND = 'memory';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runOpsTool } from './tools.js';
import { buildTaskPrompt } from './client.js';
import { updateDealStatus } from '../../db/repositories/deals.js';
import { mem } from '../../db/memory.js';
import type { Deal, Deadline } from '../../db/types.js';
import type { OpsTask } from '../types.js';

const H = '+15550004000';
const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toISOString();
const ymd = (daysAgo: number) => iso(daysAgo).slice(0, 10);

function deal(over: Partial<Deal> & { id: string; addressLine1: string }): Deal {
  return {
    agentHandle: H, chatId: 'c1', city: null, state: null, postalCode: null,
    addressNorm: over.addressLine1.toLowerCase(), nickname: null, side: null, status: 'active',
    listPrice: null, contractPrice: null, earnestAmount: null, closingDate: null,
    lastGmailActivityAt: null, propertyId: null, contractFacts: {}, notes: null, ...over,
  };
}
const task = { id: 't1', chatId: 'c1', agentHandle: H, kind: 'pipeline_view', request: 'x' } as unknown as OpsTask;
function reset(): void { mem.deals.clear(); mem.deadlines.clear(); }

test('buildTaskPrompt injects an anchored Current time line (Ops previously had no clock)', () => {
  const out = buildTaskPrompt(task, { now: Date.parse('2026-08-01T15:00:00Z'), tz: 'America/Chicago' });
  assert.match(out, /Current time: 2026-08-01T15:00:00\.000Z \(UTC\)/);
  assert.match(out, /in America\/Chicago/);
  assert.match(out, /never guess today's date/);
});

test('list_all_deals annotates closing-vs-today and activity age', async () => {
  reset();
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: '456 Oak Avenue', closingDate: ymd(25), lastGmailActivityAt: iso(31) }));
  const r = await runOpsTool('list_all_deals', {}, task);
  assert.match(r.result, /456 Oak Avenue/);
  assert.match(r.result, /closing .* \(25d past\)/);
  assert.match(r.result, /last activity 31d ago/);
});

test('pipeline_deal_status shows the closing delta and flags an OVERDUE deadline', async () => {
  reset();
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: '789 Elm Drive', closingDate: ymd(3) }));
  const dl: Deadline = { id: 'dl1', dealId: 'd1', kind: 'inspection', dueAt: iso(5), isAllDay: false, label: null, completed: false, source: 'contract', sourceRef: null };
  mem.deadlines.set(dl.id, dl);
  const r = await runOpsTool('pipeline_deal_status', { deal_ref: 'Elm' }, task);
  assert.match(r.result, /789 Elm Drive \| status active/);
  assert.match(r.result, /closing .* \(3d past\)/);
  assert.match(r.result, /inspection due .* \(OVERDUE by 5d\)/);
});

test('update_deal_status: writes the status, appends a notes audit, returns a grounding-safe line', async () => {
  reset();
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: '456 Oak Avenue', status: 'active' }));
  const r = await runOpsTool('update_deal_status', { deal_ref: 'Oak', new_status: 'closed', reason: 'funded last week' }, task);
  assert.equal(r.result, '456 Oak Avenue status updated: active → closed.');
  assert.equal(mem.deals.get('d1')!.status, 'closed');
  assert.match(mem.deals.get('d1')!.notes ?? '', /active→closed — user request: funded last week/);
});

test('update_deal_status: ambiguous returns candidates (no write); unknown/no-op handled', async () => {
  reset();
  mem.deals.set('a', deal({ id: 'a', addressLine1: '123 Main Street' }));
  mem.deals.set('b', deal({ id: 'b', addressLine1: '456 Main Street' }));
  const amb = await runOpsTool('update_deal_status', { deal_ref: 'Main Street', new_status: 'closed' }, task);
  assert.match(amb.result, /multiple deals match/);
  assert.equal(mem.deals.get('a')!.status, 'active'); // untouched
  assert.match((await runOpsTool('update_deal_status', { deal_ref: 'Nowhere Blvd', new_status: 'closed' }, task)).result, /no deal found/);
  mem.deals.set('c', deal({ id: 'c', addressLine1: '9 Pine Court', status: 'closed' }));
  assert.match((await runOpsTool('update_deal_status', { deal_ref: 'Pine Court', new_status: 'closed' }, task)).result, /already closed/);
  assert.match((await runOpsTool('update_deal_status', { deal_ref: '123 Main Street', new_status: 'bogus' }, task)).result, /not a valid status/);
});

test('updateDealStatus serializes concurrent writes so neither audit line is clobbered', async () => {
  reset();
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: 'X', status: 'active', notes: 'base' }));
  // Simulates a user request and the Reflexion cron landing on the same deal at once.
  await Promise.all([
    updateDealStatus('d1', 'pending', p => `[a] ${p}->pending`),
    updateDealStatus('d1', 'closed', p => `[b] ${p}->closed`),
  ]);
  const notes = mem.deals.get('d1')!.notes ?? '';
  assert.match(notes, /^base/, 'the pre-existing notes survive');
  assert.match(notes, /\[a\]/, 'first audit line present');
  assert.match(notes, /\[b\]/, 'second audit line present (not clobbered by a stale snapshot)');
});

test('update_deal_status: the strict write resolver does NOT flip the wrong deal on a shared token', async () => {
  reset();
  mem.deals.set('e', deal({ id: 'e', addressLine1: '123 Elm Street' }));
  mem.deals.set('o', deal({ id: 'o', addressLine1: '456 Oak Avenue' }));
  // "Maple Street" shares only the suffix "street" with Elm — must NOT single-match Elm.
  assert.match((await runOpsTool('update_deal_status', { deal_ref: 'the Maple Street place', new_status: 'closed' }, task)).result, /no deal found/);
  assert.equal(mem.deals.get('e')!.status, 'active', 'Elm must be untouched');
  // "999 Oak Ave" shares "oak" but the street number disagrees with 456 — must NOT flip it.
  assert.match((await runOpsTool('update_deal_status', { deal_ref: '999 Oak Ave', new_status: 'closed' }, task)).result, /no deal found/);
  assert.equal(mem.deals.get('o')!.status, 'active', 'the wrong-numbered Oak must be untouched');
  // the correct address (matching name + number) still resolves and writes.
  assert.equal((await runOpsTool('update_deal_status', { deal_ref: '456 Oak Avenue', new_status: 'closed' }, task)).result, '456 Oak Avenue status updated: active → closed.');
});
