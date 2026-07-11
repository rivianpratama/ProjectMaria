// Durable per-agent memory: a living markdown dossier + structured prefs, plus a
// recent/active-deal snapshot. Assembled into the Convo agent's prompt each turn,
// and refreshed asynchronously after replies. (Convo controls Ops, so the dossier
// only needs to live in Convo; Convo passes relevant slices to Ops via meta-prompts.)
import { callLLM } from '../llm/callLLM.js';
import { getMemory, saveDossier } from '../db/repositories/memory.js';
import { getUserProfile } from '../db/repositories/profiles.js';
import { findDealsByAgent } from '../db/repositories/deals.js';
import { sweepUpcomingDeadlines } from '../db/repositories/deadlines.js';
import { renderPreferenceBlock } from './preferences.js';
import { renderUserContextBlock } from './userContext.js';
import type { StoredMessage, UserProfile } from '../db/types.js';

// stripScopeSections now lives in userContext.ts (so the shared renderer can reuse it without a
// circular import). Re-exported here to keep the historical import path stable.
export { stripScopeSections } from './userContext.js';

const THROTTLE_MS = 2 * 60 * 1000; // refresh a dossier at most this often
const lastUpdate = new Map<string, number>();

// How long a stashed Ops result stays usable for follow-ups before Convo should re-delegate.
const RECENT_RESEARCH_TTL_MS = 45 * 60 * 1000;
const RECENT_RESEARCH_MAX_CHARS = 600;

// How long a "Maria asked a steering question after a thin look" marker stays live. The agent's
// reply within this window is treated as the answer to that question (Convo re-delegates a refined
// second look). Exported so the Convo delegate path computes the same freshness/attempt bump.
export const PENDING_CLARIFICATION_TTL_MS = 30 * 60 * 1000;

// How long a Judge-flagged email stays in Convo's context so it can field the follow-up
// ("yes, remind me") with the real facts (deadline/subject), not the chat thread. 12h so a
// quiet-hours flag held overnight and voiced at ~8am still has context when they reply.
const PENDING_EMAIL_TTL_MS = 12 * 60 * 60 * 1000;
const PENDING_EMAIL_SHOW = 3; // render at most the few most-recent flagged emails

interface RecentResearch { request?: string; kind?: string; summary?: string; at?: number }
interface PendingClarificationCtx { request?: string; kind?: string; attempt?: number; at?: number; missingFields?: string[] }
interface PendingEmailContext {
  emailId?: string; from?: string; subject?: string; summary?: string; severity?: string;
  category?: string; deadlineDate?: string | null; deadlineLabel?: string | null;
  suggestReminder?: boolean; surfacedAt?: number;
}

/** Coarse "how long ago" from an epoch-seconds timestamp, for relationship warmth (not facts). */
function formatAgo(epochSeconds: number | undefined): string | null {
  if (!epochSeconds || !Number.isFinite(epochSeconds)) return null;
  const sec = Math.floor(Date.now() / 1000) - epochSeconds;
  if (sec < 60) return 'just now';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} minute${min === 1 ? '' : 's'} ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} hour${hr === 1 ? '' : 's'} ago`;
  const day = Math.floor(hr / 24);
  if (day === 1) return 'yesterday';
  if (day < 7) return `${day} days ago`;
  const wk = Math.floor(day / 7);
  if (wk < 5) return `~${wk} week${wk === 1 ? '' : 's'} ago`;
  const mo = Math.floor(day / 30);
  if (mo < 12) return `~${mo} month${mo === 1 ? '' : 's'} ago`;
  const yr = Math.floor(day / 365);
  return `~${yr} year${yr === 1 ? '' : 's'} ago`;
}

/**
 * Convo-only: how long you've known them (tenure) and roughly when you last saw them — so the
 * front line can treat a long-time contact like a regular and welcome a brand-new one lightly.
 * NOT injected into the other agents. "last seen" tracks the last time we saved something about
 * them, so keep it soft context, never a hard fact.
 */
function renderTenure(profile: UserProfile | null): string {
  if (!profile) return '';
  const first = formatAgo(profile.firstSeen);
  if (!first) return '';
  // Only mention "last seen" when it's meaningfully more recent than first contact (> ~1 day).
  const last = formatAgo(profile.lastSeen);
  const showLast = last && profile.lastSeen - profile.firstSeen > 86400;
  const line = showLast ? `First seen ${first}; last seen ${last}.` : `First seen ${first}.`;
  return `## How long you've known them\n${line}\nThis is soft context for warmth only — a long-time contact is a regular, a brand-new one gets a lighter touch. Don't recite these dates back to them.`;
}

/** Assemble the memory + recent-context block injected into the Convo system prompt. */
export async function buildContextBlock(handle: string): Promise<string> {
  const [memory, profile, deals, upcoming] = await Promise.all([
    getMemory(handle),
    getUserProfile(handle),
    findDealsByAgent(handle),
    sweepUpcomingDeadlines(handle, 72),
  ]);

  const prefs = memory?.prefs ?? {};

  // Identity + how-to-address + structured prefs + dossier facts come from the shared renderer (the
  // same block every user-facing agent gets). Directives are appended LAST, below, for recency.
  const parts: string[] = [renderUserContextBlock(memory, profile, { includeDirectives: false })];

  // Convo-only: how long you've known them (tenure/recency), for relationship warmth.
  const tenure = renderTenure(profile);
  if (tenure) parts.push(tenure);

  // Active-deals snapshot so Maria has cross-deal awareness without always delegating.
  if (deals.length) {
    const active = deals
      .filter(d => d.status !== 'closed' && d.status !== 'dead')
      .slice(0, 8)
      .map(d => `- ${d.addressLine1}${d.nickname ? ` ("${d.nickname}")` : ''}, ${d.status}${d.closingDate ? `, closing ${d.closingDate}` : ''}`);
    if (active.length) parts.push(`## Their active deals\n${active.join('\n')}`);
  }
  if (upcoming.length) {
    const lines = upcoming.slice(0, 8).map(d => `- ${d.dealAddress}: ${d.kind} due ${d.dueAt.slice(0, 10)}`);
    parts.push(`## Deadlines in the next 72h\n${lines.join('\n')}`);
  }

  // Recent research: the raw Ops result we just voiced. Injected while fresh so Convo can
  // answer same-topic follow-ups directly instead of re-delegating (see convo Context.md).
  const rr = prefs.recent_research as RecentResearch | undefined;
  if (rr?.summary && typeof rr.at === 'number' && Date.now() - rr.at <= RECENT_RESEARCH_TTL_MS) {
    const summary = String(rr.summary).slice(0, RECENT_RESEARCH_MAX_CHARS);
    // Framed as answer-what-they-ASK, never "re-deliver": the delivered parts are already on the
    // user's screen (settled ground), and an ack/comment after delivery must get a beat, not a
    // re-statement of this block in fresh words (the §7.8 re-assert failure).
    parts.push(`## Recent research (you already delivered the answer from this — it's on their screen)\nthey asked: "${rr.request ?? ''}"\n${summary}\nUse this ONLY to answer a NEW question they actually ask about it. Never re-deliver or re-summarize what you already told them — that part is settled ground.`);
  }

  // Pending clarification: you recently asked the agent a steering question because a look came
  // back thin (they never heard it was thin). Their next message is almost certainly them
  // narrowing that ask — so re-run the look, don't answer from memory or treat it as a new topic.
  const pc = prefs.pending_clarification as PendingClarificationCtx | undefined;
  if (pc?.request && typeof pc.at === 'number' && Date.now() - pc.at <= PENDING_CLARIFICATION_TTL_MS) {
    const asked = pc.missingFields?.length ? `\nYou specifically asked them for: ${pc.missingFields.join('; ')}.` : '';
    parts.push(`## You just asked them to narrow something down (their next reply likely answers it)\nA recent look at "${pc.request}" came back thin, so you asked them a quick steering question instead of telling them.${asked}\nWhen they reply, treat it as them narrowing THAT ask. delegate_to_ops again with the original ask plus what they just clarified, combined. Do NOT answer it from memory, and do NOT treat it as a brand-new topic. If they clearly changed the subject instead, handle the new thing normally.`);
  }

  // Emails the Judge recently flagged to them, unprompted. This is the FACT channel for the
  // follow-up (e.g. "yes, remind me 2 days before") — the deadline/subject come from here, not
  // the chat thread. A batch can surface more than one, so we keep a short list; match the one
  // the agent means. If they want a reminder, use schedule_automation with these facts.
  const flagged = (Array.isArray(prefs.pending_email_contexts) ? (prefs.pending_email_contexts as PendingEmailContext[]) : [])
    .filter(pe => pe?.summary && typeof pe.surfacedAt === 'number' && Date.now() - pe.surfacedAt <= PENDING_EMAIL_TTL_MS)
    .slice(-PENDING_EMAIL_SHOW)
    .reverse();
  if (flagged.length) {
    const items = flagged.map(pe => {
      const due = pe.deadlineDate ? ` — deadline: ${pe.deadlineLabel ? `${pe.deadlineLabel} ` : ''}${pe.deadlineDate}` : '';
      return `- from ${pe.from ?? '(unknown)'}, "${pe.subject ?? ''}": ${pe.summary}${due}`;
    }).join('\n');
    parts.push(`## Emails you just flagged to them (use these facts for the follow-up, not the chat)\n${items}\nif they want a reminder, set it with schedule_automation using the matching deadline/subject.`);
  }

  // User preferences (free-form learned directives). LAST in the block so it sits in the
  // recency zone; the persona's hard rules stay anchored at the top and outrank these.
  const prefBlock = renderPreferenceBlock(prefs);
  if (prefBlock) parts.push(prefBlock);

  return parts.join('\n\n');
}

/**
 * Refresh the durable dossier from recent conversation. Async + throttled; never
 * blocks a turn. A cheap Haiku pass merges new durable facts into the existing doc.
 */
export async function updateDossier(handle: string, recent: StoredMessage[]): Promise<void> {
  const now = Date.now();
  if (now - (lastUpdate.get(handle) ?? 0) < THROTTLE_MS) return;
  lastUpdate.set(handle, now);

  try {
    const memory = await getMemory(handle);
    const transcript = recent.slice(-12).map(m => `${m.role}: ${m.content}`).join('\n');
    if (!transcript.trim()) return;

    const res = await callLLM({
      role: 'classify',
      maxTokens: 600,
      system: `You maintain a concise markdown dossier of durable facts ABOUT THE USER (a real-estate agent by profession), for an assistant to reference. Capture ONLY long-lived facts about the person: name/how they like to be addressed (e.g. a nickname or "call me Chief"), location — ESPECIALLY the US state(s) they do business in (rules differ by state, so always record a state when one surfaces), communication style (e.g. casual/lowercase, brief), brokerage, commission split, market area, preferred lenders/title companies, recurring working habits, and stable personal context.

NEVER record anything about the ASSISTANT's scope, capabilities, or what it can/can't do. Specifically, do NOT write "Scope", "Capabilities", "Out of scope", "in scope", "not my lane", "requires Gmail", "works best with an active deal", or any list of things the assistant does or refuses — the assistant's abilities are defined by its own instructions, NOT learned from conversations, and recording them here corrupts its behavior. Also skip ephemeral chatter, one-off questions, and deal-specific data (that lives elsewhere).

Merge new facts into the existing dossier, dedupe, drop anything contradicted, and DELETE any pre-existing scope/capability/out-of-scope section you find. Keep it under ~250 words. Return ONLY the updated markdown, no preamble.`,
      messages: [{
        role: 'user',
        content: `EXISTING DOSSIER:\n${memory?.dossierMd || '(empty)'}\n\nRECENT CONVERSATION:\n${transcript}\n\nReturn the updated dossier.`,
      }],
      trace: { handle, label: 'dossier_update' },
    });

    const updated = (res.text ?? '').trim();
    if (updated && updated !== (memory?.dossierMd ?? '').trim()) {
      await saveDossier(handle, updated);
      console.log(`[memory] dossier updated for ${handle} (${updated.length} chars)`);
    }
  } catch (err) {
    console.error('[memory] updateDossier failed', err);
  }
}
