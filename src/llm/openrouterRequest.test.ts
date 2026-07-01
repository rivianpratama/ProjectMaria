import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOpenRouterParams, toOpenRouterContent, hasDocument } from './openrouterRequest.js';
import type { LlmRequest } from './types.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any;

test('PDF/document block becomes an OpenRouter file part with a base64 data URL (not dropped)', () => {
  const parts = toOpenRouterContent([{ type: 'document', mediaType: 'application/pdf', data: 'QUJD' }]) as Any[];
  assert.equal(parts[0].type, 'file');
  assert.equal(parts[0].file.file_data, 'data:application/pdf;base64,QUJD');
  assert.equal(parts[0].file.filename, 'document.pdf');
});

test('image block maps to an image_url part', () => {
  const parts = toOpenRouterContent([{ type: 'image', url: 'https://x/y.png' }]) as Any[];
  assert.equal(parts[0].type, 'image_url');
  assert.equal(parts[0].image_url.url, 'https://x/y.png');
});

test('a plain string content is passed through untouched', () => {
  assert.equal(toOpenRouterContent('hello'), 'hello');
});

test('enableWebSearch adds the openrouter:web_search server tool alongside function tools', () => {
  const req: LlmRequest = {
    role: 'ops',
    messages: [{ role: 'user', content: 'research this' }],
    tools: [{ name: 'foo', description: 'd', inputSchema: { type: 'object' } }],
    enableWebSearch: true,
  };
  const types = (buildOpenRouterParams(req).tools ?? []).map((t: Any) => t.type);
  assert.ok(types.includes('function'), 'keeps the function tool');
  assert.ok(types.includes('openrouter:web_search'), 'adds the server-side web_search tool');
});

test('web_search tool is omitted when enableWebSearch is not set', () => {
  const req: LlmRequest = { role: 'ops', messages: [{ role: 'user', content: 'hi' }] };
  const tools = buildOpenRouterParams(req).tools ?? [];
  assert.ok(!tools.some((t: Any) => t.type === 'openrouter:web_search'));
});

test('file-parser plugin attaches only when a PDF is present', () => {
  const withDoc: LlmRequest = { role: 'ops', messages: [{ role: 'user', content: [{ type: 'document', mediaType: 'application/pdf', data: 'QQ' }] }] };
  const noDoc: LlmRequest = { role: 'ops', messages: [{ role: 'user', content: 'plain text' }] };

  assert.equal(hasDocument(withDoc), true);
  assert.equal(hasDocument(noDoc), false);

  const plugins = buildOpenRouterParams(withDoc).plugins as Any[];
  assert.equal(plugins[0].id, 'file-parser');
  assert.equal(plugins[0].pdf.engine, 'cloudflare-ai'); // free default
  assert.equal(buildOpenRouterParams(noDoc).plugins, undefined);
});

test('system prompt becomes a leading system message', () => {
  const req: LlmRequest = { role: 'convo', system: 'you are maria', messages: [{ role: 'user', content: 'hi' }] };
  const msgs = buildOpenRouterParams(req).messages as Any[];
  assert.equal(msgs[0].role, 'system');
  assert.equal(msgs[0].content, 'you are maria');
  assert.equal(msgs[1].role, 'user');
});

test('model + max_tokens default from the role tables; modelOverride wins', () => {
  const base = buildOpenRouterParams({ role: 'judge', messages: [{ role: 'user', content: 'x' }] });
  assert.equal(typeof base.model, 'string');
  assert.ok((base.max_tokens ?? 0) > 0);

  const overridden = buildOpenRouterParams({ role: 'judge', modelOverride: 'openai/gpt-4o', messages: [{ role: 'user', content: 'x' }] });
  assert.equal(overridden.model, 'openai/gpt-4o');
});
