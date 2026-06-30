process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  markOpsStart, markOpsDone, getActiveOps, isDuplicateDelegation,
  normalizeRequest, __resetOpsCoordination,
} from './opsCoordination.js';

test('markOpsStart is visible to a synchronous getActiveOps in the same tick (no async race)', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 'task1', { kind: 'pipeline_view', request: 'pull my pipeline' });
  const active = getActiveOps('chatA');
  assert.equal(active.length, 1);
  assert.equal(active[0].request, 'pull my pipeline');
  assert.equal(active[0].kind, 'pipeline_view');
});

test('markOpsDone clears only the matching taskId; a concurrent distinct task survives', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 'task1', { kind: 'dealmachine', request: 'comps on 412 maple' });
  markOpsStart('chatA', 'task2', { kind: 'general', request: 'market read on austin' });
  markOpsDone('chatA', 'task1');
  const active = getActiveOps('chatA');
  assert.equal(active.length, 1);
  assert.equal(active[0].request, 'market read on austin');
});

test('isDuplicateDelegation reports in_flight for an identical (case/space-insensitive) running ask', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 'task1', { kind: 'dealmachine', request: 'Comps on 412 Maple' });
  assert.equal(isDuplicateDelegation('chatA', 'dealmachine', 'comps on   412 maple'), 'in_flight');
  assert.equal(isDuplicateDelegation('chatA', 'dealmachine', 'comps on 999 oak'), null);
});

test('after the task finishes it reports recent (not in_flight) within the window', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 'task1', { kind: 'dealmachine', request: 'comps on 412 maple' });
  markOpsDone('chatA', 'task1');
  assert.equal(isDuplicateDelegation('chatA', 'dealmachine', 'comps on 412 maple'), 'recent');
});

test('one chat never sees another chat\'s in-flight work', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 'task1', { kind: 'dealmachine', request: 'comps on 412 maple' });
  assert.equal(getActiveOps('chatB').length, 0);
  assert.equal(isDuplicateDelegation('chatB', 'dealmachine', 'comps on 412 maple'), null);
});

test('normalizeRequest is case/whitespace-insensitive and scoped by kind', () => {
  assert.equal(normalizeRequest('general', '  Hello   World '), normalizeRequest('general', 'hello world'));
  assert.notEqual(normalizeRequest('general', 'x'), normalizeRequest('dealmachine', 'x'));
});
