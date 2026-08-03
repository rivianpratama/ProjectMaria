// dealStatusMoves: the cross-deal, windowed, actor-labeled status-change feed for Reflexion's seed.
// DATA_BACKEND must be 'memory' BEFORE the db client loads.
process.env.DATA_BACKEND = 'memory';
process.env.TZ = 'UTC';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dealStatusMoves } from './queries.js';
import { mem } from '../db/memory.js';
import type { Deal } from '../db/types.js';

const H = '+15550009000';

function deal(id: string, address: string, status: Deal['status'], notes: string | null): Deal {
  return {
    id, agentHandle: H, chatId: 'c1', addressLine1: address, city: null, state: null, postalCode: null,
    addressNorm: address.toLowerCase(), nickname: null, side: null, status, listPrice: null,
    contractPrice: null, earnestAmount: null, closingDate: null, lastGmailActivityAt: null,
    propertyId: null, contractFacts: {}, notes,
  };
}

test('dealStatusMoves windows, attaches address, and sorts newest-first across deals', async () => {
  mem.deals.clear();
  mem.deals.set('d1', deal('d1', '456 Oak Avenue', 'active',
    '[status 2026-08-01] active→closed — reflexion: r1\n[status 2026-08-05] closed→active — user request: reopened'));
  mem.deals.set('d2', deal('d2', '900 Pine Street', 'dead',
    '[status 2026-08-03T00:00:00.000Z] active→dead — contract: executed'));
  mem.deals.set('d3', deal('d3', '12 Elm', 'active', null)); // no notes → contributes nothing

  const moves = await dealStatusMoves(H, Date.parse('2026-08-02T00:00:00.000Z'));
  assert.equal(moves.length, 2, 'the pre-window Aug-1 move on d1 is excluded');
  assert.deepEqual(moves.map(m => m.address), ['456 Oak Avenue', '900 Pine Street'], 'newest-first across deals');
  assert.equal(moves[0].move.actor, 'user');
  assert.equal(moves[1].move.actor, 'contract');
});

test('dealStatusMoves returns [] for a handle with no deals', async () => {
  mem.deals.clear();
  assert.deepEqual(await dealStatusMoves(H, 0), []);
});
