// Autonome — the proactive, unprompted Maria. Fired by the scheduler
// (src/pipeline/automations.ts) when an automation comes due, NOT by an inbound
// message. It composes the reach-out in Maria's voice (persona in ./Context.md).
//
// For a plain reminder it voices the stored instruction (branch A). For an
// automation that needs fresh data it first runs the Ops engine (the same
// runTask the reactive Convo->Ops flow uses), then re-voices the verified result
// with composer-grade fidelity (branch B), or reaches out honestly if Ops
// couldn't finish (branch C). It reads recent history for VOICE/continuity only —
// every fact still comes from the stored instruction or the verified result.
import { randomUUID } from 'node:crypto';
import { callLLM } from '../../llm/callLLM.js';
import { loadContext } from '../loadContext.js';
import { runTask } from '../ops/client.js';
import { createConsentLink } from '../../oauth/google.js';
import { getConversation, StoredMessage } from '../../state/conversation.js';
import { buildUserContextBlock } from '../../memory/userContext.js';
import { redactInternalTools } from '../guardrails.js';
import { parseReply } from '../../pipeline/bubbleJson.js';
import { wrapPrompt, dataTag } from '../../llm/promptTag.js';
import { record } from '../../diagnostics/trace.js';
import type { LlmMessage } from '../../llm/types.js';
import type { Automation } from '../../db/types.js';
import type { OpsTask, OpsResult, TaskKind } from '../types.js';

// Recent window prepended for register/continuity only (never a fact source).
const HISTORY_WINDOW = 10;
// If their last message landed within this window, treat the chat as a LIVE exchange and weave
// the reach-out into it rather than opening cold.
// DELIBERATE cross-clock comparison: `lastAt` is a DB-clock timestamp and we compare it against
// app-clock Date.now(), which the conversation repo warns against for CORRECTNESS-critical
// checks. Here it's fine by construction: the window is 90s wide against clock skews measured
// in ms-to-low-seconds, and both failure modes are soft (weave-in when idle = one slightly odd
// segue; cold-open mid-chat = the persona's normal orient-first). A missing timestamp degrades
// to "not live" (never barge). Don't reuse this shortcut where facts depend on ordering —
// interveningMessages does it properly on a single clock.
const LIVE_EXCHANGE_MS = 90_000;

function buildOpsTask(a: Automation): OpsTask {
  return {
    id: randomUUID(),
    chatId: a.chatId,
    agentHandle: a.agentHandle,
    kind: (a.opsKind as TaskKind) || 'general',
    request: a.instruction,
    metaPrompt: a.instruction,
    createdAt: Date.now(),
  };
}

/**
 * The final user turn handed to the Autonome persona — the "brief". Mirrors
 * composeFollowUp's instruction shape: a branch label, the stored instruction
 * (orienting + fact channel for plain reminders), and for branch B the verified
 * Ops summary (the only fact source). History is supplied separately, as prior
 * turns, and is voice-only.
 */
function buildBrief(a: Automation, result: OpsResult | null): string {
  if (!result) {
    return [
      'RESULT TYPE: branch A — a static reminder the user set up earlier.',
      'STORED INSTRUCTION (this is the truth; orient from it and deliver it, add no facts):',
      a.instruction,
    ].join('\n');
  }
  if (result.status === 'ok') {
    return [
      'RESULT TYPE: branch B — a fresh-data automation, verified. Relay it faithfully.',
      'STORED INSTRUCTION (what they set up; use it to orient):',
      a.instruction,
      '',
      'VERIFIED RESULT (the only fact source; every figure/date/name exact, keep every ~):',
      result.summary,
    ].join('\n');
  }
  if (result.status === 'needs_auth' && result.authUrl) {
    return [
      "RESULT TYPE: branch C — this needs their gmail, which isn't connected.",
      'STORED INSTRUCTION (use it to orient):',
      a.instruction,
      `Read-only consent link (relay verbatim, on its own line): ${result.authUrl}`,
    ].join('\n');
  }
  return [
    `RESULT TYPE: branch C — the data step didn't land (${result.status}).`,
    'STORED INSTRUCTION (use it to orient):',
    a.instruction,
    '',
    result.summary,
  ].join('\n');
}

/** Plain-text fallback if the model returns nothing, so the user still hears back. */
function fallbackText(a: Automation, result: OpsResult | null): string {
  if (result?.status === 'needs_auth' && result.authUrl) {
    return `quick heads up on something you set up\n---\nthat one needs your gmail connected\n---\ntap to connect (read-only):\n${result.authUrl}`;
  }
  if (result && result.status !== 'ok') {
    return `tried to run something you set up\n---\ncouldnt finish it just now\n---\nwant me to try again in a bit?`;
  }
  // Branch B (fresh-data automation, Ops succeeded) but the voicing model failed/returned empty:
  // NEVER relay result.summary here — it's the raw Ops block (ANSWER:/SOURCE:/FLAGS: labels) and
  // nothing re-voices it on this path. Send a safe, in-character heads-up instead; the sendBubbles
  // stripOpsScaffolding tripwire is the final backstop. (A plain reminder has no Ops result, so it
  // still voices its own stored instruction, which is user/Maria-authored text and safe to relay.)
  if (result?.status === 'ok') {
    return `had an update for you on something you set up\n---\nmy end glitched sending it\n---\nping me and i'll pull it right back up`;
  }
  return a.instruction;
}

function formatHistory(messages: StoredMessage[]): LlmMessage[] {
  return messages.slice(-HISTORY_WINDOW).map(m => ({ role: m.role, content: m.content }));
}

/**
 * Run one due automation and return the proactive message to send (--- bubbles),
 * or null if it produced nothing. Never throws for an expected Ops failure — it
 * folds that into branch C — but a hard error (LLM/network) propagates so the
 * runner can apply backoff.
 */
export async function runAutonomeJob(a: Automation): Promise<string | null> {
  // Resolve fresh data first if the automation needs it.
  let result: OpsResult | null = null;
  if (a.needsOps) {
    const task = buildOpsTask(a);
    record({
      type: 'delegation', chatId: a.chatId, handle: a.agentHandle, taskId: task.id,
      label: `autonome:${task.kind}`, detail: { source: a.source, instruction: a.instruction },
    });
    result = await runTask(task);
    if (result.status === 'needs_auth' && !result.authUrl) {
      result.authUrl = await createConsentLink(a.agentHandle, a.chatId, {
        kind: 'reply_in_chat', chatId: a.chatId, agentHandle: a.agentHandle, request: a.instruction,
      });
    }
  }

  const history = await getConversation(a.chatId);
  // Are they actively chatting with Maria right now? If so, fold the reach-out into the live
  // thread instead of opening cold. Single soft check; missing timestamp ⇒ not live.
  const lastAt = history.length ? history[history.length - 1].at : undefined;
  const liveExchange = lastAt != null && Date.now() - lastAt < LIVE_EXCHANGE_MS;
  let brief = buildBrief(a, result);
  if (liveExchange) {
    brief += `\n\nNOTE: they're mid-conversation with you right now (see the recent turns above). weave this in as the same thread — continue naturally, don't open cold or barge over what's being discussed. if it doesn't fit the live moment, keep it to one light line.`;
  }
  // Honor everything we durably know about the user in the proactive voice — who they are / how to
  // address them, plus their style preferences. It's per-user data, so it rides inside the <prompt>
  // block; the system prompt stays the static autonome persona.
  const userCtx = await buildUserContextBlock(a.agentHandle);
  const dynamic = [brief, dataTag('user_context', userCtx)].filter(Boolean).join('\n\n');
  // JSON bubble contract last (recency, charter §11.3). A reach-out always says something, so never
  // an empty envelope here.
  const formatAnchor = `reply with ONE JSON object and nothing else — \`{"bubbles":[{"text":"..."}],"confidence_level":85}\`. your entire reply must be valid JSON, one object, nothing around it. each item is one text you send, in order (adding an item is you hitting send). orient first, then deliver; first item shortest, one sentence or one question each, never past 20 words, no markdown, no \`---\`. always at least one bubble — a reach-out always says something. always include \`"confidence_level"\`: 0-100, how sure you are of what you're relaying (a verified result is high, a \`~\`/hedged one is mid); never put the number in a bubble's text.`;
  const system = loadContext('autonome');

  try {
    const res = await callLLM({
      role: 'autonome',
      system,
      maxTokens: 512, // up from 400 for JSON envelope overhead
      messages: [...formatHistory(history), { role: 'user', content: `${wrapPrompt(dynamic)}\n\n${formatAnchor}` }],
      trace: { chatId: a.chatId, handle: a.agentHandle, label: 'autonome' },
    });
    // confidence_level is per-turn signal only — parsed off, never stored (it fluctuates too fast
    // for any memory tier to stay truthful).
    const reply = parseReply(res.text);
    return redactInternalTools(reply.legacyText || fallbackText(a, result));
  } catch (err) {
    console.error('[autonome] voicing failed', err);
    // The data step (if any) already succeeded; don't lose the reach-out.
    return redactInternalTools(fallbackText(a, result));
  }
}
