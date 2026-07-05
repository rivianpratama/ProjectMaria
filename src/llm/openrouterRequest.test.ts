import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildOpenRouterParams, toOpenRouterContent, hasDocument, hasNativeMedia } from './openrouterRequest.js';
import { MODELS, MAX_TOKENS } from './models.js';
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

test('an inlined audio block maps to an input_audio part (base64 data + format)', () => {
  const parts = toOpenRouterContent([{ type: 'audio', mimeType: 'audio/mp4', data: 'QUJD', format: 'm4a' }]) as Any[];
  assert.equal(parts[0].type, 'input_audio');
  assert.equal(parts[0].input_audio.data, 'QUJD');
  assert.equal(parts[0].input_audio.format, 'm4a');
});

test('an inlined video block maps to a video_url part with a base64 data URL', () => {
  const parts = toOpenRouterContent([{ type: 'video', mimeType: 'video/mp4', data: 'VklE' }]) as Any[];
  assert.equal(parts[0].type, 'video_url');
  assert.equal(parts[0].video_url.url, 'data:video/mp4;base64,VklE');
});

test('an un-inlined audio/video block (no data) is dropped rather than emitting a partial part', () => {
  const parts = toOpenRouterContent([
    { type: 'audio', mimeType: 'audio/mp4' },
    { type: 'video', mimeType: 'video/mp4' },
    { type: 'text', text: 'still here' },
  ]) as Any[];
  assert.equal(parts.length, 1);
  assert.equal(parts[0].type, 'text');
});

test('hasNativeMedia is true for audio/video, false for image/text/document', () => {
  const mk = (block: Any): LlmRequest => ({ role: 'convo_mm', messages: [{ role: 'user', content: [block] }] });
  assert.equal(hasNativeMedia(mk({ type: 'audio', mimeType: 'audio/mp4', data: 'x' })), true);
  assert.equal(hasNativeMedia(mk({ type: 'video', mimeType: 'video/mp4', data: 'x' })), true);
  assert.equal(hasNativeMedia(mk({ type: 'image', url: 'u' })), false);
  assert.equal(hasNativeMedia(mk({ type: 'document', mediaType: 'application/pdf', data: 'x' })), false);
  assert.equal(hasNativeMedia({ role: 'convo_mm', messages: [{ role: 'user', content: 'plain' }] }), false);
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

test('convo_mm role resolves to its OpenRouter model + max_tokens from the role tables', () => {
  const params = buildOpenRouterParams({ role: 'convo_mm', messages: [{ role: 'user', content: 'x' }] });
  assert.equal(params.model, MODELS.convo_mm.openrouter);
  assert.equal(params.max_tokens, MAX_TOKENS.convo_mm);
  assert.equal(MAX_TOKENS.convo_mm, 1280); // bumped for JSON-bubble envelope overhead
});

test('jsonBubbles adds a strict json_schema response_format + require_parameters routing', () => {
  const params = buildOpenRouterParams({ role: 'convo', jsonBubbles: true, tools: [{ name: 'delegate_to_ops', description: 'x', inputSchema: { type: 'object' } }], messages: [{ role: 'user', content: 'x' }] });
  const rf = params.response_format as { type: string; json_schema: { name: string; strict: boolean; schema: Record<string, unknown> } };
  assert.equal(rf.type, 'json_schema');
  assert.equal(rf.json_schema.name, 'maria_reply');
  assert.equal(rf.json_schema.strict, true);
  assert.deepEqual(rf.json_schema.schema.required, ['confidence_level', 'bubbles']);
  assert.equal((params.provider as { require_parameters?: boolean }).require_parameters, true);
  // tools still ride alongside — structured outputs coexist with function-calling (verified live)
  assert.ok(Array.isArray(params.tools) && params.tools.length === 1);
});

test('without jsonBubbles there is no response_format (plain call unaffected)', () => {
  const params = buildOpenRouterParams({ role: 'convo', messages: [{ role: 'user', content: 'x' }] });
  assert.equal(params.response_format, undefined);
  assert.equal(params.provider, undefined);
});

test('reanalyze role resolves to its OpenRouter (DeepSeek) model + tiny max_tokens', () => {
  const params = buildOpenRouterParams({ role: 'reanalyze', messages: [{ role: 'user', content: 'x' }] });
  assert.equal(params.model, MODELS.reanalyze.openrouter);
  assert.equal(params.max_tokens, MAX_TOKENS.reanalyze);
  assert.equal(MAX_TOKENS.reanalyze, 8);
});

// ── Ops tuning on the OpenRouter path (assumes default env: thinking on, effort xhigh, cache on) ──

test('ops system prompt is sent as a cache_control content block (prompt caching)', () => {
  const req: LlmRequest = { role: 'ops', system: 'ops ctx', messages: [{ role: 'user', content: 'hi' }] };
  const msgs = buildOpenRouterParams(req).messages as Any[];
  assert.equal(msgs[0].role, 'system');
  assert.ok(Array.isArray(msgs[0].content), 'system content is a block array, not a bare string');
  assert.equal(msgs[0].content[0].type, 'text');
  assert.equal(msgs[0].content[0].text, 'ops ctx');
  assert.equal(msgs[0].content[0].cache_control.type, 'ephemeral');
});

test('ops params carry reasoning; effort is capped to OpenRouter high (xhigh default maps down)', () => {
  const params = buildOpenRouterParams({ role: 'ops', messages: [{ role: 'user', content: 'x' }] }) as Any;
  assert.ok(params.reasoning, 'reasoning is set for the ops role');
  assert.equal(params.reasoning.enabled, true);
  assert.equal(params.reasoning.effort, 'high');
});

test('ops max_tokens defaults from the role table (env-overridable via OPS_MAX_TOKENS)', () => {
  const params = buildOpenRouterParams({ role: 'ops', messages: [{ role: 'user', content: 'x' }] });
  assert.equal(params.max_tokens, MAX_TOKENS.ops);
});

test('temperature passes through on the OpenRouter path when set', () => {
  const params = buildOpenRouterParams({ role: 'ops', temperature: 0.4, messages: [{ role: 'user', content: 'x' }] });
  assert.equal(params.temperature, 0.4);
});

test('non-opted-in roles carry no reasoning and keep a plain-string system', () => {
  const params = buildOpenRouterParams({ role: 'convo', system: 'sys', messages: [{ role: 'user', content: 'x' }] }) as Any;
  assert.equal(params.reasoning, undefined);
  assert.equal(params.messages[0].content, 'sys');
});
