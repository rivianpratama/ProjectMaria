// Regression coverage for the "composer-paraphrase" double-say fix in processConvoResult.
//
// Bug: when the model wrote SUBSTANTIVE answer content AND called delegate_to_ops in the same
// envelope, processConvoResult shipped the full text (SEND #1) and promoted it wholesale to
// delegatedTask.holdingText; the composer then re-answered the same facts from the real Ops result,
// and stripEchoedHolding only cuts a VERBATIM echo — so the paraphrase survived and the user heard
// the fact twice. The tail was also un-grounded (Convo is single-shot). Fix: when the MODEL builds
// the task, salvage only the safe holding-style opener (salvageHoldingText) as the shipped text and
// holdingText, discarding the un-grounded substantive tail — mirroring the routing-gate salvage.
//
// Exercised end-to-end against the in-memory DB backend (no Supabase creds), with voiceInstant
// degrading to its static floor when the LLM call fails — so processConvoResult runs for real.

process.env.DATA_BACKEND = 'memory';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { processConvoResult, type ChatContext } from './shared.js';
import type { LlmResult, LlmToolCall } from '../../llm/types.js';

// Build an LlmResult the way callConvoLLM hands one to processConvoResult: `text` is the JSON bubble
// envelope (parseReply bridges it to legacy `\n---\n` wire text) and `toolCalls` are the parsed calls.
function makeResult(bubbles: string[], toolCalls: LlmToolCall[], confidence = 85): LlmResult {
  const envelope = {
    confidence_level: confidence,
    tool_calls: toolCalls.length ? toolCalls.map(c => ({ name: c.name, args: c.input })) : null,
    bubbles: bubbles.map(text => ({ text, re: null })),
  };
  return {
    text: JSON.stringify(envelope),
    toolCalls,
    stopReason: 'end_turn',
    provider: 'anthropic',
    model: 'test',
  };
}

function delegate(request: string, address?: string): LlmToolCall {
  return { name: 'delegate_to_ops', input: { kind: 'dealmachine', request, address: address ?? null, meta_prompt: null, deal_ref: null } };
}

function ctx(): ChatContext {
  const handle = `+1555${Math.floor(Math.random() * 9000000 + 1000000)}`;
  return { isGroupChat: false, participantNames: [], chatName: null, senderHandle: handle };
}

const baseArgs = () => {
  const chatContext = ctx();
  return {
    chatId: randomUUID(),
    handle: chatContext.senderHandle!,
    chatContext,
    history: [],
    imageUrls: [] as string[],
  };
};

test('substantive answer + delegate: shipped text drops the un-grounded claim; holdingText equals it', async () => {
  const a = baseArgs();
  // The exact bug shape: a genuine holding opener, then an un-grounded owner assertion. The opener
  // is digit-free so salvage keeps it verbatim (salvageHoldingText rejects any bubble with a figure).
  const res = makeResult(
    ["pulling the owner up now", "owner's the Hendersons"],
    [delegate('owner of 412 Maple', '412 Maple')],
  );
  const out = await processConvoResult({ ...a, res, textToSend: "who owns 412 Maple?" });

  assert.ok(out.delegatedTask, 'a task was delegated');
  assert.ok(out.text, 'the turn is never silent');
  // The un-grounded substantive claim never ships.
  assert.doesNotMatch(out.text!, /henderson/i, 'the un-grounded owner claim was dropped');
  // Only the safe holding opener survives.
  assert.match(out.text!, /pulling the owner up now/i);
  // holdingText (the composer's "never retype" anchor + stripEchoedHolding key) equals the shipped
  // text (tag-free; there are no [[re:N]] tags here so they match verbatim).
  assert.equal(out.delegatedTask!.holdingText, out.text);
});

test('pure holding text + delegate: shipped unchanged (whole draft salvages)', async () => {
  const a = baseArgs();
  const res = makeResult(
    ["lemme check", "one sec"],
    [delegate('inspection deadline on 900 Pine')],
  );
  const out = await processConvoResult({ ...a, res, textToSend: "what's my inspection deadline on 900 Pine?" });

  assert.ok(out.delegatedTask);
  assert.equal(out.text, 'lemme check\n---\none sec', 'a pure-holding reply ships unchanged');
  assert.equal(out.delegatedTask!.holdingText, 'lemme check\n---\none sec');
});

test('delegate with NO safe opener: voiceInstant holding path still produces text', async () => {
  const a = baseArgs();
  // A substantive-only draft (no holding-shaped bubble) salvages nothing → salvage yields null →
  // the !textResponse voiceInstant holding line must still fire.
  const res = makeResult(
    ["owner's the Hendersons and the ARV is $410,000"],
    [delegate('owner and ARV of 412 Maple', '412 Maple')],
  );
  const out = await processConvoResult({ ...a, res, textToSend: "who owns 412 Maple and what's the ARV?" });

  assert.ok(out.delegatedTask);
  assert.ok(out.text && out.text.trim().length > 0, 'voiceInstant holding line filled the gap');
  assert.doesNotMatch(out.text!, /henderson|410,000/i, 'the un-grounded draft did not leak through');
  // holdingText tracks whatever actually shipped (the voiced holding line).
  assert.equal(out.delegatedTask!.holdingText, out.text);
});

test('delegate with EMPTY bubbles: voiceInstant holding path produces text', async () => {
  const a = baseArgs();
  const res = makeResult([], [delegate('comps on 55 Birch')]);
  const out = await processConvoResult({ ...a, res, textToSend: 'pull comps on 55 Birch' });

  assert.ok(out.delegatedTask);
  assert.ok(out.text && out.text.trim().length > 0, 'never silent on a bare delegation');
  assert.equal(out.delegatedTask!.holdingText, out.text);
});

test('multi-intent (pleasantry + delegate): non-holding pleasantry is dropped, no data leaks', async () => {
  const a = baseArgs();
  // "you're welcome!" is not holding-shaped, so salvage stops before it → the pleasantry is lost
  // (documented tradeoff) and the voiced holding line takes over. The point is no un-grounded claim.
  const res = makeResult(
    ["you're welcome!", "pulling comps on 55 Birch now"],
    [delegate('comps on 55 Birch')],
  );
  const out = await processConvoResult({ ...a, res, textToSend: 'thanks, also pull comps on 55 Birch' });

  assert.ok(out.delegatedTask);
  assert.ok(out.text && out.text.trim().length > 0);
  // The holding-shaped second bubble is safe to keep; a leading non-holding bubble ends salvage, so
  // the whole draft is discarded and voiceInstant fills in. Either way, no fabricated data ships.
  assert.equal(out.delegatedTask!.holdingText, out.text);
});
