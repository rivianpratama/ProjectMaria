import Anthropic from '@anthropic-ai/sdk';
import OpenAI from 'openai';
import { MODELS, MAX_TOKENS, PROVIDERS } from './models.js';
import { record } from '../diagnostics/trace.js';
import { recordTokenUsage } from '../db/repositories/tokenUsage.js';
import type { LlmRequest, LlmResult, LlmContentBlock, LlmMessage, LlmToolDef, LlmProvider } from './types.js';

const anthropic = new Anthropic();
const openrouter = process.env.OPENROUTER_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENROUTER_API_KEY, baseURL: 'https://openrouter.ai/api/v1' })
  : null;

/** Retryable = transient. 4xx auth/validation must fail loud (no silent double-billing). */
function shouldFallback(err: unknown): boolean {
  const status = (err as { status?: number })?.status;
  if (typeof status === 'number') return status >= 500 || status === 429;
  // Network/connection errors (no status) are retryable.
  return true;
}

// --- Anthropic ------------------------------------------------------------
function toAnthropicContent(content: string | LlmContentBlock[]): Anthropic.ContentBlockParam[] | string {
  if (typeof content === 'string') return content;
  return content.map((b): Anthropic.ContentBlockParam => {
    if (b.type === 'text') return { type: 'text', text: b.text };
    if (b.type === 'image') return { type: 'image', source: { type: 'url', url: b.url } };
    // document (PDF)
    return { type: 'document', source: { type: 'base64', media_type: b.mediaType as 'application/pdf', data: b.data } };
  });
}

// The web_search server tool can return stop_reason 'pause_turn' mid-turn; we must echo the
// response content back verbatim (it carries encrypted citation tokens) and continue. Bound the
// continuations so a runaway can't loop. SDK 0.39 doesn't type these wire features — hence the casts.
const MAX_PAUSE_CONTINUATIONS = 4;

async function callAnthropic(req: LlmRequest): Promise<LlmResult> {
  const model = req.modelOverride || MODELS[req.role].anthropic;
  const tools: Anthropic.Tool[] = (req.tools ?? []).map(t => ({
    name: t.name,
    description: t.description,
    input_schema: t.inputSchema as Anthropic.Tool.InputSchema,
  }));
  if (req.enableWebSearch) {
    tools.push({ type: 'web_search_20250305', name: 'web_search', max_uses: req.webSearchMaxUses ?? 3 } as unknown as Anthropic.Tool);
  }

  const messages: Anthropic.MessageParam[] = req.messages.map(m => ({
    role: m.role,
    content: toAnthropicContent(m.content),
  }));

  const create = () => anthropic.messages.create({
    model,
    max_tokens: req.maxTokens ?? MAX_TOKENS[req.role],
    ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
    ...(req.system ? { system: req.system } : {}),
    ...(tools.length ? { tools } : {}),
    messages,
  });

  let resp = await create();
  const textParts: string[] = [];
  let toolCalls: LlmResult['toolCalls'] = [];
  // Accumulate usage across pause_turn continuations (web_search), each leg billed separately.
  const usage = { inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 };

  for (let i = 0; ; i++) {
    const u = resp.usage;
    if (u) {
      usage.inputTokens += u.input_tokens ?? 0;
      usage.outputTokens += u.output_tokens ?? 0;
      usage.cacheCreationInputTokens += u.cache_creation_input_tokens ?? 0;
      usage.cacheReadInputTokens += u.cache_read_input_tokens ?? 0;
    }
    const stepToolCalls: LlmResult['toolCalls'] = [];
    for (const block of resp.content) {
      if (block.type === 'text') textParts.push(block.text);
      else if (block.type === 'tool_use') {
        stepToolCalls.push({ id: block.id, name: block.name, input: block.input as Record<string, unknown> });
      }
      // server_tool_use / web_search_tool_result blocks are resolved server-side; ignore them here.
    }
    toolCalls = stepToolCalls;

    // Continue the same turn while the server tool (web_search) pauses, bounded.
    if ((resp.stop_reason as string) === 'pause_turn' && i < MAX_PAUSE_CONTINUATIONS) {
      messages.push({ role: 'assistant', content: resp.content as unknown as Anthropic.MessageParam['content'] });
      resp = await create();
      continue;
    }
    break;
  }

  return {
    text: textParts.length ? textParts.join('\n') : null,
    toolCalls,
    stopReason: resp.stop_reason ?? null,
    provider: 'anthropic',
    model,
    usage,
  };
}

// --- OpenRouter (OpenAI-compatible) --------------------------------------
function toOpenRouterContent(content: string | LlmContentBlock[]): OpenAI.Chat.Completions.ChatCompletionContentPart[] | string {
  if (typeof content === 'string') return content;
  const parts: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [];
  for (const b of content) {
    if (b.type === 'text') parts.push({ type: 'text', text: b.text });
    else if (b.type === 'image') parts.push({ type: 'image_url', image_url: { url: b.url } });
    // document/PDF blocks are dropped on the OpenRouter fallback (Anthropic-only feature)
    else parts.push({ type: 'text', text: '[a PDF attachment could not be processed on the fallback provider]' });
  }
  return parts;
}

function toOpenRouterTools(tools: LlmToolDef[]): OpenAI.Chat.Completions.ChatCompletionTool[] {
  return tools.map(t => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.inputSchema },
  }));
}

async function callOpenRouter(req: LlmRequest): Promise<LlmResult> {
  if (!openrouter) throw new Error('OPENROUTER_API_KEY not configured (fallback unavailable)');
  const model = req.modelOverride || MODELS[req.role].openrouter;
  if (req.enableWebSearch) console.warn(`[llm] web_search dropped on OpenRouter (Anthropic-only) for role=${req.role}`);

  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [];
  if (req.system) messages.push({ role: 'system', content: req.system });
  for (const m of req.messages) {
    messages.push({ role: m.role, content: toOpenRouterContent(m.content) } as OpenAI.Chat.Completions.ChatCompletionMessageParam);
  }

  const resp = await openrouter.chat.completions.create({
    model,
    max_tokens: req.maxTokens ?? MAX_TOKENS[req.role],
    ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
    messages,
    ...(req.tools?.length ? { tools: toOpenRouterTools(req.tools) } : {}),
  });

  const choice = resp.choices[0];
  const toolCalls: LlmResult['toolCalls'] = [];
  for (const tc of choice.message.tool_calls ?? []) {
    if (tc.type === 'function') {
      let input: Record<string, unknown> = {};
      try { input = JSON.parse(tc.function.arguments || '{}'); } catch { /* ignore malformed */ }
      toolCalls.push({ id: tc.id, name: tc.function.name, input });
    }
  }
  const u = resp.usage;
  return {
    text: choice.message.content || null,
    toolCalls,
    stopReason: choice.finish_reason ?? null,
    provider: 'openrouter',
    model,
    usage: u
      ? { inputTokens: u.prompt_tokens ?? 0, outputTokens: u.completion_tokens ?? 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 }
      : undefined,
  };
}

function runOn(provider: LlmProvider, req: LlmRequest): Promise<LlmResult> {
  return provider === 'openrouter' ? callOpenRouter(req) : callAnthropic(req);
}

/**
 * Single entry point used by every agent. Each role has a PRIMARY provider (its <ROLE>_PROVIDER,
 * default Anthropic); on a transient failure it falls back to the OTHER provider when that one is
 * usable. Anthropic is always usable (required to boot); OpenRouter only when its key is set.
 */
export async function callLLM(req: LlmRequest): Promise<LlmResult> {
  const start = Date.now();
  const primary: LlmProvider = req.providerOverride ?? PROVIDERS[req.role];
  const fallback: LlmProvider = primary === 'openrouter' ? 'anthropic' : 'openrouter';
  const fallbackUsable = fallback === 'anthropic' || !!openrouter;

  let result: LlmResult;
  try {
    result = await runOn(primary, req);
  } catch (err) {
    if (fallbackUsable && shouldFallback(err)) {
      console.warn(`[llm] ${primary} call failed (${(err as { status?: number })?.status ?? 'network'}), falling back to ${fallback}`);
      result = await runOn(fallback, req);
    } else {
      record({
        type: 'llm', role: req.role, label: req.trace?.label,
        chatId: req.trace?.chatId, handle: req.trace?.handle, taskId: req.trace?.taskId,
        system: req.system, messages: req.messages, response: `ERROR: ${(err as Error)?.message ?? err}`,
        latencyMs: Date.now() - start,
      });
      throw err;
    }
  }
  record({
    type: 'llm', role: req.role, label: req.trace?.label,
    chatId: req.trace?.chatId, handle: req.trace?.handle, taskId: req.trace?.taskId,
    provider: result.provider, model: result.model,
    system: req.system, messages: req.messages,
    response: result.text, toolCalls: result.toolCalls.map(t => ({ name: t.name, input: t.input })),
    latencyMs: Date.now() - start,
  });
  // Persist token usage for analytics (per-call, bound to the phone number via trace.handle).
  // Fire-and-forget: analytics must never break a reply.
  if (result.usage) {
    void recordTokenUsage({
      handle: req.trace?.handle, chatId: req.trace?.chatId, taskId: req.trace?.taskId,
      role: req.role, label: req.trace?.label,
      provider: result.provider, model: result.model, usage: result.usage,
    }).catch(() => { /* swallow: never surface analytics failures */ });
  }
  return result;
}

export type { LlmRequest, LlmResult } from './types.js';
