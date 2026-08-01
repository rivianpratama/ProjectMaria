import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needsGrounding, salvageHoldingText } from './routingGate.js';

test('data-lookup questions require grounding (route to Ops)', () => {
  for (const q of [
    "what's my inspection deadline on 123 Main Street?",
    'who is the lender on the Johnson deal?',
    'what am I closing this week?',
    'which deals is Dana on?',
    'anything important from Zillow or the MLS this week?',
    'did we get the inspection report on Pine?',
    'when did I last email Sarah Chen?',
    'who owns 456 Oak Avenue?',
    'What/when did I sell the Martinezes',
    'did we ever close on the Pine house?',
    'how much did I sell 2019-era listings for?',
  ]) {
    assert.equal(needsGrounding(q), 'yes', `expected yes for: ${q}`);
  }
});

test('cross-deal money asks route to Ops even with an adjective between determiner and "deals"', () => {
  // The exact incident phrasing reached the user un-grounded: "all ACTIVE deals" broke the old
  // adjacency-only pattern, and "what's the TOTAL earnest" slipped past the earnest branch.
  for (const q of [
    "What's the total earnest money across all active deals?",
    'total earnest across all my active deals',
    'add up the earnest money across my active deals',
    'how much earnest is out across every deal right now?',
    "what's the combined price on my under-contract deals?",
    'which pending deals still have open contingencies?',
  ]) {
    assert.equal(needsGrounding(q), 'yes', `expected yes for: ${q}`);
  }
  // ...but the adjective tolerance must NOT swallow singular idioms into a needless delegation.
  for (const q of [
    "she's the real deal",
    'get me the best deal',
    'tell me the whole deal',
    "that's not the big deal here",
    'I loved the opening and closing',
  ]) {
    assert.equal(needsGrounding(q), 'no', `expected no (conversational idiom) for: ${q}`);
  }
});

test('a leading ack must not shield a data question from the gate', () => {
  for (const q of [
    'ok What/when did I sell the Martinezes',
    'thanks! who is the lender on the Johnson deal?',
    'cool, what am I closing this week?',
    'ok cool — who owns 456 Oak Avenue?',
  ]) {
    assert.equal(needsGrounding(q), 'yes', `expected yes for: ${q}`);
  }
  // ...while a message that IS just the ack (or ack + social) stays local.
  for (const q of ['ok', 'ok cool', 'thanks!!', 'yes', 'ok, what does escrow mean?']) {
    assert.equal(needsGrounding(q), 'no', `expected no for: ${q}`);
  }
});

test('terminology / math / social are answered locally (no forced delegation)', () => {
  for (const q of [
    'what does escrow mean?',
    'what is a contingency?',
    "explain AS-IS to me",
    'thanks!',
    'hey, how are you?',
    "what's the difference between earnest money and an option fee?",
  ]) {
    assert.equal(needsGrounding(q), 'no', `expected no for: ${q}`);
  }
});

test('an address flips even an otherwise-definitional message to grounded', () => {
  assert.equal(needsGrounding('what does the contract say about 900 Pine Street?'), 'yes');
});

test("a forced delegation keeps the draft's human holding opener, drops the fabricated tail", () => {
  // The Martinez incident, as bubbles: two genuine holding lines, then an invented result + re-aim.
  const draft = [
    'lemme check your records for martinez',
    'give me one sec',
    'pulled your inbox for martinez threads, nothing surfaced',
    'check a different spelling or do you have a property on record for them?',
  ].join('\n---\n');
  assert.equal(salvageHoldingText(draft), 'lemme check your records for martinez\n---\ngive me one sec');
});

test('salvage stops at the first bubble that asserts an outcome, even bubble one', () => {
  assert.equal(salvageHoldingText("checked everywhere, there's no martinez on file"), null);
  assert.equal(salvageHoldingText('you sold them 412 Elm back in March\n---\nchecking the exact date now'), null);
});

test('salvage is conservative: ungrounded figures, questions, and non-holding prose salvage nothing', () => {
  assert.equal(salvageHoldingText('they closed at $410,000'), null);
  assert.equal(salvageHoldingText('do you mean the martinez on elm?'), null);
  assert.equal(salvageHoldingText(null), null);
  assert.equal(salvageHoldingText(''), null);
});

test('salvage caps at three bubbles (the persona 1–3 holding range) and keeps the legacy wire format', () => {
  const draft = ['pulling that up for you', 'hang on', 'checking one more place', 'lemme look'].join('\n---\n');
  assert.equal(salvageHoldingText(draft), 'pulling that up for you\n---\nhang on\n---\nchecking one more place');
});

// ── The Fallfirm-override regression (2026-07-06): Convo's persona-compliant holding texts MUST
// survive the salvage, or the later-returning Fallfirm line replaces Maria's own words wholesale. ──

test("a figure the user themselves said is an echo, not a fabrication — the persona's own example survives", () => {
  // "pulling the comps on 412 Maple now" is literally the persona's 1-bubble example; the old
  // any-digit rule killed it and Fallfirm overrode the reply.
  assert.equal(
    salvageHoldingText('pulling the comps on 412 Maple now', 'pull comps on 412 Maple'),
    'pulling the comps on 412 Maple now',
  );
  // Ungrounded digits still break, even with a ground present.
  assert.equal(salvageHoldingText('pulling it now, ARV was 410000 last time', 'pull comps on 412 Maple'), null);
  // A $ amount is never a holding line, grounded or not.
  assert.equal(salvageHoldingText('grabbing the $410,000 file now', 'the $410,000 file'), null);
  // No ground supplied → the old conservative behavior (every figure breaks).
  assert.equal(salvageHoldingText('pulling the comps on 412 Maple now'), null);
});

test("the persona's 3-bubble holding example (ack opener + holding + sign-off beat) survives whole", () => {
  const draft = ["okay that's a real question", 'digging through the thread now', 'back in a bit 🙂'].join('\n---\n');
  assert.equal(salvageHoldingText(draft), draft);
});

test('reassurance idioms from the persona ("scanning", "hang tight", "almost there", "on it") are holding-like', () => {
  for (const line of ['scanning your inbox now', 'still on it, hang tight', 'almost there', 'on it, boss']) {
    assert.equal(salvageHoldingText(line), line, `expected to survive: ${line}`);
  }
});

test('an ack alone never salvages — it promises no look, so the voiced fallback takes over', () => {
  assert.equal(salvageHoldingText("okay that's a real question"), null);
  assert.equal(salvageHoldingText('oof, the martinez file again'), null);
});

test('a lowercase assertion cannot sneak in as an ack opener', () => {
  // Starts with no interjection → not ACK_LIKE → breaks; the fabricated claim never ships.
  assert.equal(salvageHoldingText('the owner is the delgado trust\n---\nchecking the exact spelling now'), null);
});

test('an ack opener followed by a real holding bubble survives (pleasantry no longer lost)', () => {
  const draft = ["you're welcome!", 'pulling comps on 55 Birch now'].join('\n---\n');
  assert.equal(salvageHoldingText(draft, 'pull comps on 55 Birch'), draft);
});
