// Exercises resolveOrCreateDeal on the in-memory backend. DATA_BACKEND must be 'memory' BEFORE
// the db client module loads (same pattern as gmailWatch.test.ts).
process.env.DATA_BACKEND = 'memory';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveOrCreateDeal } from './resolveDeal.js';
import { mem } from '../db/memory.js';

const dealsFor = (h: string) => [...mem.deals.values()].filter(d => d.agentHandle === h);

test('same address (with/without city) resolves to ONE deal; different street number does NOT merge', async () => {
  mem.deals.clear();
  const h = '+15550000001';
  const a = await resolveOrCreateDeal(h, 'chat1', '123 Main Street, Apple Town');
  const b = await resolveOrCreateDeal(h, 'chat1', '123 Main Street');
  assert.equal(a, b, 'city-suffixed and bare forms of the same address must anchor one deal');
  // Audit finding: the fuzzy any-token match merged different houses on the same street.
  const c = await resolveOrCreateDeal(h, 'chat1', '456 Main Street');
  assert.notEqual(c, a, '456 Main must NOT merge into 123 Main');
  assert.equal(dealsFor(h).length, 2);
});

test('concurrent calls for the same address create exactly one deal (audit: check-then-insert race)', async () => {
  mem.deals.clear();
  const h = '+15550000002';
  const ids = await Promise.all([
    resolveOrCreateDeal(h, 'chat2', '45 Elm Street'),
    resolveOrCreateDeal(h, 'chat2', '45 Elm Street'),
    resolveOrCreateDeal(h, 'chat2', '45 Elm St'),
  ]);
  assert.equal(new Set(ids).size, 1, `expected one deal, got ${new Set(ids).size}`);
  assert.equal(dealsFor(h).length, 1);
});

test('different handles never share deals', async () => {
  mem.deals.clear();
  const a = await resolveOrCreateDeal('+15550000003', 'c', '900 Pine Street');
  const b = await resolveOrCreateDeal('+15550000004', 'c', '900 Pine Street');
  assert.notEqual(a, b);
});
