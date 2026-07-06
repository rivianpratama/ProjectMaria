import type { LlmRole, LlmProvider } from './types.js';

// Role -> the model slug on each provider. EVERY slot is overridable from .env so models
// can be tuned without code changes. Which provider runs FIRST for a role is set by
// PROVIDERS (below); the other provider is the automatic transient-error fallback.
// Confirm live slugs before shipping.
export const MODELS: Record<LlmRole, { anthropic: string; openrouter: string }> = {
  // Convo's Anthropic slot is the transient-error FALLBACK (OpenRouter/DeepSeek is primary). It
  // must be a structured-outputs-capable model (output_config.format carries the tool_calls
  // envelope) — Sonnet 4.6 is NOT (it would 400 into the unenforced path); Sonnet 5 is.
  convo: {
    anthropic: process.env.CONVO_MODEL || 'claude-sonnet-5',
    openrouter: process.env.CONVO_MODEL_OPENROUTER || 'deepseek/deepseek-v4-flash',
  },
  ops: {
    anthropic: process.env.OPS_MODEL || 'claude-opus-4-8',
    openrouter: process.env.OPS_MODEL_OPENROUTER || 'anthropic/claude-opus-4.8',
  },
  // Ops-MM: the Ops engine's media reader — audio/video email attachments (read_attachment tool).
  // The Ops-tier models can't take native audio/video, so this role runs a file-native model on
  // OpenRouter (same lane class as convo_mm, but tuned/priced independently: changing the chat
  // voice's model must never silently change what Ops can hear/watch). OpenRouter-only, no
  // fallback (hasNativeMedia blocks it — Anthropic can't run these). The anthropic slug is a
  // required placeholder.
  ops_mm: {
    anthropic: process.env.OPS_MM_MODEL || 'claude-haiku-4-5',
    openrouter: process.env.OPS_MM_MODEL_OPENROUTER || 'google/gemini-3.5-flash',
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
  // Convo-MM: the multimodal chat voice. Same tools/persona as Convo, but runs on a model that
  // ingests image/audio/video/PDF NATIVELY (default Gemini flash). The `anthropic` slug is a
  // required placeholder — this role runs on OpenRouter and never falls back (Anthropic has no
  // native audio/video; see hasNativeMedia in callLLM). NOTE: role id is `convo_mm`, persona folder
  // is `convomm` (matches src/agents/<name>/Context.md); the split is intentional.
  convo_mm: {
    anthropic: process.env.CONVO_MM_MODEL || 'claude-haiku-4-5',
    openrouter: process.env.CONVO_MM_MODEL_OPENROUTER || 'google/gemini-3.5-flash',
  },
  // Reanalyze: a tiny YES/NO classifier — does a text follow-up need a previously-sent attachment
  // re-examined? Runs on DeepSeek (text-only, cheap); OpenRouter in practice. The anthropic slug is
  // a required placeholder.
  reanalyze: {
    anthropic: process.env.REANALYZE_MODEL || 'claude-haiku-4-5',
    openrouter: process.env.REANALYZE_MODEL_OPENROUTER || 'deepseek/deepseek-v4-flash',
  },
  // Fallfirm: the fallback+confirm voicer. When a primary agent couldn't voice a failure or a
  // confirmation itself (Convo is single-shot and never sees a tool result; or the composer/autonome/
  // judge model call failed), Fallfirm re-voices the outcome in Maria's tone, seamlessly continuing
  // the thread — so the user never sees hardcoded dev copy. Haiku-tier like Convo/Composer: it only
  // transforms a known outcome into voice, no reasoning.
  fallfirm: {
    anthropic: process.env.FALLFIRM_MODEL || 'claude-haiku-4-5',
    openrouter: process.env.FALLFIRM_MODEL_OPENROUTER || 'anthropic/claude-haiku-4.5',
  },
};

export const MAX_TOKENS: Record<LlmRole, number> = {
  // Voicer ceilings are deliberately HIGH and non-binding. On OpenRouter, reasoning models
  // (deepseek-v4-flash) spend chain-of-thought tokens AGAINST max_tokens before any content —
  // a "right-sized" budget (the old 512/2560) got fully eaten by reasoning (finish_reason=length,
  // content=null) and the reply degraded to Fallfirm. Output only costs what's generated, so 8192
  // is a runaway backstop, not a tuning knob. classify/reanalyze keep tiny caps ON PURPOSE:
  // they're output constraints (one word), not budgets.
  convo: 8192,
  ops: Number(process.env.OPS_MAX_TOKENS) || 64000, // high, non-binding output ceiling: adaptive thinking + the ANSWER/SOURCE/FLAGS summary (env: OPS_MAX_TOKENS). 64k is the max safe on both lanes non-streaming — 128K (Opus 4.8's cap) needs streaming, and gpt-5.4 may cap lower.
  ops_mm: 8192, // describes/transcribes one attachment — voicer-tier budget is plenty
  classify: 20,
  autonome: 8192,
  judge: 1000, // structured verdict (tool call) + a short voiced JSON surfacing message
  convo_mm: 8192, // same tier as convo — same tools, same envelope budget
  reanalyze: 8, // one word: YES / NO
  fallfirm: 8192,
};

// ── Per-role reasoning / caching / sampling tuning ──────────────────────────
// Only the Ops research tier opts in: it's the accuracy-first, multi-step tool loop where adaptive
// thinking + reasoning effort + a cached system prefix actually pay off. Every other role runs a
// Haiku/Sonnet voicer or a micro-classifier where `effort` would 400 (Haiku 4.5) or just add latency,
// so they stay hard-off. Only the `ops` slots read env — a stray <ROLE>_* var can't arm another role.
// All knobs are overridable from deploy/app.env (mirrors the MAX_TOKENS per-role pattern).
export type EffortLevel = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

function parseThinking(raw: string | undefined, fallback: boolean): boolean {
  const v = (raw || '').trim().toLowerCase();
  if (v === '') return fallback;
  if (['adaptive', 'on', 'true', '1', 'enabled', 'yes'].includes(v)) return true;
  if (['off', 'false', '0', 'disabled', 'no'].includes(v)) return false;
  console.warn(`[llm] OPS_THINKING="${raw}" invalid — using ${fallback ? 'adaptive' : 'off'}`);
  return fallback;
}
function parseEffort(raw: string | undefined, fallback: EffortLevel | null): EffortLevel | null {
  const v = (raw || '').trim().toLowerCase();
  if (v === '') return fallback;
  if (v === 'none' || v === 'off') return null;
  if (['low', 'medium', 'high', 'xhigh', 'max'].includes(v)) return v as EffortLevel;
  console.warn(`[llm] OPS_EFFORT="${raw}" invalid — using ${fallback ?? 'none'}`);
  return fallback;
}
function parseBoolEnv(raw: string | undefined, fallback: boolean): boolean {
  const v = (raw || '').trim().toLowerCase();
  if (v === '') return fallback;
  return ['true', '1', 'on', 'yes'].includes(v);
}
function parseTemp(raw: string | undefined, fallback: number | null): number | null {
  const v = (raw || '').trim();
  if (v === '') return fallback;
  const n = Number(v);
  if (Number.isFinite(n)) return n;
  console.warn(`[llm] OPS_TEMPERATURE="${raw}" is not a number — ignoring`);
  return fallback;
}

/** Adaptive extended thinking, per role. Ops only (env: OPS_THINKING). */
export const THINKING: Record<LlmRole, boolean> = {
  convo: false, ops: parseThinking(process.env.OPS_THINKING, true), ops_mm: false, classify: false,
  autonome: false, judge: false, convo_mm: false, reanalyze: false, fallfirm: false,
};
/** Reasoning effort, per role. Ops only (env: OPS_EFFORT). null = don't send the param. */
export const EFFORT: Record<LlmRole, EffortLevel | null> = {
  convo: null, ops: parseEffort(process.env.OPS_EFFORT, 'xhigh'), ops_mm: null, classify: null,
  autonome: null, judge: null, convo_mm: null, reanalyze: null, fallfirm: null,
};
/** Cache the large, stable system prefix, per role. Ops only (env: OPS_CACHE_SYSTEM). */
export const CACHE_SYSTEM: Record<LlmRole, boolean> = {
  convo: false, ops: parseBoolEnv(process.env.OPS_CACHE_SYSTEM, true), ops_mm: false, classify: false,
  autonome: false, judge: false, convo_mm: false, reanalyze: false, fallfirm: false,
};
/** Sampling temperature, per role. Ops only (env: OPS_TEMPERATURE). null = don't send it.
 *  NOTE: temperature and extended thinking are mutually exclusive on Claude 4.x — the Anthropic path
 *  drops temperature when thinking is on (set OPS_THINKING=off to use it there). */
export const TEMPERATURE: Record<LlmRole, number | null> = {
  convo: null, ops: parseTemp(process.env.OPS_TEMPERATURE, null), ops_mm: null, classify: null,
  autonome: null, judge: null, convo_mm: null, reanalyze: null, fallfirm: null,
};

// Per-role PRIMARY provider (<ROLE>_PROVIDER in .env). Defaults to Anthropic so existing
// deployments are unchanged. Set a role to `openrouter` to run it on an OpenRouter model
// (its <ROLE>_MODEL_OPENROUTER slug); Anthropic then becomes that role's fallback.
// NOTE: web search + PDF work on both providers (OpenRouter shaping in ./openrouterRequest), but
// on OpenRouter they need a TOOLS-CAPABLE model (supported_parameters includes "tools").
// A non-empty value that is neither provider is a typo — warn and default to anthropic
// rather than silently swallowing it.
function parseProvider(envName: string, fallback: LlmProvider = 'anthropic'): LlmProvider {
  const raw = process.env[envName];
  const v = (raw || '').trim().toLowerCase();
  if (v === 'openrouter') return 'openrouter';
  if (v === 'anthropic') return 'anthropic';
  if (v !== '') {
    console.warn(`[llm] ${envName}="${raw}" is not 'anthropic' or 'openrouter' — defaulting to ${fallback}`);
  }
  return fallback;
}

export const PROVIDERS: Record<LlmRole, LlmProvider> = {
  convo: parseProvider('CONVO_PROVIDER'),
  ops: parseProvider('OPS_PROVIDER'),
  classify: parseProvider('CLASSIFY_PROVIDER'),
  autonome: parseProvider('AUTONOME_PROVIDER'),
  judge: parseProvider('JUDGE_PROVIDER'),
  // Multimodal route is OpenRouter-only (native audio/video), so default this role to openrouter
  // even if CONVO_MM_PROVIDER is unset.
  convo_mm: parseProvider('CONVO_MM_PROVIDER', 'openrouter'),
  // Ops-MM (audio/video attachment reader) is native-media like convo_mm: OpenRouter-only default.
  ops_mm: parseProvider('OPS_MM_PROVIDER', 'openrouter'),
  // Reanalyze runs on DeepSeek (OpenRouter) — default to openrouter even if the env line is missing.
  reanalyze: parseProvider('REANALYZE_PROVIDER', 'openrouter'),
  // Fallfirm: Anthropic primary like the other Haiku voicers, OpenRouter as transient fallback.
  fallfirm: parseProvider('FALLFIRM_PROVIDER'),
};

// Loud-but-harmless heads-up: a role pinned to OpenRouter with no key just falls back to
// Anthropic at call time, which can mask a config typo. Warn once at boot.
if (!process.env.OPENROUTER_API_KEY) {
  const orphaned = (Object.keys(PROVIDERS) as LlmRole[]).filter(r => PROVIDERS[r] === 'openrouter');
  if (orphaned.length) {
    console.warn(`[llm] ${orphaned.join(', ')} set to provider=openrouter but OPENROUTER_API_KEY is unset — these will fall back to Anthropic`);
  }
}
