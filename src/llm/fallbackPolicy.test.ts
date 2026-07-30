import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shouldFallback, isNonFallbackable } from './fallbackPolicy.js';

function withStatus(status: number): Error {
  const err = new Error(`http ${status}`) as Error & { status: number };
  err.status = status;
  return err;
}

test('5xx and 429 fall back (transient provider trouble)', () => {
  assert.equal(shouldFallback(withStatus(500)), true);
  assert.equal(shouldFallback(withStatus(503)), true);
  assert.equal(shouldFallback(withStatus(529)), true);
  assert.equal(shouldFallback(withStatus(429)), true);
});

test('other 4xx fail loud (auth/validation errors re-fire identically on the other lane)', () => {
  assert.equal(shouldFallback(withStatus(400)), false);
  assert.equal(shouldFallback(withStatus(401)), false);
  assert.equal(shouldFallback(withStatus(403)), false);
  assert.equal(shouldFallback(withStatus(404)), false);
  assert.equal(shouldFallback(withStatus(413)), false);
});

test('statusless network errors fall back (the length-starved salvage path depends on this)', () => {
  assert.equal(shouldFallback(new Error('ECONNRESET')), true);
  assert.equal(shouldFallback(new Error('openrouter length-starved: model=x max_tokens=64000 spent the completion budget (likely on reasoning) with no content')), true);
});

test('the Anthropic non-streaming SDK guard NEVER falls back (deterministic config error)', () => {
  // Verbatim SDK 0.39 message — statusless, thrown client-side before any request is sent. Falling
  // back here is how 100% of Ops traffic silently rerouted to a different-billing model family.
  const guard = new Error(
    'Streaming is strongly recommended for operations that may take longer than 10 minutes. ' +
    'See https://github.com/anthropics/anthropic-sdk-python#streaming-responses for more details',
  );
  assert.equal(shouldFallback(guard), false);
});

test('aborted requests never fall back (a cancelled call must not bill twice)', () => {
  const abort = new Error('The user aborted a request.');
  abort.name = 'AbortError';
  assert.equal(shouldFallback(abort), false);
  const sdkAbort = new Error('Request was aborted.');
  sdkAbort.name = 'APIUserAbortError';
  assert.equal(shouldFallback(sdkAbort), false);
});

test("Anthropic's APIUserAbortError is caught even though it never sets .name", () => {
  // Mirrors @anthropic-ai/sdk 0.39: class APIUserAbortError extends APIError with message
  // 'Request was aborted.' and NO this.name assignment — runtime name stays 'Error'.
  class APIError extends Error {}
  class APIUserAbortError extends APIError {
    constructor() { super('Request was aborted.'); }
  }
  const err = new APIUserAbortError();
  assert.equal(err.name, 'Error', 'precondition: the SDK error really does read as a generic Error');
  assert.equal(shouldFallback(err), false);
});

test('nonFallbackable-marked errors fail loud (budget guards)', () => {
  const err = new Error('daily ops token budget exhausted') as Error & { nonFallbackable: boolean };
  err.nonFallbackable = true;
  assert.equal(isNonFallbackable(err), true);
  assert.equal(shouldFallback(err), false);
});

test('non-Error values do not crash the policy', () => {
  assert.equal(shouldFallback('boom'), true);
  assert.equal(shouldFallback(undefined), true);
  assert.equal(shouldFallback({ status: 500 }), true);
  assert.equal(shouldFallback({ status: 400 }), false);
});
