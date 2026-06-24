// Durable per-agent memory: a living markdown dossier + structured prefs, plus a
// recent/active-deal snapshot. Assembled into the Convo agent's prompt each turn,
// and refreshed asynchronously after replies. (Convo controls Ops, so the dossier
// only needs to live in Convo; Convo passes relevant slices to Ops via meta-prompts.)
import { callLLM } from '../llm/callLLM.js';
import { getMemory, saveDossier } from '../db/repositories/memory.js';
import { findDealsByAgent } from '../db/repositories/deals.js';
import { sweepUpcomingDeadlines } from '../db/repositories/deadlines.js';
import type { StoredMessage } from '../db/types.js';

const THROTTLE_MS = 2 * 60 * 1000; // refresh a dossier at most this often
const lastUpdate = new Map<string, number>();

// How long a stashed Ops result stays usable for follow-ups before Convo should re-delegate.
const RECENT_RESEARCH_TTL_MS = 45 * 60 * 1000;
const RECENT_RESEARCH_MAX_CHARS = 600;

interface RecentResearch { request?: string; kind?: string; summary?: string; at?: number }

// Defense-in-depth: a dossier must never dictate the assistant's scope. Drop any markdown
// section whose heading is about scope/capabilities/out-of-scope so a legacy/poisoned dossier
// (written before updateDossier was hardened) can't make Maria refuse in-scope work.
const SCOPE_HEADING = /scope|capabilit|out of scope|in scope|what (i|she|maria) can/i;
export function stripScopeSections(md: string): string {
  const lines = md.split('\n');
  const out: string[] = [];
  let skipping = false;
  for (const line of lines) {
    const heading = line.match(/^(#{1,6}|\*\*)\s*(.+?)\s*\**\s*$/);
    const isHeading = /^#{1,6}\s/.test(line) || /^\*\*.+\*\*$/.test(line.trim());
    if (isHeading) skipping = SCOPE_HEADING.test(heading?.[2] ?? line);
    if (!skipping) out.push(line);
  }
  return out.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** Assemble the memory + recent-context block injected into the Convo system prompt. */
export async function buildContextBlock(handle: string): Promise<string> {
  const [memory, deals, upcoming] = await Promise.all([
    getMemory(handle),
    findDealsByAgent(handle),
    sweepUpcomingDeadlines(handle, 72),
  ]);

  const parts: string[] = ['## What you remember about this agent'];

  const prefs = memory?.prefs ?? {};
  const prefLines: string[] = [];
  if (prefs.comms_style) prefLines.push(`comms style: ${prefs.comms_style}`);
  if (prefs.brokerage) prefLines.push(`brokerage: ${prefs.brokerage}`);
  if (prefs.commission_split) prefLines.push(`commission split: ${prefs.commission_split}`);
  if (prefs.market_area) prefLines.push(`market area: ${prefs.market_area}`);
  if (prefs.preferred_lender) prefLines.push(`preferred lender: ${prefs.preferred_lender}`);
  if (prefs.preferred_title) prefLines.push(`preferred title co: ${prefs.preferred_title}`);
  if (prefLines.length) parts.push(prefLines.join('\n'));

  const dossierBody = memory?.dossierMd ? stripScopeSections(memory.dossierMd) : '';
  if (dossierBody) parts.push(dossierBody);
  if (!dossierBody && !prefLines.length) parts.push('(nothing yet, youre still getting to know them)');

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
    parts.push(`## Recent research (you just pulled this, reuse it for follow-ups)\nthey asked: "${rr.request ?? ''}"\n${summary}`);
  }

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
      system: `You maintain a concise markdown dossier of durable facts ABOUT A REAL-ESTATE AGENT (the human), for an assistant to reference. Capture ONLY long-lived facts about the person: name/how they like to be addressed, location, communication style (e.g. casual/lowercase, brief), brokerage, commission split, market area, preferred lenders/title companies, recurring working habits, and stable personal context.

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
