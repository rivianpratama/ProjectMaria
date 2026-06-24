import type { LlmRole } from './types.js';

// Role -> provider model id. Anthropic primary, OpenRouter fallback/swap.
// Env CONVO_MODEL / OPS_MODEL override the Anthropic ids if set.
// NOTE: confirm live slugs (esp. the OpenRouter equivalents) before shipping.
export const MODELS: Record<LlmRole, { anthropic: string; openrouter: string }> = {
  convo: {
    anthropic: process.env.CONVO_MODEL || 'claude-haiku-4-5',
    openrouter: 'anthropic/claude-haiku-4.5',
  },
  ops: {
    anthropic: process.env.OPS_MODEL || 'claude-opus-4-8',
    openrouter: 'anthropic/claude-opus-4',
  },
  classify: {
    anthropic: 'claude-haiku-4-5',
    openrouter: 'anthropic/claude-haiku-4.5',
  },
};

export const MAX_TOKENS: Record<LlmRole, number> = {
  convo: 1024,
  ops: 4096,
  classify: 20,
};
