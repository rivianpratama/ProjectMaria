import { callLLM } from '../../llm/callLLM.js';
import { loadContext } from '../loadContext.js';
import { toolsForKind, runOpsTool, webSearchForKind, OPS_WEB_SEARCH_MAX_USES } from './tools.js';
import type { OpsTask, OpsResult } from '../types.js';
import type { LlmMessage, LlmContentBlock } from '../../llm/types.js';

const OPS_CONTEXT = loadContext('ops');
const MAX_STEPS = 6;

function buildTaskPrompt(task: OpsTask): string {
  const hints = [
    task.addressHint ? `address hint: ${task.addressHint}` : '',
    task.dealHint ? `deal hint: ${task.dealHint}` : '',
  ].filter(Boolean).join('\n');
  const meta = task.metaPrompt
    ? `\nBrief from the front-line assistant (your primary instruction):\n${task.metaPrompt}\n`
    : '';
  return `Agent handle: ${task.agentHandle}\nTask kind: ${task.kind}\n${hints}${meta}\nThe agent asked: "${task.request}"\n\nGather what you need with the tools (if any), persist anything durable, then write the ANSWER/SOURCE/FLAGS summary.`;
}

/** Execute one delegated task end to end. Plain-text tool threading keeps the loop provider-agnostic. */
export async function runTask(task: OpsTask): Promise<OpsResult> {
  // Vision escalation: no tools, just re-examine the image(s) with Opus.
  if (task.kind === 'vision_escalation') {
    const content: LlmContentBlock[] = [
      { type: 'text', text: `${task.request}\n\nGive a careful, accurate read. If this is an electrical panel, foundation crack, or anything safety-related, be explicit about risk and recommend the right licensed professional.` },
      ...(task.imageUrls ?? []).map((url): LlmContentBlock => ({ type: 'image', url })),
    ];
    try {
      const res = await callLLM({ role: 'ops', system: OPS_CONTEXT, maxTokens: 1024, messages: [{ role: 'user', content }], trace: { chatId: task.chatId, handle: task.agentHandle, taskId: task.id, label: 'ops:vision' } });
      return { taskId: task.id, kind: task.kind, status: 'ok', summary: res.text ?? 'could not read the photo' };
    } catch (err) {
      console.error('[ops] vision_escalation failed', err);
      return { taskId: task.id, kind: task.kind, status: 'error', summary: 'failed to analyze the photo' };
    }
  }

  const tools = toolsForKind(task.kind);
  const enableWebSearch = webSearchForKind(task.kind);
  const messages: LlmMessage[] = [{ role: 'user', content: buildTaskPrompt(task) }];

  try {
    for (let step = 0; step < MAX_STEPS; step++) {
      const res = await callLLM({ role: 'ops', system: OPS_CONTEXT, tools, messages, enableWebSearch, webSearchMaxUses: OPS_WEB_SEARCH_MAX_USES, trace: { chatId: task.chatId, handle: task.agentHandle, taskId: task.id, label: `ops:step${step}` } });

      if (res.toolCalls.length === 0) {
        return { taskId: task.id, kind: task.kind, status: 'ok', summary: res.text ?? 'no result' };
      }

      messages.push({ role: 'assistant', content: res.text ?? '(running tools)' });

      const lines: string[] = [];
      for (const call of res.toolCalls) {
        const outcome = await runOpsTool(call.name, call.input, task);
        if (outcome.needsAuth) {
          return { taskId: task.id, kind: task.kind, status: 'needs_auth', summary: 'I need access to your Gmail to answer that.' };
        }
        lines.push(`TOOL ${call.name} RESULT:\n${outcome.result}`);
      }
      messages.push({
        role: 'user',
        content: `${lines.join('\n\n')}\n\nUsing these results, either call another tool or write the final ANSWER/SOURCE/FLAGS summary now.`,
      });
    }
    // Ran out of steps, ask for a best-effort summary with no tools.
    const final = await callLLM({ role: 'ops', system: OPS_CONTEXT, messages: [...messages, { role: 'user', content: 'Write your best ANSWER/SOURCE/FLAGS summary now from what you have.' }], trace: { chatId: task.chatId, handle: task.agentHandle, taskId: task.id, label: 'ops:final' } });
    return { taskId: task.id, kind: task.kind, status: 'ok', summary: final.text ?? 'no result' };
  } catch (err) {
    console.error('[ops] runTask failed', err);
    return { taskId: task.id, kind: task.kind, status: 'error', summary: 'ran into a problem completing that' };
  }
}
