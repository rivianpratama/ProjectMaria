// Run with: npm test   (TZ=UTC tsx --test)
// Sent-bubble reply resolution on the in-memory backend: a reply target resolves only
// inside the chat it arrived in — a message_id recorded for another chat must never
// inject that chat's text into this one's prompt (cross-chat isolation).
process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import { recordSentBubble, lookupSentBubble } from './sentMessages.js';
import { mem } from '../memory.js';

test('lookupSentBubble resolves within the same chat', async () => {
  mem.sentMessages.clear();
  await recordSentBubble('chat-a', 'msg-1', 'the maplewood comps are ready');
  assert.equal(await lookupSentBubble('msg-1', 'chat-a'), 'the maplewood comps are ready');
});

test('lookupSentBubble refuses a message_id recorded for a DIFFERENT chat', async () => {
  mem.sentMessages.clear();
  await recordSentBubble('chat-a', 'msg-1', 'private text from chat A');
  assert.equal(await lookupSentBubble('msg-1', 'chat-b'), null);
});

test('lookupSentBubble requires both ids', async () => {
  mem.sentMessages.clear();
  await recordSentBubble('chat-a', 'msg-1', 'text');
  assert.equal(await lookupSentBubble('', 'chat-a'), null);
  assert.equal(await lookupSentBubble('msg-1', ''), null);
});
