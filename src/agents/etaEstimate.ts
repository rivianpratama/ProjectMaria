import type { TaskKind } from './types.js';

export interface EtaEstimate {
  bucketMs: number;
  phrase: string;
}

export const CROSS_DEAL_RE = /\b(all|across|every|each|which deals|my deals|listings|buyer[- ]side|portfolio|anything (?:due|closing|open))\b/i;

const QUICK_KINDS: TaskKind[] = ['contact_enrich', 'email_draft'];

const DEEP_KINDS: TaskKind[] = ['pipeline_view'];

export function estimateOpsEta(input: { kind: TaskKind; request: string; forceGrounding?: boolean }): EtaEstimate {
  if (DEEP_KINDS.includes(input.kind) || CROSS_DEAL_RE.test(input.request) || (input.kind === 'general' && input.forceGrounding)) {
    return { bucketMs: 210_000, phrase: 'a few minutes' };
  }
  if (QUICK_KINDS.includes(input.kind)) {
    return { bucketMs: 60_000, phrase: 'about a minute' };
  }
  return { bucketMs: 120_000, phrase: 'a couple of minutes' };
}

export function extendForEscalation(prev?: EtaEstimate): EtaEstimate {
  return { bucketMs: (prev?.bucketMs ?? 120_000) + 240_000, phrase: 'a few more minutes' };
}

export type EtaState = 'early' | 'closing' | 'overrun';

export interface EtaStatus {
  phrase: string;
  state: EtaState;
  remainingPhrase?: string;
}

function remainingLabel(remainMs: number): string {
  if (remainMs < 60_000) return 'under a minute';
  if (remainMs < 150_000) return 'another minute or two';
  return 'a few more minutes';
}

export function etaStatus(estimate: EtaEstimate, elapsedMs: number): EtaStatus {
  const ratio = elapsedMs / estimate.bucketMs;
  if (ratio > 1) return { phrase: estimate.phrase, state: 'overrun' };
  if (ratio >= 0.6) return { phrase: estimate.phrase, state: 'closing' };
  const remain = estimate.bucketMs - elapsedMs;
  return { phrase: estimate.phrase, state: 'early', remainingPhrase: remainingLabel(remain) };
}
