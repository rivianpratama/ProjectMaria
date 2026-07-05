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

test('salvage is conservative: figures, questions, and non-holding prose salvage nothing', () => {
  assert.equal(salvageHoldingText('they closed at $410,000'), null);
  assert.equal(salvageHoldingText('do you mean the martinez on elm?'), null);
  assert.equal(salvageHoldingText(null), null);
  assert.equal(salvageHoldingText(''), null);
});

test('salvage caps at two bubbles and keeps the legacy wire format', () => {
  const draft = ['pulling that up for you', 'hang on', 'checking one more place', 'lemme look'].join('\n---\n');
  assert.equal(salvageHoldingText(draft), 'pulling that up for you\n---\nhang on');
});
