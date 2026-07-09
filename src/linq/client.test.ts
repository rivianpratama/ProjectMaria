process.env.TZ = 'UTC';
process.env.LINQ_API_TOKEN = 'test-token'; // must be set BEFORE client.js binds its module-level const

import { test, before } from 'node:test';
import assert from 'node:assert/strict';

// The token is set above, at module top — that runs during module evaluation, before any hook/test
// callback. We then load client.js in a `before` hook (a dynamic import, so it binds the token that's
// already set — a static hoisted import would capture it too early, and top-level await isn't
// available under tsx's CJS transform). Run on Windows via:  $env:TZ='UTC'; npx tsx --test src/linq/client.test.ts
let getFreshAttachmentUrl: (attachmentId: string) => Promise<string | null>;
before(async () => { ({ getFreshAttachmentUrl } = await import('./client.js')); });

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

function stubFetch(impl: () => unknown) {
  const orig = globalThis.fetch;
  (globalThis as Any).fetch = async () => impl();
  return () => { globalThis.fetch = orig; };
}
const jsonResp = (body: unknown): Any => ({ ok: true, status: 200, json: async () => body, text: async () => '' });

test('reads a top-level {url}', async () => {
  const restore = stubFetch(() => jsonResp({ url: 'https://cdn.linqapp.com/fresh.jpg' }));
  const url = await getFreshAttachmentUrl('att1');
  restore();
  assert.equal(url, 'https://cdn.linqapp.com/fresh.jpg');
});

test('reads a nested {attachment:{url}}', async () => {
  const restore = stubFetch(() => jsonResp({ attachment: { url: 'https://cdn.linqapp.com/a.jpg' } }));
  assert.equal(await getFreshAttachmentUrl('att1'), 'https://cdn.linqapp.com/a.jpg');
  restore();
});

test('reads a nested {data:{url}}', async () => {
  const restore = stubFetch(() => jsonResp({ data: { url: 'https://cdn.linqapp.com/d.jpg' } }));
  assert.equal(await getFreshAttachmentUrl('att1'), 'https://cdn.linqapp.com/d.jpg');
  restore();
});

test('reads a {signed_url}', async () => {
  const restore = stubFetch(() => jsonResp({ signed_url: 'https://cdn.linqapp.com/s.jpg' }));
  assert.equal(await getFreshAttachmentUrl('att1'), 'https://cdn.linqapp.com/s.jpg');
  restore();
});

test('an unrecognized shape → null', async () => {
  const restore = stubFetch(() => jsonResp({ foo: 'bar' }));
  assert.equal(await getFreshAttachmentUrl('att1'), null);
  restore();
});

test('a non-http value in a known field is rejected → null', async () => {
  const restore = stubFetch(() => jsonResp({ url: '/relative/path' }));
  assert.equal(await getFreshAttachmentUrl('att1'), null);
  restore();
});

test('a non-OK response → null', async () => {
  const restore = stubFetch(() => ({ ok: false, status: 404, json: async () => ({}), text: async () => 'not found' }));
  assert.equal(await getFreshAttachmentUrl('att1'), null);
  restore();
});

test('a thrown fetch → null (never throws)', async () => {
  const restore = stubFetch(() => { throw new Error('network down'); });
  assert.equal(await getFreshAttachmentUrl('att1'), null);
  restore();
});
