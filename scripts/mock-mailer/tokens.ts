// Date-token substitution so the corpus stays anchor-relative and re-seeds fresh.
//
// In any intent / fact value / attachment-data string, write:
//   {{date:+30}}   -> "August 3, 2026"          (humanDate, anchor + 30 days)
//   {{date:-7}}    -> a week before the anchor
//   {{long:+2}}    -> "Saturday, July 4, 2026"  (weekday + date)
//   {{slash:+45}}  -> "08/16/2026"
//   {{date:0}}     -> the anchor date itself
// This keeps deadlines ("inspection expires {{date:+2}}") true relative to whenever you seed.

import { resolveDate, humanDate, longDate, slashDate } from './dates.js';

const TOKEN = /\{\{(date|long|slash):([+-]?\d+)\}\}/g;

export function substitute(input: string, anchor: Date): string {
  return input.replace(TOKEN, (_m, kind: string, offStr: string) => {
    const d = resolveDate(anchor, Number(offStr));
    if (kind === 'long') return longDate(d);
    if (kind === 'slash') return slashDate(d);
    return humanDate(d);
  });
}

export function substituteFacts(
  facts: Record<string, string | number> | undefined,
  anchor: Date,
): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(facts ?? {})) {
    out[k] = typeof v === 'string' ? substitute(v, anchor) : v;
  }
  return out;
}
