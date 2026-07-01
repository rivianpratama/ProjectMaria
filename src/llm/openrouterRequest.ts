import OpenAI from 'openai';
import { MODELS, MAX_TOKENS } from './models.js';
import type { LlmRequest, LlmContentBlock, LlmToolDef } from './types.js';

// Pure OpenRouter request-shaping — no SDK client, no I/O, so it's unit-testable without keys.
// callLLM.ts owns the actual network call + response parsing.

// PDF parsing engine for OpenRouter's file-parser plugin. Default: Cloudflare AI (free — converts
// text + scanned PDFs to markdown). Override with 'mistral-ocr' (paid, best for heavy scans) or
// 'native' (only for file-native models, billed as input tokens). See:
// https://openrouter.ai/docs/guides/overview/multimodal/pdfs
const OPENROUTER_PDF_ENGINE = process.env.OPENROUTER_PDF_ENGINE || 'cloudflare-ai';

export function toOpenRouterContent(
  content: string | LlmContentBlock[],
): OpenAI.Chat.Completions.ChatCompletionContentPart[] | string {
  if (typeof content === 'string') return content;
  const parts: OpenAI.Chat.Completions.ChatCompletionContentPart[] = [];
  for (const b of content) {
    if (b.type === 'text') parts.push({ type: 'text', text: b.text });
    else if (b.type === 'image') parts.push({ type: 'image_url', image_url: { url: b.url } });
    // PDF/document: OpenRouter parses it server-side via the file-parser plugin (attached below),
    // so — unlike the old fallback — the contract text actually reaches the model.
    else parts.push({
      type: 'file',
      file: { filename: 'document.pdf', file_data: `data:${b.mediaType};base64,${b.data}` },
    } as unknown as OpenAI.Chat.Completions.ChatCompletionContentPart);
  }
  return parts;
}

export function toOpenRouterTools(tools: LlmToolDef[]): OpenAI.Chat.Completions.ChatCompletionTool[] {
  return tools.map(t => ({
    type: 'function',
    function: { name: t.name, description: t.description, parameters: t.inputSchema },
  }));
}

/** True when any message carries a PDF/document block (drives the file-parser plugin). */
export function hasDocument(req: LlmRequest): boolean {
  return req.messages.some(m => Array.isArray(m.content) && m.content.some(b => b.type === 'document'));
}

/** OpenRouter create-params plus the non-SDK body field `plugins` (file-parser). */
export type OpenRouterParams =
  OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming & { plugins?: unknown[] };

export function buildOpenRouterParams(req: LlmRequest): OpenRouterParams {
  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [];
  if (req.system) messages.push({ role: 'system', content: req.system });
  for (const m of req.messages) {
    messages.push({ role: m.role, content: toOpenRouterContent(m.content) } as OpenAI.Chat.Completions.ChatCompletionMessageParam);
  }

  const tools = req.tools?.length ? toOpenRouterTools(req.tools) : [];
  // OpenRouter runs web_search server-side and folds the results into the reply (no client
  // round-trip) — the cross-provider analogue of Anthropic's native web_search. The SDK doesn't
  // type this server-tool entry, hence the cast.
  // https://openrouter.ai/docs/guides/features/server-tools/web-search
  if (req.enableWebSearch) {
    tools.push({ type: 'openrouter:web_search' } as unknown as OpenAI.Chat.Completions.ChatCompletionTool);
  }

  const params: OpenRouterParams = {
    model: req.modelOverride || MODELS[req.role].openrouter,
    max_tokens: req.maxTokens ?? MAX_TOKENS[req.role],
    messages,
  };
  if (req.temperature !== undefined) params.temperature = req.temperature;
  if (tools.length) params.tools = tools;
  // Only attach the parser when a PDF is actually present, so plain-text calls stay unaffected.
  if (hasDocument(req)) params.plugins = [{ id: 'file-parser', pdf: { engine: OPENROUTER_PDF_ENGINE } }];
  return params;
}
