import OpenAI from 'openai';
import { MODELS, MAX_TOKENS, THINKING, EFFORT, CACHE_SYSTEM, TEMPERATURE } from './models.js';
import type { EffortLevel } from './models.js';
import { BUBBLE_ENVELOPE_SCHEMA } from '../pipeline/bubbleJson.js';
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
    // Native audio: OpenRouter wants a bare base64 string + a format string (NOT a data: URL). The
    // base64 is filled by the media inliner; drop the block if it's somehow still un-inlined (a
    // partial input_audio part would 400). Same SDK-cast precedent as the file part below.
    else if (b.type === 'audio') {
      if (!b.data) { console.warn('[llm] audio block missing inlined data — dropping'); continue; }
      parts.push({
        type: 'input_audio',
        input_audio: { data: b.data, format: b.format ?? 'm4a' },
      } as unknown as OpenAI.Chat.Completions.ChatCompletionContentPart);
    }
    // Native video: a data:<mime>;base64,… URL (Gemini/Vertex can't fetch CDN links). base64 filled
    // by the inliner; drop if missing.
    else if (b.type === 'video') {
      if (!b.data) { console.warn('[llm] video block missing inlined data — dropping'); continue; }
      parts.push({
        type: 'video_url',
        video_url: { url: `data:${b.mimeType};base64,${b.data}` },
      } as unknown as OpenAI.Chat.Completions.ChatCompletionContentPart);
    }
    // PDF/document: OpenRouter parses it server-side via the file-parser plugin (attached below),
    // so — unlike the old fallback — the contract text actually reaches the model.
    else if (b.type === 'document') parts.push({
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

/** True when any message carries native audio/video — OpenRouter-only (Anthropic can't run these). */
export function hasNativeMedia(req: LlmRequest): boolean {
  return req.messages.some(m =>
    Array.isArray(m.content) && m.content.some(b => b.type === 'audio' || b.type === 'video'));
}

/** OpenRouter create-params plus the non-SDK body fields `plugins` (file-parser), `reasoning`, and
 *  `provider` (routing prefs, e.g. require_parameters for structured outputs). */
export type OpenRouterParams =
  OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming & { plugins?: unknown[]; reasoning?: unknown; provider?: Record<string, unknown> };

// OpenRouter's unified `reasoning` param caps at effort 'high' (no xhigh/max/adaptive) — map down.
function toOpenRouterEffort(effort: EffortLevel | null): 'low' | 'medium' | 'high' | null {
  if (!effort) return null;
  return effort === 'low' ? 'low' : effort === 'medium' ? 'medium' : 'high';
}

export function buildOpenRouterParams(req: LlmRequest): OpenRouterParams {
  const messages: OpenAI.Chat.Completions.ChatCompletionMessageParam[] = [];
  if (req.system) {
    // Cache the stable system prefix for opted-in roles via Anthropic-through-OpenRouter cache_control
    // passthrough (harmlessly ignored by non-Anthropic experiment models). Others send a plain string.
    messages.push(CACHE_SYSTEM[req.role]
      ? { role: 'system', content: [{ type: 'text', text: req.system, cache_control: { type: 'ephemeral' } }] } as unknown as OpenAI.Chat.Completions.ChatCompletionMessageParam
      : { role: 'system', content: req.system });
  }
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
  const temp = req.temperature ?? TEMPERATURE[req.role] ?? undefined;
  if (temp !== undefined) params.temperature = temp;
  // Reasoning (adaptive thinking / effort) for opted-in roles. OpenRouter is the experiment lane, so
  // send it whenever configured and let the chosen model honor it (effort capped to 'high' above).
  const orEffort = toOpenRouterEffort(EFFORT[req.role]);
  if (THINKING[req.role] || orEffort) {
    params.reasoning = { enabled: true, ...(orEffort ? { effort: orEffort } : {}) };
  }
  if (tools.length) params.tools = tools;
  // Force schema-valid bubble JSON at the API (OpenRouter structured outputs). This is the fix for
  // weaker tool-calling models (deepseek-v4-flash) that emit prose text when tools are present. Verified
  // to COEXIST with tools: the model still emits a tool_call when it needs one (content null), otherwise
  // schema JSON. require_parameters routes only to a provider that supports response_format (fail loud
  // rather than silently drop the constraint — deepseek-v4-flash supports it).
  if (req.jsonBubbles) {
    params.response_format = {
      type: 'json_schema',
      json_schema: { name: 'maria_reply', strict: true, schema: BUBBLE_ENVELOPE_SCHEMA },
    } as OpenAI.Chat.Completions.ChatCompletionCreateParams['response_format'];
    params.provider = { ...(params.provider ?? {}), require_parameters: true };
  }
  // Only attach the parser when a PDF is actually present, so plain-text calls stay unaffected.
  if (hasDocument(req)) params.plugins = [{ id: 'file-parser', pdf: { engine: OPENROUTER_PDF_ENGINE } }];
  return params;
}
