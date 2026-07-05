import test from 'node:test';
import assert from 'node:assert/strict';
import { ProgressGate, runPingCycle } from './progressGate.js';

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

test('the first ping clears the gap even when quietMs < gapMs', () => {
  // Config where the quiet window ends before a full gap has elapsed from t=0.
  const c = clock();
  const gate = new ProgressGate({ quietMs: 30_000, gapMs: 120_000, maxPings: 5, now: c.now });
  c.advance(30_000); // just past quiet, but only 30s since start
  assert.equal(gate.allow('heartbeat'), true, 'first ping fires at quiet-end, not gated by the (unmet) gap');
});

test('PROD triad (quiet=gap=120s, cap=2) fires exactly one reassurance across a 4-min Ops window', () => {
  // Mirrors deploy defaults: OPS_TASK_TIMEOUT_MS=240s kills the run at 4 min, and gate.stop() freezes
  // it then, so a second ping (which would need t>=240s) can never land. Effective cap is 1.
  const c = clock();
  const gate = new ProgressGate({ quietMs: 120_000, gapMs: 120_000, maxPings: 2, now: c.now });
  let allowed = 0;
  for (let elapsed = 10_000; elapsed < 240_000; elapsed += 10_000) {
    c.advance(10_000);
    if (gate.allow(`milestone-${elapsed}`)) allowed++; // distinct keys so dedupe never masks the throttle
  }
  assert.equal(allowed, 1, 'only one reassurance in the whole 4-min window at prod settings');
});

// ── runPingCycle: the allow → voice → drop-if-settled → send ordering ──────────────────────────

test('runPingCycle: a suppressed ping spends no voice call and never sends', async () => {
  const c = clock();
  const gate = new ProgressGate({ quietMs: 120_000, gapMs: 120_000, now: c.now }); // t=0: inside the quiet window
  let voiced = false;
  let sent = 0;
  await runPingCycle(gate, 'heartbeat', async () => { voiced = true; return 'x'; }, () => { sent++; });
  assert.equal(voiced, false, 'gate suppressed it before the model call');
  assert.equal(sent, 0);
});

test('runPingCycle: an allowed ping voices then sends', async () => {
  const c = clock();
  const gate = new ProgressGate({ quietMs: 0, gapMs: 0, now: c.now });
  let sent = '';
  await runPingCycle(gate, 'heartbeat', async () => 'still on it', t => { sent = t; });
  assert.equal(sent, 'still on it');
});

test('runPingCycle: a ping whose voice resolves AFTER settle is dropped (no stale ping post-answer)', async () => {
  const c = clock();
  const gate = new ProgressGate({ quietMs: 0, gapMs: 0, now: c.now });
  let sent = 0;
  // Ops settles mid-voice — the run finished while we were still composing the reassurance.
  const voice = async () => { gate.stop(); return 'stale still-digging'; };
  await runPingCycle(gate, 'heartbeat', voice, () => { sent++; });
  assert.equal(sent, 0, 'the answer is coming — the stale reassurance must not land after it');
});

test('runPingCycle: two milestones in the same instant yield exactly one send', async () => {
  const c = clock();
  const gate = new ProgressGate({ quietMs: 0, gapMs: 120_000, maxPings: 5, now: c.now });
  let sent = 0;
  const voice = async () => 'on it';
  await Promise.all([
    runPingCycle(gate, 'a', voice, () => { sent++; }),
    runPingCycle(gate, 'b', voice, () => { sent++; }),
  ]);
  assert.equal(sent, 1, 'the synchronous reserve in allow() lets only the first of two concurrent pings through');
});

test('runPingCycle: a throwing voice never surfaces as a rejection and never sends', async () => {
  const c = clock();
  const gate = new ProgressGate({ quietMs: 0, gapMs: 0, now: c.now });
  let sent = 0;
  await runPingCycle(gate, 'heartbeat', async () => { throw new Error('provider down'); }, () => { sent++; });
  assert.equal(sent, 0, 'a hard voice failure just means no ping this cycle');
});
