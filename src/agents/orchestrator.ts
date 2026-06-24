import { callLLM } from '../llm/callLLM.js';
import { loadContext } from './loadContext.js';
import { runTask } from './ops/client.js';
import { createConsentLink } from '../oauth/google.js';
import { record } from '../diagnostics/trace.js';
import type { OpsTask, OpsResult } from './types.js';

const CONVO_CONTEXT = loadContext('convo');

export type SendFollowUp = (chatId: string, text: string) => Promise<void>;

/**
 * Re-voice Ops' accurate summary in Maria's warm texting voice WITHOUT changing
 * any fact, date, dollar amount, name, or address. Splits into --- bubbles.
 */
async function composeFollowUp(result: OpsResult): Promise<string> {
  const instruction = result.status === 'needs_auth'
    ? `The agent asked something that needs their Gmail, which isn't connected. Warmly ask them to tap this link to connect (read-only): ${result.authUrl}\nKeep it short. Include the link verbatim on its own line.`
    : result.status === 'ok'
      ? `Rewrite this verified result in your texting voice. Do NOT add, drop, or alter any fact, name, date, dollar amount, or address. Use "---" to split into short bubbles (~15-20 words each).\n\nRESULT:\n${result.summary}`
      : `The task didn't fully succeed (${result.status}). Tell the agent honestly and warmly, briefly, without inventing data.\n\nDETAIL:\n${result.summary}`;

  try {
    const res = await callLLM({
      role: 'convo',
      system: CONVO_CONTEXT,
      maxTokens: 700,
      messages: [{ role: 'user', content: instruction }],
      trace: { taskId: result.taskId, label: 'convo:followup' },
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
 * Never rejects — all errors are handled so the floating promise is safe.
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

    const text = await composeFollowUp(result);
    await sendFollowUp(task.chatId, text);
  } catch (err) {
    console.error('[orchestrator] runOpsAndFollowUp failed', err);
    try {
      await sendFollowUp(task.chatId, "ran into a snag pulling that up — mind trying again in a bit?");
    } catch { /* give up silently */ }
  }
}
