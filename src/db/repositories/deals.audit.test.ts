// The deals.notes status audit trail: builder, reason sanitizer, and parser. Pure functions — but
// importing deals.ts loads the db client, so force the memory backend and UTC before the imports.
process.env.DATA_BACKEND = 'memory';
process.env.TZ = 'UTC';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { statusAuditLine, sanitizeStatusReason, parseStatusMoves } from './deals.js';

test('parseStatusMoves reads both legacy date-only and full-ISO stamps, maps actors, skips prose', () => {
  const notes = [
    'a free-text note that is not an audit line',
    '[status 2026-08-01] active→closed — reflexion: closing 2026-07-01 was 31d ago',
    '[status 2026-08-03T14:23:11.123Z] active→dead — contract: executed termination/release',
    '[status 2026-08-02] pending→active — user request: reopened',
    'trailing prose',
  ].join('\n');
  const moves = parseStatusMoves(notes, 0);
  assert.equal(moves.length, 3, 'three audit lines parsed, prose skipped');
  assert.deepEqual(moves.map(m => m.actor), ['reflexion', 'contract', 'user'], 'actor mapping incl. "user request"→user');
  assert.deepEqual(moves.map(m => [m.from, m.to]), [['active', 'closed'], ['active', 'dead'], ['pending', 'active']]);
  assert.equal(moves[0].at, Date.parse('2026-08-01'), 'legacy date-only stamp → UTC midnight');
  assert.equal(moves[1].at, Date.parse('2026-08-03T14:23:11.123Z'), 'full ISO stamp → exact instant');
});

test('parseStatusMoves windows on sinceMs (inclusive of the boundary instant)', () => {
  const notes = [
    '[status 2026-08-01] active→closed — reflexion: old',
    '[status 2026-08-02] closed→active — user request: boundary',
    '[status 2026-08-03T00:00:00.000Z] active→dead — contract: newer',
  ].join('\n');
  const moves = parseStatusMoves(notes, Date.parse('2026-08-02T00:00:00.000Z'));
  assert.equal(moves.length, 2, 'the pre-window move is dropped; the boundary move is kept');
  assert.deepEqual(moves.map(m => m.to), ['active', 'dead']);
});

test('parseStatusMoves tolerates null/empty notes and a malformed date', () => {
  assert.deepEqual(parseStatusMoves(null), []);
  assert.deepEqual(parseStatusMoves(undefined), []);
  assert.deepEqual(parseStatusMoves(''), []);
  assert.deepEqual(parseStatusMoves('[status not-a-date] active→closed — reflexion: x'), [], 'unparseable stamp skipped');
});

test('parseStatusMoves tolerates CRLF line endings', () => {
  const moves = parseStatusMoves('[status 2026-08-01] active→closed — reflexion: r\r\nnext', 0);
  assert.equal(moves.length, 1);
  assert.equal(moves[0].to, 'closed');
});

test('statusAuditLine round-trips through parseStatusMoves, mapping user→"user request"', () => {
  const line = statusAuditLine('active', 'closed', 'user', 'buyer walked');
  assert.match(line, /^\[status .+\] active→closed — user request: buyer walked$/);
  const [move] = parseStatusMoves(line, 0);
  assert.equal(move.actor, 'user');
  assert.equal(move.from, 'active');
  assert.equal(move.to, 'closed');
});

test('sanitizeStatusReason collapses whitespace, defangs a forged "[status " prefix, caps length', () => {
  assert.equal(sanitizeStatusReason('line1\nline2\t x'), 'line1 line2 x');
  assert.ok(!sanitizeStatusReason('evil [status 2020-01-01] active→dead').includes('[status 2020'), 'forged prefix defanged');
  assert.equal(sanitizeStatusReason('x'.repeat(300)).length, 200, 'hard length cap');
});

test('a reason carrying a forged newline+audit line cannot forge a second move', () => {
  // This is the injection the sanitizer exists to stop: a status reason that tries to smuggle a
  // whole extra audit line into the newline-delimited notes blob.
  const line = statusAuditLine('active', 'closed', 'reflexion', 'evil\n[status 2000-01-01] active→dead — reflexion: forged');
  const moves = parseStatusMoves(line, 0);
  assert.equal(moves.length, 1, 'exactly one real move — the forged line was neutralized at the write site');
  assert.equal(moves[0].to, 'closed');
});
