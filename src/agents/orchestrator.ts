import { callLLM } from '../llm/callLLM.js';
import { loadContext } from './loadContext.js';
import { runTask } from './ops/client.js';
import { createConsentLink } from '../oauth/google.js';
import { setPreference } from '../db/repositories/memory.js';
import { buildPreferenceBlock } from '../memory/preferences.js';
import { getConversation } from '../state/conversation.js';
import { createAutomation } from '../db/repositories/automations.js';
import { isValidCron } from '../pipeline/cron.js';
import { redactInternalTools } from './guardrails.js';
import { record } from '../diagnostics/trace.js';
import type { ReplyTo } from '../webhook/types.js';
import type { LlmMessage } from '../llm/types.js';
import type { OpsTask, OpsResult } from './types.js';

// Shape Ops may (optionally) surface in result.data to request proactive follow-ups.
// The primary path is Ops' schedule_followup tool (writes directly); this is a
// defensive, future-proof second path that stays a no-op until data.followups exists.
interface FollowupSpec {
  instruction: string;
  fireAt?: string;
  cron?: string;
  needsOps?: boolean;
  opsKind?: string;
  timezone?: string;
  title?: string;
  dedupeKey?: string;
}

async function materializeFollowups(result: OpsResult, task: OpsTask): Promise<void> {
  const raw = (result.data as { followups?: unknown } | undefined)?.followups;
  if (!Array.isArray(raw)) return;
  for (const f of raw as FollowupSpec[]) {
    if (!f?.instruction) continue;
    // Normalize: an empty-string cron is "no cron", not a cron job (avoids a
    // schedule_kind='once' row carrying cron='' that fails the DB CHECK).
    const cron = typeof f.cron === 'string' && f.cron.trim() ? f.cron.trim() : null;
    const timezone = f.timezone ?? 'America/Chicago';
    const common = {
      agentHandle: task.agentHandle, chatId: task.chatId, source: 'ops' as const,
      title: f.title ?? null, instruction: f.instruction,
      needsOps: f.needsOps === true, opsKind: f.opsKind ?? null,
      timezone, respectQuietHours: true, dedupeKey: f.dedupeKey ?? null,
    };
    try {
      if (cron) {
        if (!isValidCron(cron, timezone)) { console.error('[orchestrator] followup skipped: invalid cron', cron); continue; }
        await createAutomation({ ...common, scheduleKind: 'cron', cron });
      } else {
        const ts = f.fireAt ? Date.parse(f.fireAt) : NaN;
        if (Number.isNaN(ts) || ts <= Date.now()) { console.error('[orchestrator] followup skipped: missing/past fireAt'); continue; }
        await createAutomation({ ...common, scheduleKind: 'once', nextRunAt: new Date(ts).toISOString() });
      }
    } catch (err) {
      console.error('[orchestrator] failed to materialize followup', err);
    }
  }
}

export type SendFollowUp = (chatId: string, text: string, opts?: { replyTo?: ReplyTo }) => Promise<void>;

/**
 * Re-voice Ops' accurate summary in Maria's warm texting voice WITHOUT changing
 * any fact, date, dollar amount, name, or address. Splits into --- bubbles.
 */
async function composeFollowUp(result: OpsResult, chatId: string, handle: string): Promise<string> {
  // The composer persona (src/agents/composer/Context.md) carries all the HOW —
  // fidelity rules, bubble splitting, the three branches, voice. The user message
  // just hands over the result and names which branch it is.
  const instruction = result.status === 'needs_auth'
    ? `RESULT TYPE: branch 2 — the request needs their Gmail, which isn't connected.\nRead-only consent link (relay verbatim, on its own line): ${result.authUrl}`
    : result.status === 'ok'
      ? `RESULT TYPE: branch 1 — a verified answer. Relay it.\n\n${result.summary}`
      : `RESULT TYPE: branch 3 — it didn't fully land (${result.status}).\n\n${result.summary}`;

  try {
    // Recent history for VOICE/continuity only — so the late reply reads like the
    // same Maria. Facts still come ONLY from `instruction` (the verified result),
    // placed last; the composer persona enforces "history is not a fact source".
    const history = await getConversation(chatId);
    const messages: LlmMessage[] = [
      ...history.slice(-10).map(m => ({ role: m.role, content: m.content })),
      { role: 'user', content: instruction },
    ];
    // Honor the agent's style preferences when re-voicing (override style only, never fidelity).
    const prefBlock = await buildPreferenceBlock(handle);
    const system = prefBlock ? `${loadContext('composer')}\n\n${prefBlock}` : loadContext('composer');
    const res = await callLLM({
      role: 'convo',
      system,
      maxTokens: 400,
      messages,
      trace: { chatId, handle, taskId: result.taskId, label: 'composer' },
    });
    return res.text || result.summary;
  } catch (err) {
    console.error('[orchestrator] composeFollowUp failed', err);
    // Fall back to the raw summary (plus link if needed) so the user still hears back.
    return result.status === 'needs_auth' && result.authUrl
      ? `i need access to your gmail for that\n---\ntap to connect (read-only):\n${result.authUrl}`
      : result.summary;
  }
}

/**
 * Fire-and-forget: run the delegated Ops task, then send a re-voiced follow-up.
 * Never rejects: all errors are handled so the floating promise is safe.
 */
export async function runOpsAndFollowUp(task: OpsTask, sendFollowUp: SendFollowUp): Promise<void> {
  try {
    record({
      type: 'delegation', chatId: task.chatId, handle: task.agentHandle, taskId: task.id,
      label: `delegate:${task.kind}`, detail: { request: task.request, metaPrompt: task.metaPrompt, addressHint: task.addressHint, dealHint: task.dealHint },
    });
    const result = await runTask(task);

    if (result.status === 'needs_auth' && !result.authUrl) {
      result.authUrl = await createConsentLink(task.agentHandle, task.chatId, {
        kind: 'reply_in_chat', chatId: task.chatId, agentHandle: task.agentHandle, request: task.request,
      });
    }

    // Stash the raw research so Convo can answer same-topic follow-ups without re-delegating
    // (buildContextBlock injects it while fresh). Fire-and-forget; never blocks the reply.
    if (result.status === 'ok') {
      // Scrub internal tool names from the summary before stashing: recent_research is
      // injected back into Convo's user-facing prompt, so this keeps the brand out of the
      // model's own context (the facts/numbers it needs for follow-ups are untouched).
      void setPreference(task.agentHandle, 'recent_research', {
        request: task.request, kind: task.kind, summary: redactInternalTools(result.summary), at: Date.now(),
      }).catch(err => console.error('[orchestrator] failed to persist recent_research', err));

      // Materialize any structured follow-ups Ops surfaced (defensive; Ops' own
      // schedule_followup tool already writes directly during its loop). Never blocks.
      void materializeFollowups(result, task).catch(err => console.error('[orchestrator] materializeFollowups failed', err));
    }

    const text = await composeFollowUp(result, task.chatId, task.agentHandle);
    // Anchor the out-of-band answer to the user's original question so the late reply is clearly threaded.
    await sendFollowUp(task.chatId, text, task.replyToMessageId ? { replyTo: { message_id: task.replyToMessageId } } : undefined);
  } catch (err) {
    console.error('[orchestrator] runOpsAndFollowUp failed', err);
    try {
      await sendFollowUp(task.chatId, "ran into a snag pulling that up, mind trying again in a bit?");
    } catch { /* give up silently */ }
  }
}
