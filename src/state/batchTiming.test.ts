process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import { isTypingFresh, shouldFlush } from './batchTiming.js';

const SETTLE = 1500;
const CAP = 5000;
const t0 = 1_000_000;

test('lone message flushes after the settle window, not before', () => {
  const state = { firstQueuedAt: t0, lastActivityAt: t0 };
  assert.equal(shouldFlush(state, undefined, t0 + 1000, SETTLE, CAP), false);
  assert.equal(shouldFlush(state, undefined, t0 + 1500, SETTLE, CAP), true);
});

test('a new message resets the settle (rolling window)', () => {
  // firstQueued at t0, but a 2nd message bumped lastActivity to t0+1000
  const state = { firstQueuedAt: t0, lastActivityAt: t0 + 1000 };
  assert.equal(shouldFlush(state, undefined, t0 + 2000, SETTLE, CAP), false); // only 1000ms quiet
  assert.equal(shouldFlush(state, undefined, t0 + 2500, SETTLE, CAP), true);  // 1500ms quiet
});

test('CAP flushes even when typing is fresh — a missing typing.stopped can never hang the reply', () => {
  // user "keeps typing": activity + typing stay recent, so settle never trips on its own
  const state = { firstQueuedAt: t0, lastActivityAt: t0 + 4900 };
  const typing = { isTyping: true, at: t0 + 4900 };
  assert.equal(isTypingFresh(typing, t0 + 5000, SETTLE), true); // still "typing"
  // settle alone would NOT fire (typing fresh, only 100ms quiet) — but the cap MUST
  assert.equal(shouldFlush(state, typing, t0 + 5000, SETTLE, CAP), true);
});

test('fresh typing holds the settle open below the cap', () => {
  const state = { firstQueuedAt: t0, lastActivityAt: t0 };  // quiet since t0
  const typing = { isTyping: true, at: t0 + 1400 };          // typed at 1400
  // 1600ms since last activity (> settle) BUT typing is fresh (200ms ago) -> hold, don't flush
  assert.equal(shouldFlush(state, typing, t0 + 1600, SETTLE, CAP), false);
});

test('stale typing (started, never stopped) expires so the settle resumes', () => {
  const state = { firstQueuedAt: t0, lastActivityAt: t0 };
  const typing = { isTyping: true, at: t0 };                 // typed only at t0, no refresh
  assert.equal(isTypingFresh(typing, t0 + 1600, SETTLE), false); // self-expired
  assert.equal(shouldFlush(state, typing, t0 + 1600, SETTLE, CAP), true);
});

test('isTypingFresh: not typing is never fresh', () => {
  assert.equal(isTypingFresh({ isTyping: false, at: t0 }, t0 + 10, SETTLE), false);
  assert.equal(isTypingFresh(undefined, t0, SETTLE), false);
});
