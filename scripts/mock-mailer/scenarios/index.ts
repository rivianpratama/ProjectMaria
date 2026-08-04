import type { Scenario, Beat } from './types.js';
import { PERSONAS } from '../personas.js';
import { deal123Main } from './deal-123-main.js';
import { deal456Oak } from './deal-456-oak.js';
import { deal45Elm } from './deal-45-elm.js';
import { deal312Maple } from './deal-312-maple.js';
import { deal789Birch } from './deal-789-birch.js';
import { deal900Pine } from './deal-900-pine.js';
import { deal210Cedar } from './deal-210-cedar.js';
import { deal77Spruce } from './deal-77-spruce.js';
import { deal1401Magnolia } from './deal-1401-magnolia.js';
import { deal550Juniper } from './deal-550-juniper.js';
import { deal310Cottonwood } from './deal-310-cottonwood.js';
import { relationshipScenarios } from './relationships.js';
import { noiseScenario } from './noise.js';

export const allScenarios: Scenario[] = [
  deal123Main,
  deal456Oak,
  deal45Elm,
  deal312Maple,
  deal789Birch,
  deal900Pine,
  deal210Cedar,
  deal77Spruce,
  deal1401Magnolia,
  deal550Juniper,
  deal310Cottonwood,
  ...relationshipScenarios,
  noiseScenario,
];

export function scenariosBySlug(slugs?: string[]): Scenario[] {
  if (!slugs || slugs.length === 0) return allScenarios;
  const set = new Set(slugs);
  const chosen = allScenarios.filter((s) => set.has(s.slug));
  const missing = slugs.filter((s) => !allScenarios.some((sc) => sc.slug === s));
  if (missing.length) throw new Error(`Unknown scenario slug(s): ${missing.join(', ')}. Known: ${allScenarios.map((s) => s.slug).join(', ')}`);
  return chosen;
}

export function allBeats(scenarios: Scenario[] = allScenarios): Beat[] {
  return scenarios.flatMap((s) => s.beats);
}

export interface ValidationResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
  stats: { scenarios: number; beats: number; withAttachments: number; threads: number };
}

/** Static integrity checks over the corpus — run before any send and in the test suite. */
export function validateCorpus(scenarios: Scenario[] = allScenarios): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const beats = allBeats(scenarios);
  const ids = new Set<string>();

  for (const b of beats) {
    if (ids.has(b.id)) errors.push(`Duplicate beat id: ${b.id}`);
    ids.add(b.id);
  }
  for (const b of beats) {
    if (!PERSONAS[b.fromPersona]) errors.push(`Beat ${b.id}: unknown fromPersona "${b.fromPersona}"`);
    for (const to of b.toPersonas) if (!PERSONAS[to]) errors.push(`Beat ${b.id}: unknown toPersona "${to}"`);
    for (const cc of b.ccPersonas ?? []) if (!PERSONAS[cc]) errors.push(`Beat ${b.id}: unknown ccPersona "${cc}"`);
    if (b.toPersonas.length === 0) errors.push(`Beat ${b.id}: no recipients`);
    if (b.replyTo && !ids.has(b.replyTo) && !beats.some((x) => x.id === b.replyTo)) {
      errors.push(`Beat ${b.id}: replyTo "${b.replyTo}" does not exist`);
    }
    if (b.dayOffset < -170 || b.dayOffset > 60) {
      warnings.push(`Beat ${b.id}: dayOffset ${b.dayOffset} is outside the typical -170..+60 window (may fall outside Maria's newer_than:180d search).`);
    }
    if (b.time && !/^\d{1,2}:\d{2}$/.test(b.time)) errors.push(`Beat ${b.id}: bad time "${b.time}"`);
  }
  // A reply must be dated at or after its parent so threads send in order.
  const byId = new Map(beats.map((b) => [b.id, b]));
  for (const b of beats) {
    if (b.replyTo) {
      const parent = byId.get(b.replyTo);
      if (parent && b.dayOffset < parent.dayOffset) {
        errors.push(`Beat ${b.id}: dated before its parent ${b.replyTo} (reply must not precede the message it answers).`);
      }
    }
  }

  const threads = new Set(beats.map((b) => (b.replyTo ? rootOf(b, byId) : b.id))).size;
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    stats: {
      scenarios: scenarios.length,
      beats: beats.length,
      withAttachments: beats.filter((b) => b.attachments?.length).length,
      threads,
    },
  };
}

function rootOf(beat: Beat, byId: Map<string, Beat>): string {
  let cur = beat;
  const seen = new Set<string>();
  while (cur.replyTo && !seen.has(cur.id)) {
    seen.add(cur.id);
    const parent = byId.get(cur.replyTo);
    if (!parent) break;
    cur = parent;
  }
  return cur.id;
}
