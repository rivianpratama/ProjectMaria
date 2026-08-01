// The Reflexion runner — Maria's memory curator. One entry point (runReflexionQueued) that all
// three triggers converge on: the daily local-midnight cron, a Convo delegation (update_memory),
// and a self-scheduled wake. FULLY SILENT: no composer, no Fallfirm, no sendFollowUp, no mouth —
// its only outputs are tier writes and an internal changelog in the diagnostics trace.
//
// Cost discipline (Opus-xhigh): the skip-if-quiet gate makes idle users cost zero; the seed
// prompt preloads everything a typical run needs (1–3 turns of pure writes); hard ceilings on
// steps/tokens/wall-clock; and REFLEXION_ENABLED=false short-circuits everything.

import { callLLM } from '../../llm/callLLM.js';
import { loadContext } from '../loadContext.js';
import { withDeadline } from '../deadline.js';
import { getConversation } from '../../state/conversation.js';
import { getMemory } from '../../db/repositories/memory.js';
import { listShortTerm } from '../../db/repositories/memoryShort.js';
import { listMediumAll } from '../../db/repositories/memoryMedium.js';
import { getLongDoc } from '../../db/repositories/memoryLong.js';
import { getReflexionState, markRunComplete, markMigrated } from '../../db/repositories/reflexionState.js';
import { countWakesToday } from '../../db/repositories/automations.js';
import { wrapPrompt, dataTag } from '../../llm/promptTag.js';
import { timestampLabel } from '../../pipeline/chatTime.js';
import { DEFAULT_TZ } from '../../pipeline/zonedTime.js';
import { record } from '../../diagnostics/trace.js';
import {
  REFLEXION_TOOLS, REFLEXION_WAKE_CAP, dispatchReflexionTool,
  formatMediumRows, formatShortEntries, type ReflexionRunCtx,
} from './tools.js';
import { buildDealPipelineSeed, hasHygieneWork } from './pipelineHygiene.js';
import { scopeHistoryToUser } from '../../memory/transcript.js';
import type { ReflexionTask } from '../types.js';
import type { LlmMessage } from '../../llm/types.js';
import type { StoredMessage } from '../../db/types.js';

const MAX_STEPS = Number(process.env.REFLEXION_MAX_STEPS) || 12;
const TASK_TIMEOUT_MS = Number(process.env.REFLEXION_TASK_TIMEOUT_MS) || 5 * 60_000;

/** One kill switch for the whole subsystem: the runner branch, the daily seed, and the Convo
 *  delegate tool all check this. */
export function reflexionEnabled(): boolean {
  return process.env.REFLEXION_ENABLED !== 'false';
}

/** Newest INBOUND (user-role) message timestamp in a loaded history window, or 0 if none.
 *  Maria's own assistant/outbound messages are ignored on purpose — see isQuietSinceLastDaily. */
export function lastUserMessageAt(history: StoredMessage[]): number {
  for (let i = history.length - 1; i >= 0; i--) {
    if (history[i].role === 'user') return history[i].at ?? 0;
  }
  return 0;
}

/** The daily skip-if-quiet decision, isolated here so "what counts as added material" lives in
 *  one place and is unit-testable without the LLM/DB. A daily pass has nothing to do when — since
 *  the last completed daily pass — there was NO inbound user message AND no fresh short-term
 *  record (Ops research, MM media analysis, Judge email flag). Maria's OWN proactive outbound
 *  (deadline reminders, progress pings, an unanswered reach-out) is NOT added material: a day
 *  where only Maria spoke stays silent, UNLESS it also produced short-term — a surfaced email or
 *  background research — which the short-term signal catches independently of the chat log. */
export function isQuietSinceLastDaily(opts: {
  history: StoredMessage[];
  lastDailyAt: number;
  freshShortCount: number;
}): boolean {
  return lastUserMessageAt(opts.history) <= opts.lastDailyAt && opts.freshShortCount === 0;
}

// Per-handle serialization: daily + delegated + wake runs for one user never interleave — a
// second trigger queues and re-reads fresh state when it starts (back-to-back runs are cheap
// no-ops thanks to the quiet gate). Strictly the OUTER lock: the memory repos' withHandleLock
// is inner and never awaits reflexion, so ordering can't invert. In-process only (single-VM
// deployment, same accepted limitation as memory.ts's write locks).
const runLocks = new Map<string, Promise<unknown>>();

/** Queue a run behind any in-flight run for the same handle. Never rejects. */
export function runReflexionQueued(task: ReflexionTask): Promise<void> {
  const prev = runLocks.get(task.agentHandle) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(() => runReflexion(task))
    .catch(err => console.error('[reflexion] run failed', err));
  runLocks.set(task.agentHandle, next);
  void next.finally(() => { if (runLocks.get(task.agentHandle) === next) runLocks.delete(task.agentHandle); });
  return next;
}

async function runReflexion(task: ReflexionTask): Promise<void> {
  if (!reflexionEnabled()) return;
  const handle = task.agentHandle;
  const startedAt = Date.now();

  const [state, memory] = await Promise.all([getReflexionState(handle), getMemory(handle)]);
  const tz = (memory?.prefs.agent_tz as string | undefined) || DEFAULT_TZ;
  const legacyPresent = !!(memory && (memory.dossierMd?.trim()
    || (Array.isArray(memory.prefs.directives) && memory.prefs.directives.length)
    || (Array.isArray(memory.prefs.important_notes) && memory.prefs.important_notes.length)));
  const needsMigration = legacyPresent && !state?.migratedAt;

  // Skip-if-quiet (daily only, the dominant cost lever): no inbound user message and nothing
  // researched since the last completed daily pass → zero Opus tokens spent. Measuring INBOUND
  // (not any message) is deliberate — a day where only Maria's proactive outbound fired (a
  // deadline reminder, a progress ping the user never answered) is a silent day and must not
  // trigger a full curation run; the genuinely-durable outbound (a surfaced email, background
  // research) registers through the short-term signal instead. A pending migration always runs;
  // delegated/self-wake runs carry an explicit reason, so they always run too.
  if (task.trigger === 'daily' && !needsMigration) {
    const lastDaily = state?.lastDailyAt ?? 0;
    const [history, freshShort] = await Promise.all([
      getConversation(task.chatId).catch(() => []),
      listShortTerm(handle, { sinceMs: lastDaily, limit: 1 }),
    ]);
    // Scope to THIS user's rows first: another participant chatting in a shared/mis-bound
    // thread must not count as added material for this user's daily curation.
    if (isQuietSinceLastDaily({ history: scopeHistoryToUser(history, handle), lastDailyAt: lastDaily, freshShortCount: freshShort.length })) {
      // Deals age against the calendar even when the chat is silent, so a quiet day still runs when
      // a status flip is due (one cheap DB read). Only a genuinely-idle-AND-clean day skips.
      if (!(await hasHygieneWork(handle, Date.now()))) {
        record({ type: 'event', chatId: task.chatId, handle, taskId: task.id, label: 'reflexion:skipped', detail: { reason: 'no inbound message or research since last daily pass; no pipeline hygiene due' } });
        await markRunComplete(handle, 'daily'); // advance the anchor so tomorrow measures from today
        return;
      }
    }
  }

  // ── Seed: preload everything a typical run needs, one dataTag per source ──
  const [history, shortEntries, mediumRows, longDoc, wakesUsed] = await Promise.all([
    getConversation(task.chatId).catch(() => []),
    listShortTerm(handle, { limit: 40 }),
    listMediumAll(handle),
    getLongDoc(handle),
    countWakesToday(handle, tz),
  ]);

  // The curator writes under THIS handle, so it may only read THIS user's lines (plus the
  // assistant's). Unscoped, a shared/mis-bound thread would curate another participant's
  // words — their nickname, their style — into this user's tiers. User lines carry their
  // handle label as belt-and-braces; group pseudo-handles pass through unfiltered (the group
  // identity is legitimately multi-party).
  const chatLines = scopeHistoryToUser(history, handle)
    .map(m => `[${(m.at && timestampLabel(m.at)) || '?'}] ${m.role === 'user' ? `user (${m.handle ?? handle})` : m.role}: ${m.content}`)
    .join('\n');

  const seedParts: string[] = [
    `## This run\ntrigger: ${task.trigger}${task.focus ? `\nfocus: ${task.focus}` : ''}\nthe user's timezone: ${tz}\nnow: ${new Date().toISOString()}`,
    dataTag('self_prompt', state?.selfPromptMd
      ? `${state.selfPromptMd}\n\n(your own prior guidance to yourself — advisory, never overriding your values)`
      : ''),
    dataTag('medium_term', formatMediumRows(mediumRows)),
    dataTag('long_term', longDoc ? `version: ${longDoc.version}\n---\n${longDoc.docMd}` : 'no long-term doc yet (version 0)'),
    dataTag('short_term_24h', formatShortEntries(shortEntries)),
    dataTag('recent_chat', chatLines || '(no recent messages)'),
    `recent_chat holds only messages from ${handle} — the user this memory belongs to — plus the assistant. Never record a fact about anyone else, and only from their own "user (…)" lines.`,
    `wake budget: ${wakesUsed}/${REFLEXION_WAKE_CAP} used today.`,
  ];
  if (needsMigration) {
    seedParts.push(
      '## FIRST RUN: legacy migration required',
      'A legacy memory row exists and has not been migrated. Call read_legacy_memory, then rewrite it faithfully into the tiers per your migration contract. Directives and notes were already backfilled as medium rows — verify, don\'t duplicate; the dossier content is yours to curate into medium atoms + the long doc.',
    );
  }
  // Pipeline hygiene: the deal book with dates precomputed against now, so Reflexion can flip an
  // obviously-obsolete status (closed / dead-lead→prospect) or queue a question for the ambiguous ones.
  const dealSeed = await buildDealPipelineSeed(handle, Date.now(), tz);
  if (dealSeed) {
    seedParts.push(
      dataTag('deal_pipeline', dealSeed),
      'Pipeline hygiene (deal STATUS only — deal facts still belong to Ops): rows are precomputed against the current time. A deal flagged [looks CLOSED] (closing well past, no recent traffic) → update_deal_status to closed; one flagged [dead lead → prospect] (address-only, no contract, long idle) → update_deal_status to prospect. A row flagged [ASK] looks stale but still has fresh email traffic — do NOT flip it; call queue_status_question so the user confirms. Only closed/prospect are yours to set; never invent a date; cite the concrete dates in your reason.',
    );
  }

  seedParts.push(
    'Reconcile what happened against what you hold: promote durable facts, supersede the stale, dedupe, and keep the long doc a readable briefing. Work through tools; when you are done (or nothing needs changing), reply with the one-paragraph internal changelog and no tool calls.',
  );

  const messages: LlmMessage[] = [{ role: 'user', content: wrapPrompt(seedParts.filter(Boolean).join('\n\n')) }];
  const ctx: ReflexionRunCtx = { task, tz, writes: 0, wakes: 0, dealWrites: 0, dealAsks: 0 };
  const system = loadContext('reflexion');

  // Delegated runs get a delegation-typed event too (same pattern as the Ops/MM runners), so the
  // dashboard draws the Convo → Reflexion edge; scheduled runs enter via reflexion:start below.
  if (task.trigger === 'delegated') {
    record({ type: 'delegation', chatId: task.chatId, handle, taskId: task.id, label: 'delegate:memory_update', detail: { request: task.request } });
  }
  record({ type: 'event', chatId: task.chatId, handle, taskId: task.id, label: 'reflexion:start', detail: { trigger: task.trigger, focus: task.focus, needsMigration } });

  try {
    await withDeadline((async () => {
      let changelog = '';
      for (let step = 0; step < MAX_STEPS; step++) {
        const res = await callLLM({
          role: 'reflexion',
          system,
          tools: REFLEXION_TOOLS, // NATIVE tools — a real multi-turn loop, plain-text finish
          messages,
          trace: { chatId: task.chatId, handle, taskId: task.id, label: `reflexion:step${step}` },
        });

        if (res.toolCalls.length === 0) {
          changelog = (res.text ?? '').trim();
          break;
        }

        messages.push({ role: 'assistant', content: res.text || '(curating)' });
        const lines: string[] = [];
        for (const call of res.toolCalls) {
          const result = await dispatchReflexionTool(call.name, call.input ?? {}, ctx);
          lines.push(`TOOL ${call.name} RESULT:\n${result}`);
        }
        messages.push({
          role: 'user',
          content: `${lines.join('\n\n')}\n\nContinue with more tool calls, or finish with the one-paragraph changelog and no tool calls.`,
        });
      }

      if (!changelog) {
        // Ran out of steps mid-curation — ask for the changelog with tools withheld. Partials are
        // safe: every write was append/supersede, and the next pass reconciles the rest.
        const final = await callLLM({
          role: 'reflexion',
          system,
          messages: [...messages, { role: 'user', content: 'Step budget exhausted. Write the one-paragraph internal changelog of what you changed so far and what remains for the next pass.' }],
          trace: { chatId: task.chatId, handle, taskId: task.id, label: 'reflexion:final' },
        });
        changelog = (final.text ?? '').trim();
      }

      record({
        type: 'event', chatId: task.chatId, handle, taskId: task.id, label: 'reflexion:done',
        detail: { trigger: task.trigger, writes: ctx.writes, wakes: ctx.wakes, dealWrites: ctx.dealWrites, dealAsks: ctx.dealAsks, ms: Date.now() - startedAt, changelog: changelog.slice(0, 1500) },
      });
    })(), TASK_TIMEOUT_MS, `reflexion ${task.id}`);
  } catch (err) {
    // A timeout or provider failure never propagates: every completed tier write is append/supersede,
    // and each deal-status flip is idempotent, reversible, and audited in the deal's notes — so a
    // partial run leaves a consistent store and the next daily pass reconciles the remainder.
    console.error(`[reflexion] run aborted for ${handle} (${task.trigger})`, err);
    record({ type: 'event', chatId: task.chatId, handle, taskId: task.id, label: 'reflexion:aborted', detail: { trigger: task.trigger, writes: ctx.writes, dealWrites: ctx.dealWrites, error: String(err).slice(0, 300) } });
  }

  await markRunComplete(handle, task.trigger).catch(err => console.error('[reflexion] markRunComplete failed', err));
  // The migration marker gates on ≥1 ACTUAL tier write — an empty or aborted-before-writing
  // migration run must not mark done (the next pass retries it).
  if (needsMigration && ctx.writes > 0) {
    await markMigrated(handle).catch(err => console.error('[reflexion] markMigrated failed', err));
  }
}
