import test from 'node:test';
import assert from 'node:assert/strict';
import { fallfirmFloor, holdingFloor, effectLabelFloor, STILL_ON_IT, GMAIL_CONNECT_PROMPT, LONG_WAIT_HEARTBEAT } from './floor.js';

// The floor is the last-resort copy when even Fallfirm's model call fails — it must always return a
// non-empty, in-character line per outcome kind, and carry the one fidelity-critical datum (the URL).

test('floor returns a non-empty line for every outcome kind', () => {
  for (const kind of ['confirmed', 'failed', 'needs_auth', 'nothing_found'] as const) {
    const line = fallfirmFloor({ kind, summary: 'x' });
    assert.ok(line && line.trim().length > 0, `empty floor for ${kind}`);
  }
});

test('needs_auth floor relays the consent URL verbatim, on its own line', () => {
  const url = 'https://accounts.google.com/o/oauth2/v2/auth?client_id=abc';
  const line = fallfirmFloor({ kind: 'needs_auth', summary: 'needs gmail', consentUrl: url });
  assert.ok(line.includes(url), 'consent URL must survive into the floor');
});

test('confirmed floor appends facts when present', () => {
  const line = fallfirmFloor({ kind: 'confirmed', summary: 'set', facts: 'friday 9am' });
  assert.ok(line.includes('friday 9am'));
});

test('needs_auth without a URL never emits a broken tap-to-connect line', () => {
  const line = fallfirmFloor({ kind: 'needs_auth', summary: 'needs gmail' });
  assert.ok(!/tap to connect/i.test(line), 'should not promise a link it does not have');
  assert.ok(line.trim().length > 0);
});

test('instant floors are non-empty and holdingFloor covers a known + unknown kind', () => {
  assert.ok(holdingFloor('dealmachine').length > 0);
  assert.equal(holdingFloor('general'), 'on it, give me a sec'); // default
  assert.ok(STILL_ON_IT && GMAIL_CONNECT_PROMPT && LONG_WAIT_HEARTBEAT);
  assert.equal(effectLabelFloor('Confetti'), 'Confetti!');
});
