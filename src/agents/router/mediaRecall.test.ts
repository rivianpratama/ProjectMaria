import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mightReferencePriorMedia, rememberMedia, recallMedia, describeAge } from './mediaRecall.js';
import { emptyMedia, type IncomingMedia } from '../../webhook/types.js';

// Run on Windows via:  $env:TZ='UTC'; npx tsx --test src/agents/router/mediaRecall.test.ts
// getPreference/setPreference fall back to an in-memory store when Supabase isn't configured (tests),
// so the round-trip below runs without any DB. Unique handles per test avoid cross-test bleed.

test('mightReferencePriorMedia: explicit media references honor the full recall window', () => {
  for (const t of [
    'zoom into the top left corner',
    'what did the pdf say exactly',
    'read the 3rd line again',
    'can you look at that photo again',
    "what's in the background of the video",
    'reread the contract',
  ]) {
    assert.equal(mightReferencePriorMedia(t), 'explicit', `expected 'explicit' for: ${t}`);
  }
});

test('mightReferencePriorMedia: bare deictics are flagged as such (freshness-gated by the router)', () => {
  for (const t of ['what about it?', 'and that one', 'can you check this']) {
    assert.equal(mightReferencePriorMedia(t), 'deictic', `expected 'deictic' for: ${t}`);
  }
});

test('mightReferencePriorMedia: ignores ordinary text turns', () => {
  for (const t of [
    "what's the weather today",
    'call me Chief from now on',
    'schedule a reminder for friday at 9am',
  ]) {
    assert.equal(mightReferencePriorMedia(t), null, `expected null for: ${t}`);
  }
});

test('describeAge: human phrases at each scale', () => {
  assert.equal(describeAge(30_000), 'moments ago');
  assert.equal(describeAge(10 * 60_000), 'about 10 minutes ago');
  assert.equal(describeAge(3 * 3_600_000), 'about 3 hours ago');
  assert.equal(describeAge(26 * 3_600_000), 'about a day ago');
});

const img: IncomingMedia = { images: [{ url: 'https://cdn.linqapp.com/p.jpg', mimeType: 'image/jpeg' }], audio: [], video: [], docs: [] };

test('rememberMedia → recallMedia round-trips within the same chat', async () => {
  const handle = '+1555000aaaa';
  const chatId = 'chat-A';
  await rememberMedia(handle, chatId, img);
  const got = await recallMedia(handle, chatId);
  assert.ok(got, 'expected a recalled record');
  assert.deepEqual(got!.media.images, img.images);
  assert.equal(typeof got!.at, 'number');
});

test('recallMedia returns null for a different chat (scoped by chatId)', async () => {
  const handle = '+1555000bbbb';
  await rememberMedia(handle, 'chat-X', img);
  assert.equal(await recallMedia(handle, 'chat-Y'), null);
});

test('recallMedia returns null when nothing was stashed', async () => {
  assert.equal(await recallMedia('+1555000cccc', 'chat-Z'), null);
});

test('recallMedia returns null when the stashed bag has no media', async () => {
  const handle = '+1555000dddd';
  await rememberMedia(handle, 'chat-E', emptyMedia());
  assert.equal(await recallMedia(handle, 'chat-E'), null);
});
