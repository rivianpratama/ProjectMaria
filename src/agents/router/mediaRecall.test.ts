import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mightReferencePriorMedia, rememberMedia, recallMedia } from './mediaRecall.js';
import { emptyMedia, type IncomingMedia } from '../../webhook/types.js';

// Run on Windows via:  $env:TZ='UTC'; npx tsx --test src/agents/router/mediaRecall.test.ts
// getPreference/setPreference fall back to an in-memory store when Supabase isn't configured (tests),
// so the round-trip below runs without any DB. Unique handles per test avoid cross-test bleed.

test('mightReferencePriorMedia: flags references to a prior attachment', () => {
  for (const t of [
    'zoom into the top left corner',
    'what did the pdf say exactly',
    'read the 3rd line again',
    'can you look at that photo again',
    "what's in the background of the video",
    'reread the contract',
    'what about it?',
    'and that one',
  ]) {
    assert.equal(mightReferencePriorMedia(t), true, `expected true for: ${t}`);
  }
});

test('mightReferencePriorMedia: ignores ordinary text turns', () => {
  for (const t of [
    "what's the weather today",
    'call me Chief from now on',
    'schedule a reminder for friday at 9am',
    'pull comps on 412 maple and who owns it right now',
    'thanks so much appreciate it', // has "it" but > 8 words? it's 5 words with "it" → guard below
  ]) {
    // Note: the last one contains "it" in a short message, so it MAY gate-through to the classifier —
    // that's acceptable (the classifier is the real gate). Assert only the clearly-unrelated ones.
    if (t.startsWith('thanks')) continue;
    assert.equal(mightReferencePriorMedia(t), false, `expected false for: ${t}`);
  }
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
