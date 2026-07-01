// Provider-neutral LLM shapes so agents never import SDK types directly.

export type LlmRole = 'convo' | 'ops' | 'classify' | 'autonome' | 'judge';
export type LlmProvider = 'anthropic' | 'openrouter';

export interface LlmTextBlock { type: 'text'; text: string }
export interface LlmImageBlock { type: 'image'; url: string; mimeType?: string }
/** PDF/document block — Anthropic-native (used for contract extraction). */
export interface LlmDocumentBlock { type: 'document'; mediaType: string; data: string } // base64
export type LlmContentBlock = LlmTextBlock | LlmImageBlock | LlmDocumentBlock;

export interface LlmMessage {
  role: 'user' | 'assistant';
  content: string | LlmContentBlock[];
}

export interface LlmToolDef {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface LlmToolCall {
  id?: string;
  name: string;
  input: Record<string, unknown>;
}

export interface LlmRequest {
  role: LlmRole;
  system?: string;
  messages: LlmMessage[];
  tools?: LlmToolDef[];
  maxTokens?: number;
  temperature?: number;
  enableWebSearch?: boolean; // Anthropic native web_search OR OpenRouter's openrouter:web_search server tool
  webSearchMaxUses?: number; // cap searches per request when enableWebSearch (Anthropic web_search max_uses)
  modelOverride?: string;
  providerOverride?: LlmProvider; // force the primary provider for this call, ignoring the role default
  trace?: TraceTag;          // optional diagnostics tagging (see src/diagnostics)
}

export interface TraceTag {
  chatId?: string;
  handle?: string;
  taskId?: string;
  label?: string;
}

/** Token usage for one LLM call. Cache fields are Anthropic-only (0 on the OpenRouter fallback). */
export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  cacheCreationInputTokens: number;
  cacheReadInputTokens: number;
}

export interface LlmResult {
  text: string | null;
  toolCalls: LlmToolCall[];
  stopReason: string | null;
  provider: LlmProvider;
  model: string;
  usage?: LlmUsage;          // optional: not every provider path reports usage
}
