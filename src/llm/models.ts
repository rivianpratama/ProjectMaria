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
  // Autonome: Maria's proactive outreach voice. Haiku-tier like Convo/Composer —
  // it composes text only (Ops does any tool work before it voices).
  autonome: {
    anthropic: process.env.AUTONOME_MODEL || 'claude-haiku-4-5',
    openrouter: process.env.AUTONOME_MODEL_OPENROUTER || 'anthropic/claude-haiku-4.5',
  },
  // Judge: discerns inbound email importance/severity/fraud for a real-estate agent
  // and, when it matters, voices the proactive surfacing in Maria's tone. Sonnet-tier —
  // a deliberate, nuanced read (fraud, ambiguous leads) sits above Haiku but below the
  // Opus research engine. Runs on every inbound email, so the tier is a cost/quality call.
  judge: {
    anthropic: process.env.JUDGE_MODEL || 'claude-sonnet-4-6',
    openrouter: process.env.JUDGE_MODEL_OPENROUTER || 'anthropic/claude-sonnet-4.6',
  },
};

export const MAX_TOKENS: Record<LlmRole, number> = {
  convo: 1024,
  ops: 4096,
  classify: 20,
  autonome: 400,
  judge: 800, // structured verdict (tool call) + a short voiced surfacing message
};
