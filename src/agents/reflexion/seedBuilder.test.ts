// buildReflexionSeed — the pure seed assembler. DATA_BACKEND=memory + UTC before imports (the module
// graph pulls in the tier repos via ./tools.js, though the builder itself does no IO).
process.env.DATA_BACKEND = 'memory';
process.env.TZ = 'UTC';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildReflexionSeed, type ReflexionSeedInput } from './seedBuilder.js';
import type { StoredMessage } from '../db/types.js';
import type { MediumEntry } from '../db/repositories/memoryMedium.js';
import type { ShortTermEntry } from '../db/repositories/memoryShort.js';

const H = '+15550002000';
const NOW = Date.parse('2026-08-03T12:00:00.000Z');
const DAY = 86_400_000;

function base(over: Partial<ReflexionSeedInput> = {}): ReflexionSeedInput {
  const medium: MediumEntry[] = [{
    id: 'm1', agentHandle: H, kind: 'fact', key: 'brokerage', body: 'eXp Realty',
    status: 'active', source: 'reflexion', createdAt: NOW - 10 * DAY, updatedAt: NOW - 2 * DAY,
  }];
  const shortEntries: ShortTermEntry[] = [{
    id: 's1', agentHandle: H, kind: 'ops_research', content: 'pulled comps for 456 Oak',
    meta: {}, createdAt: NOW - 3_600_000, expiresAt: NOW + 20 * 3_600_000,
  }];
  const history = [
    { role: 'user', handle: H, content: 'im at exp now', at: NOW - 2 * 3_600_000 },
    { role: 'assistant', content: 'got it — noted', at: NOW - 3_500_000 },
  ] as unknown as StoredMessage[];
  return {
    task: { id: 't1', chatId: 'c1', agentHandle: H, kind: 'memory_update', request: '', trigger: 'daily' },
    tz: 'America/Denver',
    nowMs: NOW,
    lastDailyAt: NOW - 20 * 3_600_000,
    lastRunAt: NOW - 20 * 3_600_000,
    needsMigration: false,
    selfPromptMd: 'watch the lender thread',
    selfPromptRevs: [{ md: 'prev note', note: 'started watching the lender thread', at: NOW - DAY }],
    mediumRows: medium,
    longDoc: { version: 3, docMd: '# Who they are\neXp agent in Denver' },
    longRevs: [{ version: 3, docMd: '# Who', writtenBy: 'reflexion', createdAt: NOW - 2 * DAY }],
    shortEntries,
    history,
    dealSeed: '- id=d1 | 456 Oak Avenue | status active | closing 2026-07-01 (25d ago) [looks CLOSED]',
    statusMoves: [{ address: '456 Oak Avenue', move: { at: NOW - 2 * 3_600_000, from: 'active', to: 'closed', actor: 'reflexion' } }],
    wakesUsed: 0,
    ...over,
  };
}

const seed = (over?: Partial<ReflexionSeedInput>) => buildReflexionSeed(base(over)).join('\n\n');

test('a normal daily run carries the dated reference point WITHOUT delta-scoping the blocks', () => {
  const s = seed();
  assert.match(s, /reference point: your last daily pass completed 2026-08-02T16:00:00\.000Z/, 'anchor sentence present (NOW − 20h)');
  assert.match(s, /~20h ago/, 'age computed from the anchor');
  // full snapshot intact — every block still present
  assert.match(s, /<medium_term>/);
  assert.match(s, /<recent_chat>/);
  assert.match(s, /im at exp now/, 'chat still rendered in full, not delta-trimmed');
});

test('the closing instruction makes the day the subject and writes conditional', () => {
  const s = seed();
  assert.match(s, /Read the material above as the day that just happened/);
  assert.match(s, /If nothing durable surfaced, write nothing/);
  assert.doesNotMatch(s, /Reconcile what happened against what you hold/, 'the old unconditional imperative is gone');
});

test('medium rows are dated and the long doc shows its last revision', () => {
  const s = seed();
  assert.match(s, /key=brokerage @ 2026-08-01\)/, 'medium row carries an @ date (updatedAt)');
  assert.match(s, /version: 3 \(last changed 2026-08-01 by reflexion\)/, 'long_term shows the revision line');
});

test('your_last_passes and deal_status_moves render, with the heuristic-flip disclaimer', () => {
  const s = seed();
  assert.match(s, /<your_last_passes>/);
  assert.match(s, /started watching the lender thread/);
  assert.match(s, /<deal_status_moves>/);
  assert.match(s, /Maria flipped this by heuristic — a re-LABEL, NOT a confirmed real-world event/);
});

test('actor labels distinguish real moves from Maria bookkeeping', () => {
  const s = seed({ statusMoves: [
    { address: 'A', move: { at: NOW - 3_600_000, from: 'active', to: 'closed', actor: 'user' } },
    { address: 'B', move: { at: NOW - 7_200_000, from: 'active', to: 'dead', actor: 'contract' } },
  ] });
  assert.match(s, /A: active→closed on .+ \(the user set this \(real\)\)/);
  assert.match(s, /B: active→dead on .+ \(a contract document drove this \(real\)\)/);
});

test('the recent_chat leak-guard sentence survives and names the block + the handle', () => {
  const s = seed();
  assert.match(s, new RegExp(`recent_chat holds only messages from \\${'+'}15550002000`));
  assert.match(s, /only from their own "user \(…\)" lines/);
});

test('a null anchor (first run) drops the reference point but keeps the full snapshot', () => {
  const s = seed({ lastDailyAt: null });
  assert.doesNotMatch(s, /reference point/, 'no dated anchor when there is none');
  assert.match(s, /<medium_term>/, 'full snapshot still assembled');
  assert.match(s, /If nothing durable surfaced/, 'still the conditional reflect instruction');
});

test('a migration run gets the migration imperative, not the quiet-day instruction, and no anchor', () => {
  const s = seed({ needsMigration: true, lastDailyAt: null });
  assert.match(s, /FIRST RUN: legacy migration required/);
  assert.match(s, /complete the migration above — omit nothing/);
  assert.doesNotMatch(s, /If nothing durable surfaced, write nothing/, 'the quiet-day line must not starve a migration');
  assert.doesNotMatch(s, /reference point/);
});

test('zero-signal blocks drop out entirely (dataTag elision), framing sentences included', () => {
  const s = seed({ selfPromptRevs: [], statusMoves: [], dealSeed: null });
  assert.doesNotMatch(s, /<your_last_passes>/);
  assert.doesNotMatch(s, /your_last_passes are your own dated notes/, 'framing sentence dropped with its block');
  assert.doesNotMatch(s, /<deal_status_moves>/);
  assert.doesNotMatch(s, /<deal_pipeline>/);
});
