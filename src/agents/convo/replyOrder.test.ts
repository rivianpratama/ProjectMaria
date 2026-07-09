// Run with: npm test   (TZ=UTC tsx --test)
// renderReplyOrder — the computed "what their new message is landing on" line — and
// handleCancelResearch — the cancel_research tool's branch table (in-memory opsCoordination).
process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import { renderReplyOrder, handleCancelResearch } from './shared.js';
import { dateTimeInZone } from '../../pipeline/zonedTime.js';
import { markOpsStart, markOpsDone, isOpsCancelled, getActiveOps, __resetOpsCoordination } from '../../state/opsCoordination.js';
import type { StoredMessage } from '../../state/conversation.js';

const NOW = dateTimeInZone('2026-07-06', { hour: 21, minute: 14 });
const MIN = 60_000;

const mariaRun: StoredMessage[] = [
  { role: 'user', content: 'is there any new email?', at: NOW - 10 * MIN },
  { role: 'assistant', content: 'one new email since 245', at: NOW - 3 * MIN },
  { role: 'assistant', content: 'nothing else came through in that window', at: NOW - 3 * MIN },
  { role: 'assistant', content: 'got the full inbox scan if you wanna double check', at: NOW - 2 * MIN },
];

// ── renderReplyOrder ─────────────────────────────────────────────────────────

test('a run of Maria bubbles + a short inbound → ordering line WITH the closure hint', () => {
  const out = renderReplyOrder(mariaRun, 'ok', false, NOW);
  assert.match(out, /run of 3 bubbles/);
  assert.match(out, /9:12 PM/); // last assistant bubble's stamp
  assert.match(out, /not necessarily your very last bubble/);
  assert.match(out, /CLOSES THE LOOP/);
});

test('a longer inbound gets the ordering line but NOT the closure hint', () => {
  const out = renderReplyOrder(mariaRun, 'can you check the other months too please', false, NOW);
  assert.match(out, /run of 3 bubbles/);
  assert.ok(!out.includes('CLOSES THE LOOP'));
});

test('no line when their last turn was theirs (nothing of Maria\'s to land on)', () => {
  const history: StoredMessage[] = [
    { role: 'assistant', content: 'anytime', at: NOW - 5 * MIN },
    { role: 'user', content: 'one more thing', at: NOW - MIN },
  ];
  assert.equal(renderReplyOrder(history, 'ok', false, NOW), '');
});

test('a tapped reply silences the line (the explicit target wins) and so does empty history', () => {
  assert.equal(renderReplyOrder(mariaRun, 'ok', true, NOW), '');
  assert.equal(renderReplyOrder([], 'ok', false, NOW), '');
});

test('a single trailing bubble reads as "one bubble" and survives a missing timestamp', () => {
  const history: StoredMessage[] = [
    { role: 'user', content: 'thanks', at: NOW - 4 * MIN },
    { role: 'assistant', content: 'anytime' }, // no `at`
  ];
  const out = renderReplyOrder(history, 'ok', false, NOW);
  assert.match(out, /run of one bubble/);
  assert.ok(!out.includes('NaN'));
});

// ── handleCancelResearch ─────────────────────────────────────────────────────

test('nothing running → honest nothing_found, never a fake cancel', () => {
  __resetOpsCoordination();
  const note = handleCancelResearch('', 'chatA');
  assert.equal(note?.kind, 'nothing_found');
});

test('exactly one running + empty match → clean cancel (null), task flagged and hidden', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 't1', { kind: 'general', request: 'full inbox scan' }, new AbortController());
  const note = handleCancelResearch('', 'chatA');
  assert.equal(note, null);
  assert.equal(isOpsCancelled('chatA', 't1'), true);
  assert.equal(getActiveOps('chatA').length, 0);
});

test('several running + empty match → failed outcome that lists them so Maria asks which', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 't1', { kind: 'general', request: 'full inbox scan' });
  markOpsStart('chatA', 't2', { kind: 'dealmachine', request: 'comps on 412 maple' });
  const note = handleCancelResearch('', 'chatA');
  assert.equal(note?.kind, 'failed');
  assert.match(note?.facts ?? '', /full inbox scan/);
  assert.match(note?.facts ?? '', /comps on 412 maple/);
  // Nothing was cancelled while it's ambiguous.
  assert.equal(getActiveOps('chatA').length, 2);
});

test('several running + a match → cancels only the matching one', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 't1', { kind: 'general', request: 'full inbox scan' }, new AbortController());
  markOpsStart('chatA', 't2', { kind: 'dealmachine', request: 'comps on 412 maple' }, new AbortController());
  const note = handleCancelResearch('inbox', 'chatA');
  assert.equal(note, null);
  assert.equal(isOpsCancelled('chatA', 't1'), true);
  const active = getActiveOps('chatA');
  assert.equal(active.length, 1);
  assert.equal(active[0].request, 'comps on 412 maple');
});

test('a match that fits nothing → nothing_found listing what IS running', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 't1', { kind: 'general', request: 'full inbox scan' });
  const note = handleCancelResearch('mortgage rates', 'chatA');
  assert.equal(note?.kind, 'nothing_found');
  assert.match(note?.facts ?? '', /full inbox scan/);
});

test('cancel is chat-scoped: another chat\'s lookup is untouchable and invisible', () => {
  __resetOpsCoordination();
  markOpsStart('chatB', 't1', { kind: 'general', request: 'full inbox scan' });
  const note = handleCancelResearch('', 'chatA');
  assert.equal(note?.kind, 'nothing_found');
  assert.equal(getActiveOps('chatB').length, 1);
});

test('double-cancel: second call finds nothing running (idempotent, honest)', () => {
  __resetOpsCoordination();
  markOpsStart('chatA', 't1', { kind: 'general', request: 'full inbox scan' }, new AbortController());
  assert.equal(handleCancelResearch('', 'chatA'), null);
  const second = handleCancelResearch('', 'chatA');
  assert.equal(second?.kind, 'nothing_found');
  markOpsDone('chatA', 't1'); // cleanup
});