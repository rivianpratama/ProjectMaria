import type { LlmRole, LlmProvider } from './types.js';

// Role -> the model slug on each provider. EVERY slot is overridable from .env so models
// can be tuned without code changes. Which provider runs FIRST for a role is set by
// PROVIDERS (below); the other provider is the automatic transient-error fallback.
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

// Per-role PRIMARY provider (<ROLE>_PROVIDER in .env). Defaults to Anthropic so existing
// deployments are unchanged. Set a role to `openrouter` to run it on an OpenRouter model
// (its <ROLE>_MODEL_OPENROUTER slug); Anthropic then becomes that role's fallback.
// NOTE: web search + PDF work on both providers (OpenRouter shaping in ./openrouterRequest), but
// on OpenRouter they need a TOOLS-CAPABLE model (supported_parameters includes "tools").
// A non-empty value that is neither provider is a typo — warn and default to anthropic
// rather than silently swallowing it.
function parseProvider(envName: string): LlmProvider {
  const raw = process.env[envName];
  const v = (raw || '').trim().toLowerCase();
  if (v === 'openrouter') return 'openrouter';
  if (v !== '' && v !== 'anthropic') {
    console.warn(`[llm] ${envName}="${raw}" is not 'anthropic' or 'openrouter' — defaulting to anthropic`);
  }
  return 'anthropic';
}

export const PROVIDERS: Record<LlmRole, LlmProvider> = {
  convo: parseProvider('CONVO_PROVIDER'),
  ops: parseProvider('OPS_PROVIDER'),
  classify: parseProvider('CLASSIFY_PROVIDER'),
  autonome: parseProvider('AUTONOME_PROVIDER'),
  judge: parseProvider('JUDGE_PROVIDER'),
};

// Loud-but-harmless heads-up: a role pinned to OpenRouter with no key just falls back to
// Anthropic at call time, which can mask a config typo. Warn once at boot.
if (!process.env.OPENROUTER_API_KEY) {
  const orphaned = (Object.keys(PROVIDERS) as LlmRole[]).filter(r => PROVIDERS[r] === 'openrouter');
  if (orphaned.length) {
    console.warn(`[llm] ${orphaned.join(', ')} set to provider=openrouter but OPENROUTER_API_KEY is unset — these will fall back to Anthropic`);
  }
}
