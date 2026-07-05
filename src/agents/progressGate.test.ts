import test from 'node:test';
import assert from 'node:assert/strict';
import { ProgressGate } from './progressGate.js';

// The throttle law behind "waiting on Ops" reassurances: at most once every 2 minutes, and never
// before the wait itself has crossed 2 minutes. A controllable clock lets us assert the timing exactly.
function clock(start = 0) {
  let t = start;
  return { now: () => t, advance: (ms: number) => { t += ms; } };
}

test('stays silent until the wait crosses quietMs (2 min)', () => {
  const c = clock();
  const gate = new ProgressGate({ quietMs: 120_000, gapMs: 120_000, now: c.now });
  assert.equal(gate.allow('heartbeat'), false, 't=0 — far too soon');
  c.advance(119_000);
  assert.equal(gate.allow('heartbeat'), false, 't=1:59 — still under 2 min');
  c.advance(2_000); // t = 2:01
  assert.equal(gate.allow('heartbeat'), true, 't=2:01 — crossed 2 min, first ping allowed');
});

test('fires at most once every gapMs (2 min) — never closer', () => {
  const c = clock();
  const gate = new ProgressGate({ quietMs: 120_000, gapMs: 120_000, maxPings: 5, now: c.now });
  c.advance(121_000);
  assert.equal(gate.allow('a'), true, 'first ping just past 2 min');
  c.advance(60_000); // only 1 min since the last ping
  assert.equal(gate.allow('b'), false, '1 min later — inside the 2-min window, suppressed');
  c.advance(60_000); // now 2 min since the last ping
  assert.equal(gate.allow('c'), true, '2 min later — allowed again');
});

test('caps total pings regardless of spacing', () => {
  const c = clock();
  const gate = new ProgressGate({ quietMs: 0, gapMs: 0, maxPings: 2, now: c.now });
  assert.equal(gate.allow('a'), true);
  assert.equal(gate.allow('b'), true);
  assert.equal(gate.allow('c'), false, 'third ping blocked by the maxPings backstop');
});

test('dedupes a repeat of the SAME milestone key within one run', () => {
  const c = clock();
  const gate = new ProgressGate({ quietMs: 0, gapMs: 0, maxPings: 5, now: c.now });
  assert.equal(gate.allow('read_email'), true);
  assert.equal(gate.allow('read_email'), false, 'same milestone key — suppressed even with room left');
  assert.equal(gate.allow('lookup_property'), true, 'a different milestone still passes');
});

test('allow() reserves the slot synchronously (no double-fire in the voice window)', () => {
  const c = clock();
  const gate = new ProgressGate({ quietMs: 120_000, gapMs: 120_000, maxPings: 5, now: c.now });
  c.advance(121_000);
  // Two milestones landing in the same instant (before either voice call finishes): only one wins.
  assert.equal(gate.allow('heartbeat'), true);
  assert.equal(gate.allow('read_email'), false, 'second concurrent milestone is inside the gap and loses');
});

test('stop() freezes the gate on settle', () => {
  const c = clock();
  const gate = new ProgressGate({ quietMs: 0, gapMs: 0, maxPings: 5, now: c.now });
  assert.equal(gate.isStopped, false);
  gate.stop();
  assert.equal(gate.isStopped, true);
  assert.equal(gate.allow('a'), false, 'no pings once Ops has settled');
});
