// Run with: npm test   (TZ=UTC tsx --test)
// formatHistory stamps each stored turn with its wall-clock marker (chatTime.ts) at format time.
process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import { formatHistory } from './shared.js';
import { dateTimeInZone } from '../../pipeline/zonedTime.js';
import type { StoredMessage } from '../../state/conversation.js';

// Mon Jul 6 2026, 9:14 PM America/Chicago — fixed "now" so the same-day/cross-day split is deterministic.
const NOW = dateTimeInZone('2026-07-06', { hour: 21, minute: 14 });

test('turns are stamped: short form today, full form for older days', () => {
  const history: StoredMessage[] = [
    { role: 'user', content: 'comps on 412 maple?', at: dateTimeInZone('2026-07-03', { hour: 9, minute: 5 }) },
    { role: 'assistant', content: 'pulling those now', at: dateTimeInZone('2026-07-06', { hour: 9, minute: 14 }) },
  ];
  const out = formatHistory(history, false, NOW);
  assert.equal(out[0].content, '[Fri, Jul 3, 9:05 AM] comps on 412 maple?');
  assert.equal(out[1].content, '[9:14 AM] pulling those now');
  assert.equal(out[0].role, 'user');
  assert.equal(out[1].role, 'assistant');
});

test('a turn without `at` passes through unstamped', () => {
  const out = formatHistory([{ role: 'user', content: 'hey' }], false, NOW);
  assert.equal(out[0].content, 'hey');
});

test('group chats: stamp precedes the handle marker, handle stays adjacent to content', () => {
  const at = dateTimeInZone('2026-07-06', { hour: 9, minute: 14 });
  const out = formatHistory([{ role: 'user', content: 'sold yet?', handle: '+15550001111', at }], true, NOW);
  assert.equal(out[0].content, '[9:14 AM] [+15550001111]: sold yet?');
});

test('group assistant turns get the stamp but never a handle marker', () => {
  const at = dateTimeInZone('2026-07-06', { hour: 9, minute: 15 });
  const out = formatHistory([{ role: 'assistant', content: 'not yet', handle: '+15550001111', at }], true, NOW);
  assert.equal(out[0].content, '[9:15 AM] not yet');
});
