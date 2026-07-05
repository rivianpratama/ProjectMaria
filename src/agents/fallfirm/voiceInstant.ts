import { callLLM } from '../../llm/callLLM.js';
import { holdingFloor, stillOnItText, gmailConnectPrompt, heartbeatText } from './floor.js';
import type { TaskKind } from '../types.js';

// One-shot, no-history LLM call for in-progress phrases (holding lines, heartbeats, progress beats).
// The floor functions in floor.ts are the fallback if this call fails — they're now truly last-resort,
// not primary. maxTokens is intentionally tight: we want 5-12 words, not a paragraph.
const SYSTEM = `you are maria — a real estate assistant who communicates over text like a real person. output exactly one short phrase: all lowercase, 5-15 words, no punctuation at the very end. reply with only the phrase itself — no quotes, no explanation, nothing else around it.`;

export interface VoiceInstantOpts {
  kind: 'holding' | 'still_on_it' | 'heartbeat' | 'progress' | 'gmail_connect';
  taskKind?: TaskKind;
  request?: string;
  addressHint?: string;
  dealHint?: string;
  toolName?: string;
}

/** Generate one short in-character holding/progress phrase via LLM.
 *  Falls back to the floor.ts static pools when the LLM call fails. */
export async function voiceInstant(opts: VoiceInstantOpts, chatId: string, handle: string): Promise<string> {
  const hint = opts.addressHint || opts.dealHint;
  const taskLabel = opts.taskKind ? opts.taskKind.replace(/_/g, ' ') : '';
  const toolLabel = opts.toolName ? opts.toolName.replace(/_/g, ' ') : '';

  let userMsg: string;
  switch (opts.kind) {
    case 'holding':
      userMsg = hint
        ? `write a short "on it" holding line — you just started looking into "${opts.request || taskLabel}" specifically about ${hint}`
        : `write a short "on it" holding line — you just started looking into "${opts.request || taskLabel}"`;
      break;
    case 'still_on_it':
      userMsg = `they texted again while you're still mid-research on "${opts.request || 'their request'}" — write a quick natural reassurance that you're still on it`;
      break;
    case 'heartbeat':
      userMsg = hint
        ? `you've been looking into ${hint} ("${opts.request || taskLabel}") for longer than expected — write a short "still on it" reassurance that mentions what you're working on`
        : `you've been working on "${opts.request || 'their request'}" for a while now — write a short "still on it" reassurance`;
      break;
    case 'progress':
      userMsg = hint
        ? `write a short mid-run progress beat — you just started "${toolLabel}" while working on ${hint} ("${opts.request || ''}")`
        : `write a short mid-run progress beat — you just started "${toolLabel}" for "${opts.request || 'their request'}"`;
      break;
    case 'gmail_connect':
      userMsg = `they need to tap a link (shown separately below your text) to connect their gmail with read-only access before you can look into "${opts.request || 'this'}" — write a short natural phrase pointing them to it`;
      break;
  }

  try {
    const res = await callLLM({
      role: 'convo',
      system: SYSTEM,
      maxTokens: 50,
      messages: [{ role: 'user', content: userMsg }],
      trace: { chatId, handle, label: 'voiceInstant' },
    });
    const text = (res.text ?? '').trim().replace(/^["'`]|["'`]$/g, '').replace(/[.!?]$/, '').trim();
    if (text.length >= 3) return text;
  } catch (err) {
    console.warn('[voiceInstant] LLM call failed, using floor fallback', err);
  }

  // Floor fallbacks — now truly last-resort (LLM call failed or returned empty)
  switch (opts.kind) {
    case 'holding': return opts.taskKind ? holdingFloor(opts.taskKind) : 'on it, one sec';
    case 'still_on_it': return stillOnItText();
    case 'heartbeat': return heartbeatText({ addressHint: opts.addressHint, dealHint: opts.dealHint });
    case 'gmail_connect': return gmailConnectPrompt();
    case 'progress': return stillOnItText();
  }
}
