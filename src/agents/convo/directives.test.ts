// Coverage for update_directives END-STATE semantics (the person-who-remembers rule): a
// correction targeting nothing stored resolves silently (the asked-for state already holds),
// an update with no old rule becomes an add, and only a genuinely ambiguous ask earns a voiced
// question — phrased about behavior, never storage. Regression for the "nothing saved yet,
// what kind of preferences are you looking to set?" mechanism leak.
// Runs against the in-memory backend; validateDirective's LLM leg fails open (regex already
// passed), and voiced outcomes degrade to the Fallfirm floor — both deterministic here.

process.env.DATA_BACKEND = 'memory';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { processConvoResult, type ChatContext } from './shared.js';
import { emptyMedia } from '../../webhook/types.js';
import { __resetOpsCoordination } from '../../state/opsCoordination.js';
import { listMediumActive } from '../../db/repositories/memoryMedium.js';
import type { LlmResult, LlmToolCall } from '../../llm/types.js';

function makeResult(bubbles: string[], toolCalls: LlmToolCall[]): LlmResult {
  const envelope = {
    confidence_level: 85,
    tool_calls: toolCalls.length ? toolCalls.map(c => ({ name: c.name, args: c.input })) : null,
    bubbles: bubbles.map(text => ({ text, re: null })),
  };
  return { text: JSON.stringify(envelope), toolCalls, stopReason: 'end_turn', provider: 'anthropic', model: 'test' };
}

function directives(op: 'add' | 'update' | 'remove', opts: { text?: string; match?: string } = {}): LlmToolCall {
  return { name: 'update_directives', input: { op, text: opts.text ?? null, match: opts.match ?? null } };
}

function ctx(): ChatContext {
  const handle = `+1555${Math.floor(Math.random() * 9000000 + 1000000)}`;
  return { isGroupChat: false, participantNames: [], chatName: null, senderHandle: handle };
}

const baseArgs = () => {
  const chatContext = ctx();
  return { chatId: randomUUID(), handle: chatContext.senderHandle!, chatContext, history: [], media: emptyMedia() };
};

test('remove targeting nothing stored is a CLEAN success — no voiced outcome, no mechanism talk', async () => {
  __resetOpsCoordination();
  const a = baseArgs();
  // The transcript failure mode: "stop calling me bro" → model tries remove, nothing stored.
  const res = makeResult(['got it, no more bro'], [directives('remove', { match: 'bro' })]);
  const out = await processConvoResult({ ...a, res, textToSend: 'stop calling me bro' });

  // The model's own affirmation IS the whole reply — nothing appended by an outcome voicer.
  assert.equal(out.text, 'got it, no more bro');
});

test('update with no old rule becomes an ADD — the new behavior lands, still a clean reply', async () => {
  __resetOpsCoordination();
  const a = baseArgs();
  const res = makeResult(['done, short and sweet from now on'], [directives('update', { match: 'reply length', text: 'keep replies to two bubbles max' })]);
  const out = await processConvoResult({ ...a, res, textToSend: 'shorter replies please' });

  assert.equal(out.text, 'done, short and sweet from now on');
  const stored = await listMediumActive(a.handle, ['directive']);
  assert.deepEqual(stored.map(d => d.body), ['keep replies to two bubbles max']);
});

test('a genuinely ambiguous remove voices a question and retracts NOTHING', async () => {
  __resetOpsCoordination();
  const a = baseArgs();
  // Two stored rules both mention email — "drop my email preference" is genuinely ambiguous.
  await processConvoResult({ ...a, res: makeResult(['noted'], [directives('add', { text: 'always flag email from my broker' })]), textToSend: 'x' });
  await processConvoResult({ ...a, res: makeResult(['noted'], [directives('add', { text: 'ignore zillow email leads' })]), textToSend: 'y' });

  const res = makeResult(['sure'], [directives('remove', { match: 'email' })]);
  const out = await processConvoResult({ ...a, res, textToSend: 'drop my email preference' });

  assert.notEqual(out.text, 'sure', 'a clarifying beat was appended');
  const stillActive = await listMediumActive(a.handle, ['directive']);
  assert.equal(stillActive.length, 2, 'nothing was retracted on an ambiguous ask');
});

test('no outcome brief carries storage vocabulary for the voicer to pick up', async () => {
  __resetOpsCoordination();
  const a = baseArgs();
  await processConvoResult({ ...a, res: makeResult(['noted'], [directives('add', { text: 'always flag email from my broker' })]), textToSend: 'x' });
  await processConvoResult({ ...a, res: makeResult(['noted'], [directives('add', { text: 'ignore zillow email leads' })]), textToSend: 'y' });

  const res = makeResult(['sure'], [directives('remove', { match: 'email' })]);
  const out = await processConvoResult({ ...a, res, textToSend: 'drop my email preference' });

  // The floor/voiced text must never surface storage language (the regression this guards).
  for (const banned of ['saved', 'save ', 'settings', 'set a preference', 'nothing saved']) {
    assert.ok(!out.text!.toLowerCase().includes(banned), `voiced text leaked "${banned}": ${out.text}`);
  }
});
