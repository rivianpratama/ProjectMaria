import { callLLM } from '../llm/callLLM.js';
import { loadContext } from './loadContext.js';
import { runTask } from './ops/client.js';
import { createConsentLink } from '../oauth/google.js';
import { setPreference } from '../db/repositories/memory.js';
import { redactInternalTools } from './guardrails.js';
import { record } from '../diagnostics/trace.js';
import type { ReplyTo } from '../webhook/types.js';
import type { OpsTask, OpsResult } from './types.js';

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
    const res = await callLLM({
      role: 'convo',
      system: loadContext('composer'),
      maxTokens: 400,
      messages: [{ role: 'user', content: instruction }],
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
