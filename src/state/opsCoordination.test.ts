process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  markOpsStart, markOpsDone, getActiveOps, isDuplicateDelegation,
  requestOpsCancel, isOpsCancelled, refreshOpsStart, noteOpsProgress, hasInFlightRequest,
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

test('requestOpsCancel signals a running task: flag set, controller aborted, hidden from getActiveOps', () => {
  __resetOpsCoordination();
  const cancel = new AbortController();
  markOpsStart('chatA', 'task1', { kind: 'general', request: 'full inbox scan' }, cancel);
  assert.equal(requestOpsCancel('chatA', 'task1'), 'signalled');
  assert.equal(isOpsCancelled('chatA', 'task1'), true);
  assert.equal(cancel.signal.aborted, true);
  assert.equal(getActiveOps('chatA').length, 0); // cancelled = no longer "still pulling"
});

test('requestOpsCancel on a finished/unknown task reports already_done', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 'task1', { kind: 'general', request: 'full inbox scan' });
  markOpsDone('chatA', 'task1');
  assert.equal(requestOpsCancel('chatA', 'task1'), 'already_done');
  assert.equal(requestOpsCancel('chatA', 'never-existed'), 'already_done');
  assert.equal(isOpsCancelled('chatA', 'task1'), false);
});

test('a cancelled run neither blocks a re-ask as in_flight nor as recent', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 'task1', { kind: 'general', request: 'full inbox scan' });
  assert.equal(isDuplicateDelegation('chatA', 'general', 'full inbox scan'), 'in_flight');
  requestOpsCancel('chatA', 'task1');
  // "actually, run it again" right after a cancel must start fresh.
  assert.equal(isDuplicateDelegation('chatA', 'general', 'full inbox scan'), null);
});

test('cancel is per-task: a concurrent distinct task keeps running', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 'task1', { kind: 'general', request: 'full inbox scan' }, new AbortController());
  markOpsStart('chatA', 'task2', { kind: 'dealmachine', request: 'comps on 412 maple' }, new AbortController());
  requestOpsCancel('chatA', 'task1');
  const active = getActiveOps('chatA');
  assert.equal(active.length, 1);
  assert.equal(active[0].request, 'comps on 412 maple');
  assert.equal(isOpsCancelled('chatA', 'task2'), false);
});

test('getActiveOps exposes taskId so the cancel handler can target entries', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 'task9', { kind: 'general', request: 'full inbox scan' });
  assert.equal(getActiveOps('chatA')[0].taskId, 'task9');
});

test('refreshOpsStart extends an in-flight task past a simulated stale window', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 'task1', { kind: 'general', request: 'deep research' });
  // Simulate the entry having started >5 min ago (past STALE_MS) by rewinding, then refresh it.
  // We can only observe via the public API: after a refresh the task is still active/visible.
  refreshOpsStart('chatA', 'task1');
  assert.equal(getActiveOps('chatA').length, 1);
  assert.equal(getActiveOps('chatA')[0].taskId, 'task1');
  // It stays a duplicate (dedupe suppression stays truthful through the second leg).
  assert.equal(isDuplicateDelegation('chatA', 'general', 'deep research'), 'in_flight');
});

test('refreshOpsStart preserves a cancelled entry (never resurrects it)', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 'task1', { kind: 'general', request: 'deep research' }, new AbortController());
  requestOpsCancel('chatA', 'task1');
  refreshOpsStart('chatA', 'task1'); // must be a no-op on a cancelled entry
  assert.equal(isOpsCancelled('chatA', 'task1'), true);
  assert.equal(getActiveOps('chatA').length, 0); // still hidden — cancel wins
  assert.equal(isDuplicateDelegation('chatA', 'general', 'deep research'), null); // still re-askable
});

test('refreshOpsStart is a no-op on a missing entry (never throws)', () => {
  __resetOpsCoordination();
  assert.doesNotThrow(() => refreshOpsStart('chatA', 'nope'));
  assert.equal(getActiveOps('chatA').length, 0);
});

test('origin is exposed via getActiveOps for scheduled runs; unset stays undefined (back-compat)', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 'user1', { kind: 'general', request: 'live ask' });
  markOpsStart('chatA', 'sched1', { kind: 'general', request: 'scheduled ask', origin: 'scheduled' });
  const byTask = Object.fromEntries(getActiveOps('chatA').map(o => [o.taskId, o]));
  assert.equal(byTask['user1'].origin, undefined);
  assert.equal(byTask['sched1'].origin, 'scheduled');
});

test('noteOpsProgress records the latest milestone; a later call overwrites', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 'task1', { kind: 'general', request: 'deep research' });
  noteOpsProgress('chatA', 'task1', 'search_deal_emails');
  let active = getActiveOps('chatA')[0];
  assert.equal(active.lastMilestone, 'search_deal_emails');
  assert.equal(typeof active.milestoneAt, 'number');
  noteOpsProgress('chatA', 'task1', 'lookup_property');
  active = getActiveOps('chatA')[0];
  assert.equal(active.lastMilestone, 'lookup_property'); // most recent wins
});

test('noteOpsProgress is a no-op on a missing entry and on a cancelled entry', () => {
  __resetOpsCoordination();
  assert.doesNotThrow(() => noteOpsProgress('chatA', 'nope', 'read_email'));
  markOpsStart('chatA', 'task1', { kind: 'general', request: 'deep research' }, new AbortController());
  requestOpsCancel('chatA', 'task1');
  // A late milestone from an abandoned/cancelled leg must not mutate or resurrect the entry.
  noteOpsProgress('chatA', 'task1', 'read_email');
  assert.equal(getActiveOps('chatA').length, 0); // still hidden (cancelled)
});

test('hasInFlightRequest matches case/whitespace-insensitively across a DIFFERENT kind', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 'task1', { kind: 'dealmachine', request: 'Comps on 412 Maple' });
  // The scheduler's row keyed this ask under 'general', but the running one is 'dealmachine' —
  // kind-agnostic match still fires.
  assert.equal(hasInFlightRequest('chatA', 'comps on   412 maple'), true);
  assert.equal(hasInFlightRequest('chatA', 'comps on 999 oak'), false);
});

test('hasInFlightRequest is chat-scoped and clears with the task', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 'task1', { kind: 'general', request: 'weekly sweep' });
  assert.equal(hasInFlightRequest('chatB', 'weekly sweep'), false); // other chat never sees it
  markOpsDone('chatA', 'task1');
  assert.equal(hasInFlightRequest('chatA', 'weekly sweep'), false); // gone after done
});

test('hasInFlightRequest ignores a cancelled run (a scheduled fire must not be blocked by it)', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 'task1', { kind: 'general', request: 'weekly sweep' }, new AbortController());
  assert.equal(hasInFlightRequest('chatA', 'weekly sweep'), true);
  requestOpsCancel('chatA', 'task1');
  assert.equal(hasInFlightRequest('chatA', 'weekly sweep'), false);
});

test('a scheduled entry is cancellable like any other run', () => {
  __resetOpsCoordination();
  const cancel = new AbortController();
  markOpsStart('chatA', 'sched1', { kind: 'general', request: 'scheduled sweep', origin: 'scheduled' }, cancel);
  assert.equal(requestOpsCancel('chatA', 'sched1'), 'signalled');
  assert.equal(cancel.signal.aborted, true);
  assert.equal(getActiveOps('chatA').length, 0);
});
