// annotateReply folds a tapped-reply quote INTO the user message text, so the reply context
// persists in stored history and the API messages array — not just the current turn's system
// prompt. (The API rejects unknown fields on content blocks, hence inline annotation.)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { annotateReply } from './shared.js';

test('no repliedToText → text passes through untouched', () => {
  assert.equal(annotateReply('how old'), 'how old');
  assert.equal(annotateReply('how old', undefined), 'how old');
});

test('prepends the quoted bubble as an inline annotation', () => {
  const out = annotateReply('how old', 'water heater is aging but still working');
  assert.equal(out, '[replying to your earlier text: "water heater is aging but still working"]\nhow old');
});

test('long quoted bubbles are truncated at 200 chars with an ellipsis', () => {
  const long = 'x'.repeat(250);
  const out = annotateReply('ok', long);
  assert.ok(out.includes(`"${'x'.repeat(200)}…"`));
  assert.ok(!out.includes('x'.repeat(201)));
});
