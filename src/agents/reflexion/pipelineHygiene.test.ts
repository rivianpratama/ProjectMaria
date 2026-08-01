// Pipeline-hygiene thresholds (pure) + the Reflexion write-tool guards (memory backend).
// DATA_BACKEND must be 'memory' BEFORE the db client module loads.
process.env.DATA_BACKEND = 'memory';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateDeal, hasHygieneWork, buildDealPipelineSeed, DEAL_FLIP_CAP } from './pipelineHygiene.js';
import { dispatchReflexionTool, type ReflexionRunCtx } from './tools.js';
import { createAutomation } from '../../db/repositories/automations.js';
import { mem } from '../../db/memory.js';
import type { Deal } from '../../db/types.js';

const NOW = Date.parse('2026-08-01T00:00:00Z');
const H = '+15550003000';
const iso = (daysAgo: number, base = Date.now()) => new Date(base - daysAgo * 86400000).toISOString();
const ymd = (daysAgo: number, base = Date.now()) => iso(daysAgo, base).slice(0, 10);

function deal(over: Partial<Deal> & { id: string; addressLine1: string }): Deal {
  return {
    agentHandle: H, chatId: 'c1', city: null, state: null, postalCode: null,
    addressNorm: over.addressLine1.toLowerCase(), nickname: null, side: null, status: 'active',
    listPrice: null, contractPrice: null, earnestAmount: null, closingDate: null,
    lastGmailActivityAt: null, propertyId: null, contractFacts: {}, notes: null, ...over,
  };
}
function reset(): void { mem.deals.clear(); mem.contractFacts.clear(); mem.automations.clear(); }
function ctx(): ReflexionRunCtx {
  return { task: { id: 't1', chatId: 'c1', agentHandle: H, kind: 'memory_update', trigger: 'daily' } as unknown as ReflexionRunCtx['task'], tz: 'UTC', writes: 0, wakes: 0, dealWrites: 0, dealAsks: 0 };
}

// ── Pure threshold evaluation ─────────────────────────────────────────────────

test('evaluateDeal: active + closing well past + long-stale → suggestClosed', () => {
  const v = evaluateDeal(deal({ id: 'd', addressLine1: 'A', closingDate: '2026-07-07', lastGmailActivityAt: iso(31, NOW) }), false, NOW);
  assert.equal(v.suggestClosed, true);
  assert.equal(v.ambiguous, false);
});

test('evaluateDeal: active + closing past but FRESH traffic → ambiguous, not closed', () => {
  const v = evaluateDeal(deal({ id: 'd', addressLine1: 'A', closingDate: '2026-07-07', lastGmailActivityAt: iso(2, NOW) }), false, NOW);
  assert.equal(v.suggestClosed, false);
  assert.equal(v.ambiguous, true);
});

test('evaluateDeal: address-only active row (no facts/closing, long idle) → suggestProspect', () => {
  assert.equal(evaluateDeal(deal({ id: 'd', addressLine1: 'A', lastGmailActivityAt: iso(30, NOW) }), false, NOW).suggestProspect, true);
  // a BARE row with NO activity timestamp is treated as brand-new, NOT idle — must not be demoted
  // (it is far more often a just-created party-map/failed-extract row than a genuinely-dead lead).
  assert.equal(evaluateDeal(deal({ id: 'd', addressLine1: 'A' }), false, NOW).suggestProspect, false);
  // recent activity (< DEMOTE_DAYS) also does not qualify
  assert.equal(evaluateDeal(deal({ id: 'd', addressLine1: 'A', lastGmailActivityAt: iso(5, NOW) }), false, NOW).suggestProspect, false);
  // but WITH contract facts it is a real deal, not a prospect
  assert.equal(evaluateDeal(deal({ id: 'd', addressLine1: 'A', lastGmailActivityAt: iso(30, NOW) }), true, NOW).suggestProspect, false);
});

test('evaluateDeal: a non-active (closed/dead) deal is never a hygiene target', () => {
  const v = evaluateDeal(deal({ id: 'd', addressLine1: 'A', status: 'closed', closingDate: '2026-07-07' }), false, NOW);
  assert.equal(v.suggestClosed, false);
  assert.equal(v.suggestProspect, false);
});

test('hasHygieneWork / buildDealPipelineSeed reflect the thresholds; group handles and empty books skip', async () => {
  reset();
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: '456 Oak Avenue', closingDate: ymd(25), lastGmailActivityAt: iso(31) }));
  assert.equal(await hasHygieneWork(H, Date.now()), true);
  const seed = await buildDealPipelineSeed(H, Date.now());
  assert.match(seed!, /id=d1 \| 456 Oak Avenue/);
  assert.match(seed!, /\[looks CLOSED\]/);
  assert.equal(await buildDealPipelineSeed('group:chatX', Date.now()), null);
  reset();
  assert.equal(await hasHygieneWork(H, Date.now()), false);
  assert.equal(await buildDealPipelineSeed(H, Date.now()), null);
});

test('hasHygieneWork runs for an un-asked ambiguous deal, then stops once it has been asked (no daily loop)', async () => {
  reset();
  // closing past but fresh traffic → ambiguous (not suggestClosed/suggestProspect)
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: '456 Oak Avenue', closingDate: ymd(25), lastGmailActivityAt: iso(2) }));
  assert.equal(await hasHygieneWork(H, Date.now()), true, 'a not-yet-asked ambiguous deal warrants a run');
  // the confirmation question gets queued (dedupeKey per deal)
  await createAutomation({ agentHandle: H, chatId: 'c1', source: 'ops', instruction: 'x', scheduleKind: 'once', nextRunAt: new Date(Date.now() + 60_000).toISOString(), dedupeKey: 'deal-status-confirm:d1' });
  assert.equal(await hasHygieneWork(H, Date.now()), false, 'once asked, an ambiguous deal no longer forces a quiet-day run');
});

// ── Reflexion write-tool guards ───────────────────────────────────────────────

test('update_deal_status flips a qualifying deal to closed, audits notes, counts dealWrites (not writes)', async () => {
  reset();
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: '456 Oak Avenue', closingDate: ymd(25), lastGmailActivityAt: iso(31) }));
  const c = ctx();
  const out = await dispatchReflexionTool('update_deal_status', { deal_id: 'd1', new_status: 'closed', reason: 'closing 25d past, no traffic 31d' }, c);
  assert.match(out, /456 Oak Avenue: active → closed/);
  assert.equal(mem.deals.get('d1')!.status, 'closed');
  assert.match(mem.deals.get('d1')!.notes ?? '', /active→closed — reflexion:/);
  assert.equal(c.dealWrites, 1);
  assert.equal(c.writes, 0, 'deal flips must NOT touch the migration-gating writes counter');
});

test('update_deal_status refuses a deal that is not this user\'s (ownership backstop)', async () => {
  reset();
  mem.deals.set('x', deal({ id: 'x', addressLine1: 'Other', agentHandle: '+19998887777', closingDate: ymd(25), lastGmailActivityAt: iso(31) }));
  const c = ctx();
  const out = await dispatchReflexionTool('update_deal_status', { deal_id: 'x', new_status: 'closed', reason: 'x' }, c);
  assert.match(out, /no deal x belongs to this user/);
  assert.equal(mem.deals.get('x')!.status, 'active');
  assert.equal(c.dealWrites, 0);
});

test('update_deal_status refuses statuses other than closed/prospect, and sub-threshold flips', async () => {
  reset();
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: 'A', closingDate: ymd(25), lastGmailActivityAt: iso(31) }));
  mem.deals.set('d2', deal({ id: 'd2', addressLine1: 'B', closingDate: ymd(25), lastGmailActivityAt: iso(2) })); // fresh traffic
  const c = ctx();
  assert.match(await dispatchReflexionTool('update_deal_status', { deal_id: 'd1', new_status: 'dead', reason: 'x' }, c), /only "closed" or "prospect"/);
  assert.match(await dispatchReflexionTool('update_deal_status', { deal_id: 'd2', new_status: 'closed', reason: 'x' }, c), /doesn.t meet the closed thresholds/);
  assert.equal(c.dealWrites, 0);
});

test('update_deal_status honors the per-run flip cap and no-ops an already-set status', async () => {
  reset();
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: 'A', closingDate: ymd(25), lastGmailActivityAt: iso(31) }));
  const capped = ctx(); capped.dealWrites = DEAL_FLIP_CAP;
  assert.match(await dispatchReflexionTool('update_deal_status', { deal_id: 'd1', new_status: 'closed', reason: 'x' }, capped), /per-run flip cap reached/);
  mem.deals.set('d2', deal({ id: 'd2', addressLine1: 'B', status: 'closed' }));
  assert.match(await dispatchReflexionTool('update_deal_status', { deal_id: 'd2', new_status: 'closed', reason: 'x' }, ctx()), /already closed/);
});

test('queue_status_question creates one Autonome nudge per deal, deduped, capped per run', async () => {
  reset();
  mem.deals.set('d1', deal({ id: 'd1', addressLine1: '456 Oak Avenue', closingDate: ymd(25), lastGmailActivityAt: iso(2) }));
  const c = ctx();
  const out = await dispatchReflexionTool('queue_status_question', { deal_id: 'd1', question: 'did 456 Oak close?' }, c);
  assert.match(out, /queued a one-time status question for 456 Oak Avenue/);
  assert.equal(c.dealAsks, 1);
  const asks = [...mem.automations.values()].filter(a => a.dedupeKey === 'deal-status-confirm:d1');
  assert.equal(asks.length, 1, 'one automation row created');
  // Second ask for the same deal dedupes — no new row.
  await dispatchReflexionTool('queue_status_question', { deal_id: 'd1', question: 'again?' }, c);
  assert.equal([...mem.automations.values()].filter(a => a.dedupeKey === 'deal-status-confirm:d1').length, 1);
});
