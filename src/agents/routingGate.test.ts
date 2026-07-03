import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needsGrounding } from './routingGate.js';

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
  ]) {
    assert.equal(needsGrounding(q), 'yes', `expected yes for: ${q}`);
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
