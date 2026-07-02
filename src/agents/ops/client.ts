import { callLLM } from '../../llm/callLLM.js';
import { fetchImageAsDataUrl } from '../../llm/inlineImages.js';
import { loadContext } from '../loadContext.js';
import { toolsForKind, primaryToolNamesForKind, runOpsTool, webSearchForKind, OPS_WEB_SEARCH_MAX_USES } from './tools.js';
import type { OpsTask, OpsResult } from '../types.js';
import type { LlmMessage, LlmContentBlock } from '../../llm/types.js';

// Room for real multi-source chains (docs -> search -> read -> extract -> cross-check) now that
// kinds carry wider toolsets; the final no-tools summary turn still backstops step exhaustion.
const MAX_STEPS = 8;

function buildTaskPrompt(task: OpsTask): string {
  const hints = [
    task.addressHint ? `address hint: ${task.addressHint}` : '',
    task.dealHint ? `deal hint: ${task.dealHint}` : '',
  ].filter(Boolean).join('\n');
  const primary = primaryToolNamesForKind(task.kind);
  const emphasis = primary.length
    ? `\nPrimary tools for this kind: ${primary.join(', ')} — start there, but use any other tool you have when the question needs it.`
    : '';
  const meta = task.metaPrompt
    ? `\nBrief from the front-line assistant (your primary instruction):\n${task.metaPrompt}\n`
    : '';
  return `User handle: ${task.agentHandle}\nTask kind: ${task.kind}${emphasis}\n${hints}${meta}\nThe user asked: "${task.request}"\n\nGather what you need with the tools (if any), persist anything durable, then write the ANSWER/SOURCE/FLAGS summary.`;
}

/** Execute one delegated task end to end. Plain-text tool threading keeps the loop provider-agnostic. */
export async function runTask(task: OpsTask): Promise<OpsResult> {
  // Vision escalation: no tools, just re-examine the image(s) with Opus.
  if (task.kind === 'vision_escalation') {
    // Inline the images up front. Messaging-CDN URLs (Linq) expire quickly and aren't reliably
    // fetchable by the model provider — a dead URL would make the model "analyze" an image it
    // can't see. If none of the images can be fetched, fail honestly so the composer's miss
    // beat asks the user to resend, instead of shipping a hallucinated read.
    const urls = task.imageUrls ?? [];
    const imageBlocks: LlmContentBlock[] = [];
    for (const url of urls) {
      const dataUrl = url.startsWith('data:') ? url : await fetchImageAsDataUrl(url);
      if (dataUrl) imageBlocks.push({ type: 'image', url: dataUrl });
      else console.warn(`[ops] vision_escalation: image no longer fetchable (${url.slice(0, 80)})`);
    }
    if (urls.length && !imageBlocks.length) {
      return { taskId: task.id, kind: task.kind, status: 'error', summary: 'could not read the photo' };
    }
    const content: LlmContentBlock[] = [
      { type: 'text', text: `${task.request}\n\nGive a careful, accurate read. If this is an electrical panel, foundation crack, or anything safety-related, be explicit about risk and recommend the right licensed professional.` },
      ...imageBlocks,
    ];
    try {
      const res = await callLLM({ role: 'ops', system: loadContext('ops'), maxTokens: 1024, messages: [{ role: 'user', content }], trace: { chatId: task.chatId, handle: task.agentHandle, taskId: task.id, label: 'ops:vision' } });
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
      const res = await callLLM({ role: 'ops', system: loadContext('ops'), tools, messages, enableWebSearch, webSearchMaxUses: OPS_WEB_SEARCH_MAX_USES, trace: { chatId: task.chatId, handle: task.agentHandle, taskId: task.id, label: `ops:step${step}` } });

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
    const final = await callLLM({ role: 'ops', system: loadContext('ops'), messages: [...messages, { role: 'user', content: 'Write your best ANSWER/SOURCE/FLAGS summary now from what you have.' }], trace: { chatId: task.chatId, handle: task.agentHandle, taskId: task.id, label: 'ops:final' } });
    return { taskId: task.id, kind: task.kind, status: 'ok', summary: final.text ?? 'no result' };
  } catch (err) {
    console.error('[ops] runTask failed', err);
    return { taskId: task.id, kind: task.kind, status: 'error', summary: 'ran into a problem completing that' };
  }
}
