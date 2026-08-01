// Run with: npm test   (TZ=UTC tsx --test)
// Thread-aware resolution of a tapped reply's target on the in-memory backend. The load-bearing case:
// a reply that iMessage collapses to the user's own thread ROOT resolves to that exchange (their
// message + Maria's answer bubbles), never silently to her latest sends. Plus the live-Linq fallback
// for a message that has aged out of the local index but still exists on Linq's servers.
process.env.TZ = 'UTC';
process.env.LINQ_API_TOKEN = 'test-token'; // set BEFORE linq/client.js binds API_TOKEN (loaded via the dynamic import below)

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { recordSentBubble } from '../db/repositories/sentMessages.js';
import { recordInboundMessage } from '../db/repositories/inboundMessages.js';
import { mem } from '../db/memory.js';
import type { ResolvedReply } from './replyResolution.js'; // type-only — does not load the module at import time

// Dynamic import so linq/client.js binds the token set above (a static import would hoist above it).
let resolveTappedReply: (messageId: string, chatId: string) => Promise<ResolvedReply>;
before(async () => { ({ resolveTappedReply } = await import('./replyResolution.js')); });

function clearAll(): void {
  mem.sentMessages.clear();
  mem.inboundMessages.clear();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;
function stubFetch(impl: () => Any) {
  const orig = globalThis.fetch;
  (globalThis as Any).fetch = async () => impl();
  return () => { globalThis.fetch = orig; };
}
const msgResp = (body: unknown): Any => ({ ok: true, status: 200, json: async () => body });
const notOk = (status = 404): Any => ({ ok: false, status, json: async () => ({}) });

// ── local resolution (no live fetch) ─────────────────────────────────────────

test('a tapped id that is one of Maria\'s bubbles → kind "maria" with its text', async () => {
  clearAll();
  await recordSentBubble('chat-a', 'bubble-1', 'the water heater is aging but still working');
  const restore = stubFetch(() => { throw new Error('local hit must not call the network'); });
  const r = await resolveTappedReply('bubble-1', 'chat-a');
  restore();
  assert.deepEqual(r, { kind: 'maria', text: 'the water heater is aging but still working' });
});

test('a tapped id that is the user\'s own thread root → kind "own-thread" with root + ordered answers', async () => {
  clearAll();
  await recordInboundMessage('chat-a', 'user-q', "What's the net to seller on Juniper?", '+15551234');
  await recordSentBubble('chat-a', 'a1', 'pulling payoff and commission now', 'user-q');
  await new Promise(res => setTimeout(res, 2));
  await recordSentBubble('chat-a', 'a2', 'net to seller on juniper is $439,650', 'user-q');
  const restore = stubFetch(() => { throw new Error('local hit must not call the network'); });
  const r = await resolveTappedReply('user-q', 'chat-a');
  restore();
  assert.equal(r.kind, 'own-thread');
  if (r.kind !== 'own-thread') return;
  assert.equal(r.rootText, "What's the net to seller on Juniper?");
  assert.equal(r.rootSenderHandle, '+15551234');
  assert.deepEqual(r.mariaBubbles, ['pulling payoff and commission now', 'net to seller on juniper is $439,650']);
  assert.equal(r.viaLiveFetch, undefined); // local hit, not live
});

test('own-thread with no recorded answer bubbles still resolves (mariaBubbles empty)', async () => {
  clearAll();
  await recordInboundMessage('chat-a', 'user-q', 'their earlier question');
  const restore = stubFetch(() => { throw new Error('local hit must not call the network'); });
  const r = await resolveTappedReply('user-q', 'chat-a');
  restore();
  assert.equal(r.kind, 'own-thread');
  if (r.kind !== 'own-thread') return;
  assert.deepEqual(r.mariaBubbles, []);
  assert.equal(r.rootSenderHandle, undefined);
});

test('a Maria bubble wins over an inbound entry with the SAME id (most specific target)', async () => {
  clearAll();
  await recordSentBubble('chat-a', 'dup', 'maria said this');
  await recordInboundMessage('chat-a', 'dup', 'user said this');
  const r = await resolveTappedReply('dup', 'chat-a');
  assert.deepEqual(r, { kind: 'maria', text: 'maria said this' });
});

// ── live Linq fallback (local double-miss) ───────────────────────────────────

test('aged-out reply to one of Maria\'s OWN bubbles → live-fetched kind "maria"', async () => {
  clearAll();
  const restore = stubFetch(() => msgResp({
    id: 'old-1', chat_id: 'chat-a', is_from_me: true,
    parts: [{ type: 'text', value: 'net to seller on juniper is $439,650' }],
    reply_to: null, created_at: '2026-07-01T10:00:00Z',
  }));
  const r = await resolveTappedReply('old-1', 'chat-a');
  restore();
  assert.equal(r.kind, 'maria');
  if (r.kind !== 'maria') return;
  assert.equal(r.text, 'net to seller on juniper is $439,650');
  assert.equal(r.viaLiveFetch, true);
  assert.equal(r.sentAtMs, Date.parse('2026-07-01T10:00:00Z'));
});

test('aged-out reply to the user\'s OWN old message → live-fetched kind "own-thread"', async () => {
  clearAll();
  const restore = stubFetch(() => msgResp({
    id: 'old-q', chat_id: 'chat-a', is_from_me: false, from_handle: { handle: '+15551234' },
    parts: [{ type: 'text', value: 'What did the inspection find at Juniper?' }],
    reply_to: null, created_at: '2026-07-01T09:00:00Z',
  }));
  const r = await resolveTappedReply('old-q', 'chat-a');
  restore();
  assert.equal(r.kind, 'own-thread');
  if (r.kind !== 'own-thread') return;
  assert.equal(r.rootText, 'What did the inspection find at Juniper?');
  assert.equal(r.rootSenderHandle, '+15551234');
  assert.equal(r.viaLiveFetch, true);
  assert.deepEqual(r.mariaBubbles, []); // pre-feature thread: no anchors recorded
});

test('a live-fetched message from a DIFFERENT chat is refused → unresolved (anti-injection)', async () => {
  clearAll();
  const restore = stubFetch(() => msgResp({
    id: 'x', chat_id: 'chat-OTHER', is_from_me: true,
    parts: [{ type: 'text', value: 'private text from another chat' }], created_at: '2026-07-01T10:00:00Z',
  }));
  const r = await resolveTappedReply('x', 'chat-a');
  restore();
  assert.deepEqual(r, { kind: 'unresolved' });
});

test('a truly gone message (Linq 404) → unresolved (honest fallback, never a silent latest-send miss)', async () => {
  clearAll();
  const restore = stubFetch(() => notOk(404));
  const r = await resolveTappedReply('ghost-id', 'chat-a');
  restore();
  assert.deepEqual(r, { kind: 'unresolved' });
});

test('a media-only aged-out bubble resolves with a placeholder, not empty text', async () => {
  clearAll();
  const restore = stubFetch(() => msgResp({
    id: 'img-1', chat_id: 'chat-a', is_from_me: true, parts: [{ type: 'media' }], created_at: '2026-07-01T10:00:00Z',
  }));
  const r = await resolveTappedReply('img-1', 'chat-a');
  restore();
  assert.equal(r.kind, 'maria');
  if (r.kind !== 'maria') return;
  assert.equal(r.text, '[a media attachment]');
});
