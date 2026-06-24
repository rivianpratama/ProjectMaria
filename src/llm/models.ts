import type { LlmRole } from './types.js';

// Role -> provider model id. Anthropic primary, OpenRouter fallback/swap.
// EVERY slot is overridable from .env so models can be tuned without code changes.
// Confirm live slugs before shipping.
export const MODELS: Record<LlmRole, { anthropic: string; openrouter: string }> = {
  convo: {
    anthropic: process.env.CONVO_MODEL || 'claude-haiku-4-5',
    openrouter: process.env.CONVO_MODEL_OPENROUTER || 'anthropic/claude-haiku-4.5',
  },
  ops: {
    anthropic: process.env.OPS_MODEL || 'claude-opus-4-8',
    openrouter: process.env.OPS_MODEL_OPENROUTER || 'anthropic/claude-opus-4',
  },
  classify: {
    anthropic: process.env.CLASSIFY_MODEL || 'claude-haiku-4-5',
    openrouter: process.env.CLASSIFY_MODEL_OPENROUTER || 'anthropic/claude-haiku-4.5',
  },
};

export const MAX_TOKENS: Record<LlmRole, number> = {
  convo: 1024,
  ops: 4096,
  classify: 20,
};
