// Threading bookkeeping. Gmail groups messages into a conversation when a reply carries
// In-Reply-To / References headers pointing at earlier Message-IDs (and a matching subject).
// We mint a deterministic Message-ID per beat so replies reference their parent, and a re-run
// against a fresh mailbox threads identically.

import type { Beat } from './scenarios/types.js';

export interface ThreadRegistry {
  messageIdOf(beatId: string): string;
  /** In-Reply-To (parent) + References (full ancestry chain) for a reply to `parentBeatId`. */
  replyHeaders(parentBeatId: string): { inReplyTo: string; references: string };
}

/**
 * @param beats all beats being sent (across scenarios) — used to resolve reply ancestry.
 * @param runId token making Message-IDs unique per run (avoids collisions with prior seeded mail).
 */
export function buildRegistry(beats: Beat[], runId: string): ThreadRegistry {
  const ids = new Map<string, string>();
  const parentOf = new Map<string, string>();
  for (const b of beats) {
    ids.set(b.id, `<${b.id}.${runId}@maria-mock.local>`);
    if (b.replyTo) parentOf.set(b.id, b.replyTo);
  }

  const messageIdOf = (beatId: string): string => {
    const v = ids.get(beatId);
    if (!v) throw new Error(`No Message-ID registered for beat "${beatId}"`);
    return v;
  };

  const chainFor = (beatId: string): string[] => {
    const chain: string[] = [];
    let cur: string | undefined = beatId;
    const seen = new Set<string>();
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      chain.unshift(messageIdOf(cur));
      cur = parentOf.get(cur);
    }
    return chain;
  };

  return {
    messageIdOf,
    replyHeaders(parentBeatId: string) {
      return { inReplyTo: messageIdOf(parentBeatId), references: chainFor(parentBeatId).join(' ') };
    },
  };
}
