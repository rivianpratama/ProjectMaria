// Synchronous, in-memory coordination for background Ops work — the single source of truth for
// "is research running for this chat right now?" and "did we just delegate this exact ask?".
//
// Why in-memory and not durable prefs: this flag must be readable on the VERY NEXT turn (a user
// types "ok" ~1.5s after we delegate). Routing it through async Supabase prefs loses that
// read-after-write race and reproduces the exact bug this exists to kill. It is set SYNCHRONOUSLY
// at the delegation point (before any await), so the next turn always sees it. Deployment is a
// single VM, so a process-local map is authoritative. State dies with the VM — which is correct:
// a crashed Ops run never resumes, so a stale "still pulling" flag must not survive a restart.
//
// Keyed by chatId then taskId so concurrent DISTINCT tasks coexist and each clears only its own
// marker (no first-finisher-clears-everyone bug).
import type { TaskKind } from '../agents/types.js';

interface InFlightEntry {
  kind: TaskKind;
  request: string;
  normKey: string;
  startedAt: number; // epoch ms (app clock — only ever compared to Date.now())
}

const inFlight = new Map<string, Map<string, InFlightEntry>>();   // chatId -> taskId -> entry
const recentlyDelegated = new Map<string, Map<string, number>>(); // chatId -> normKey -> at (ms)

// A just-delegated ask stays "recent" this long so a repeat lands on the cached answer, not a
// second run. Short enough that a genuinely fresh re-ask after the data could change still runs.
const RECENT_DELEGATION_MS = 90_000;
// Soft upper bound on how long we'll claim a run is still "in flight" for wording/suppression.
// A run that overran this (crash, stuck tool) stops blocking; it's a self-heal, not correctness.
const STALE_MS = 5 * 60 * 1000;

/** Normalize kind+request into a dedupe key. Whitespace/case-insensitive; exact-intent match. */
export function normalizeRequest(kind: string, request: string): string {
  return `${kind}:${request.trim().toLowerCase().replace(/\s+/g, ' ')}`;
}

/** Record that an Ops task just started for a chat. Call SYNCHRONOUSLY before `void runOps...`. */
export function markOpsStart(chatId: string, taskId: string, info: { kind: TaskKind; request: string }): void {
  const normKey = normalizeRequest(info.kind, info.request);
  const now = Date.now();
  const byTask = inFlight.get(chatId) ?? new Map<string, InFlightEntry>();
  byTask.set(taskId, { kind: info.kind, request: info.request, normKey, startedAt: now });
  inFlight.set(chatId, byTask);
  const ring = recentlyDelegated.get(chatId) ?? new Map<string, number>();
  ring.set(normKey, now);
  recentlyDelegated.set(chatId, ring);
  prune(chatId);
}

/** Clear a single finished task. Call from runOpsAndFollowUp's finally, AFTER the result handoff. */
export function markOpsDone(chatId: string, taskId: string): void {
  const byTask = inFlight.get(chatId);
  if (!byTask) return;
  byTask.delete(taskId);
  if (byTask.size === 0) inFlight.delete(chatId);
}

export interface ActiveOps { kind: TaskKind; request: string; startedAt: number }

/** Snapshot of research currently running for this chat (stale entries filtered out for wording). */
export function getActiveOps(chatId: string): ActiveOps[] {
  const byTask = inFlight.get(chatId);
  if (!byTask) return [];
  const now = Date.now();
  return [...byTask.values()]
    .filter(e => now - e.startedAt < STALE_MS)
    .map(e => ({ kind: e.kind, request: e.request, startedAt: e.startedAt }));
}

/**
 * Deterministic dedup signal for the delegate path:
 *  - 'in_flight': an identical ask is running RIGHT NOW (never run it twice).
 *  - 'recent':    an identical ask was delegated within RECENT_DELEGATION_MS and has finished.
 *  - null:        no recent identical ask.
 * The caller decides what to do (the two-strike refinement path must NOT be suppressed).
 */
export function isDuplicateDelegation(chatId: string, kind: string, request: string): 'in_flight' | 'recent' | null {
  const key = normalizeRequest(kind, request);
  const now = Date.now();
  const byTask = inFlight.get(chatId);
  if (byTask) {
    for (const e of byTask.values()) {
      if (e.normKey === key && now - e.startedAt < STALE_MS) return 'in_flight';
    }
  }
  const at = recentlyDelegated.get(chatId)?.get(key);
  if (at && now - at < RECENT_DELEGATION_MS) return 'recent';
  return null;
}

function prune(chatId: string): void {
  const ring = recentlyDelegated.get(chatId);
  if (!ring) return;
  const now = Date.now();
  for (const [k, at] of ring) if (now - at >= RECENT_DELEGATION_MS) ring.delete(k);
  if (ring.size === 0) recentlyDelegated.delete(chatId);
}

/** Test-only: wipe all coordination state. */
export function __resetOpsCoordination(): void {
  inFlight.clear();
  recentlyDelegated.clear();
}
