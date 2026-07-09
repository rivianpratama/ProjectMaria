import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMediaContent, cannotOpenSummary, describeLost, isMediaRejection, CANNOT_OPEN,
} from './client.js';
import type { VerifiedFetch } from './fetchMedia.js';
import type { FetchedMedia } from '../../llm/inlineMedia.js';
import type { ExtractedMedia, IncomingMedia } from '../../webhook/types.js';
import type { MmTask } from '../types.js';

// Run on Windows via:  $env:TZ='UTC'; npx tsx --test src/agents/mm/client.test.ts

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

const empty: IncomingMedia = { images: [], video: [], audio: [], docs: [] };
const task = (media: Partial<IncomingMedia>): MmTask =>
  ({ id: 't1', chatId: 'c1', agentHandle: 'h', kind: 'media_read', request: 'what is this', media: { ...empty, ...media }, createdAt: 0 });
const fm = (mime = 'image/jpeg'): FetchedMedia => ({ base64: 'QUJD', mime, bytes: 3 });

test('buildMediaContent inlines every kind to base64, in order, with no losses', async () => {
  const media: Partial<IncomingMedia> = {
    images: [{ url: 'https://cdn/i.jpg', mimeType: 'image/jpeg' }],
    video: [{ url: 'https://cdn/v.mp4', mimeType: 'video/mp4' }],
    audio: [{ url: 'https://cdn/a.m4a', mimeType: 'audio/mp4' }],
    docs: [{ url: 'https://cdn/d.pdf', mimeType: 'application/pdf' }],
  };
  const fetch = async (m: ExtractedMedia): Promise<VerifiedFetch> => ({ ok: true, media: fm(m.mimeType) });
  const { content, lost } = await buildMediaContent(task(media), fetch);

  assert.equal(lost.length, 0);
  assert.deepEqual(content.map(b => b.type), ['image', 'video', 'audio', 'document']); // canonical order
  const img = content[0] as Any;
  assert.equal(img.url, 'data:image/jpeg;base64,QUJD'); // image is now a data: URL (boundary inliner no-ops)
  const vid = content[1] as Any;
  assert.equal(vid.data, 'QUJD'); assert.equal(vid.url, undefined);
  const aud = content[2] as Any;
  assert.equal(aud.data, 'QUJD'); assert.equal(aud.format, 'm4a'); // audio/mp4 → m4a
  const doc = content[3] as Any;
  assert.equal(doc.data, 'QUJD'); assert.equal(doc.mediaType, 'application/pdf');
});

test('a file that cannot be loaded lands in `lost` (never silently dropped); the rest still render', async () => {
  const media: Partial<IncomingMedia> = {
    images: [{ url: 'https://cdn/i.jpg', mimeType: 'image/jpeg' }],
    docs: [{ url: 'https://cdn/d.pdf', mimeType: 'application/pdf', filename: 'Inspection.pdf' }],
  };
  const fetch = async (m: ExtractedMedia): Promise<VerifiedFetch> =>
    m.mimeType.startsWith('image/') ? { ok: true, media: fm() } : { ok: false, reason: 'expired' };
  const { content, lost } = await buildMediaContent(task(media), fetch);

  assert.equal(content.length, 1);
  assert.equal(content[0].type, 'image');
  assert.deepEqual(lost, [{ kind: 'document', filename: 'Inspection.pdf', reason: 'expired' }]);
});

test('every file failing → empty content + a complete lost list', async () => {
  const media: Partial<IncomingMedia> = { images: [{ url: 'u', mimeType: 'image/png' }] };
  const fetch = async (): Promise<VerifiedFetch> => ({ ok: false, reason: 'unfetchable' });
  const { content, lost } = await buildMediaContent(task(media), fetch);

  assert.equal(content.length, 0);
  assert.deepEqual(lost, [{ kind: 'photo', filename: undefined, reason: 'unfetchable' }]);
});

test('cannotOpenSummary keeps the CANNOT_OPEN prefix and names the reason', () => {
  assert.equal(cannotOpenSummary([{ kind: 'photo', reason: 'expired' }]), 'could not open the attachment (the link expired)');
  assert.ok(cannotOpenSummary([{ kind: 'document', reason: 'oversize' }]).startsWith(CANNOT_OPEN));
});

test('cannotOpenSummary joins DISTINCT reasons for mixed losses', () => {
  const s = cannotOpenSummary([{ kind: 'photo', reason: 'expired' }, { kind: 'document', reason: 'oversize' }, { kind: 'photo', reason: 'expired' }]);
  assert.equal(s, 'could not open the attachment (the link expired; the file is too large to open)');
});

test('describeLost groups by kind, names a lone file, and pluralizes', () => {
  assert.equal(describeLost([{ kind: 'document', filename: 'A.pdf', reason: 'expired' }]), "the document 'A.pdf'");
  assert.equal(describeLost([{ kind: 'photo', reason: 'expired' }, { kind: 'photo', reason: 'expired' }]), '2 photos');
  assert.equal(describeLost([{ kind: 'photo', reason: 'expired' }, { kind: 'document', reason: 'oversize' }]), 'a photo + a document');
});

test('isMediaRejection: only a 400/422 payload rejection — not auth, not-found, rate-limit, or context-length', () => {
  assert.equal(isMediaRejection({ status: 400, message: 'invalid image data' }), true);
  assert.equal(isMediaRejection({ status: 422 }), true);
  // context-length 400 is NOT a bad file — resending the same bytes can't fix it
  assert.equal(isMediaRejection({ status: 400, message: "This model's maximum context length is 128000 tokens" }), false);
  assert.equal(isMediaRejection({ status: 401 }), false); // bad/expired key — not the file's fault
  assert.equal(isMediaRejection({ status: 403 }), false);
  assert.equal(isMediaRejection({ status: 404 }), false);
  assert.equal(isMediaRejection({ status: 429 }), false);
  assert.equal(isMediaRejection({ status: 500 }), false);
  assert.equal(isMediaRejection(new Error('x')), false);
  assert.equal(isMediaRejection(undefined), false);
});
