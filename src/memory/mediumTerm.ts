// Medium-term tier renderers — how memory_medium rows become prompt sections. The blocks
// are ported from the legacy prefs-based renderers (userContext.ts structured prefs +
// important notes, preferences.ts directive block) so wording doesn't drift; only the
// data source changed (first-class rows instead of JSONB arrays).

import { listMediumActive, type MediumEntry } from '../db/repositories/memoryMedium.js';
import type { Directive } from '../db/repositories/memory.js';

// The directive block renderer stays in preferences.ts beside its sanitizer and framing
// (the safety layers); re-exported here so tier consumers import one module.
export { renderDirectiveBlock } from './preferences.js';

/** The 8 structured fact slots (conversationally-learned, user-describing — never operational
 *  flags like chat_id/gmail_*). The canonical list: set_preference routes these to the medium
 *  tier, the migration backfilled exactly these, and renderFactsBlock renders them in order. */
export const FACT_KEYS: ReadonlySet<string> = new Set([
  'comms_style', 'business_state', 'brokerage', 'commission_split',
  'market_area', 'preferred_lender', 'preferred_title', 'address_as',
]);

/** The three medium-kind partitions, adapted to the shapes the legacy renderers expect. */
export interface MediumBundle {
  directives: Directive[];
  notes: string[];
  facts: Record<string, string>;
}

/** One listMediumActive call, partitioned by kind. Reads degrade to an empty bundle. */
export async function loadMediumBundle(handle: string): Promise<MediumBundle> {
  const rows = await listMediumActive(handle);
  const bundle: MediumBundle = { directives: [], notes: [], facts: {} };
  for (const row of rows) {
    if (row.kind === 'directive') bundle.directives.push({ id: row.id, text: row.body, createdAt: row.createdAt });
    else if (row.kind === 'important_note') bundle.notes.push(row.body);
    else if (row.kind === 'fact' && row.key) bundle.facts[row.key] = row.body;
  }
  return bundle;
}

/** Rows-in variant for callers that already listed the tier (avoids a second read). */
export function partitionMediumRows(rows: MediumEntry[]): MediumBundle {
  const bundle: MediumBundle = { directives: [], notes: [], facts: {} };
  for (const row of rows) {
    if (row.status !== 'active') continue;
    if (row.kind === 'directive') bundle.directives.push({ id: row.id, text: row.body, createdAt: row.createdAt });
    else if (row.kind === 'important_note') bundle.notes.push(row.body);
    else if (row.kind === 'fact' && row.key) bundle.facts[row.key] = row.body;
  }
  return bundle;
}

/** Facts the user explicitly asked Maria to remember — verbatim, never summarized away. */
export function renderNotesBlock(notes: string[]): string {
  const clean = notes.filter(n => typeof n === 'string' && n.trim());
  if (!clean.length) return '';
  return `## Things they told you to remember (keep these top of mind, they asked explicitly)\n${clean.map(n => `- ${n}`).join('\n')}`;
}

/** Structured facts the user told us about themselves (not operational flags). Fixed key
 *  order matches the legacy renderStructuredPrefs so the block is byte-stable. */
export function renderFactsBlock(facts: Record<string, string>): string {
  const lines: string[] = [];
  if (facts.comms_style) lines.push(`comms style: ${facts.comms_style}`);
  if (facts.business_state) lines.push(`does business in: ${facts.business_state}`);
  if (facts.brokerage) lines.push(`brokerage: ${facts.brokerage}`);
  if (facts.commission_split) lines.push(`commission split: ${facts.commission_split}`);
  if (facts.market_area) lines.push(`market area: ${facts.market_area}`);
  if (facts.preferred_lender) lines.push(`preferred lender: ${facts.preferred_lender}`);
  if (facts.preferred_title) lines.push(`preferred title co: ${facts.preferred_title}`);
  return lines.join('\n');
}
