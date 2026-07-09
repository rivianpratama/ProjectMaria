import { callLLM } from '../../llm/callLLM.js';
import { transcribeAudio } from '../../llm/transcribe.js';
import {
  REACTION_TOOL, EFFECT_TOOL, REMEMBER_USER_TOOL, DELEGATE_TO_OPS_TOOL,
  REQUEST_GMAIL_ACCESS_TOOL, DISCONNECT_GMAIL_TOOL, RENAME_CHAT_TOOL, REMOVE_MEMBER_TOOL, SET_PREFERENCE_TOOL,
  SCHEDULE_AUTOMATION_TOOL, LIST_AUTOMATIONS_TOOL, CANCEL_AUTOMATION_TOOL, CANCEL_RESEARCH_TOOL, UPDATE_DIRECTIVES_TOOL,
} from './tools.js';
import { getPreference, ensureChatId, clearDossier } from '../../db/repositories/memory.js';
import { getGmailToken } from '../../db/repositories/tokens.js';
import { buildContextBlock } from '../../memory/dossier.js';
import { getActiveOps } from '../../state/opsCoordination.js';
import { getConversation, addMessage, clearConversation, clearUserProfile } from '../../state/conversation.js';
import { timestampLabel } from '../../pipeline/chatTime.js';
import type { LlmMessage, LlmContentBlock, LlmToolDef } from '../../llm/types.js';
import { buildSystemPrompt, processConvoResult, formatHistory, emptyExtras, callConvoLLM, annotateReply } from './shared.js';
import { voiceOutcome } from '../fallfirm/client.js';
import { effectLabelFloor } from '../fallfirm/floor.js';
import type { ChatContext, ImageInput, AudioInput, ChatResponse, Reaction } from './shared.js';

// Shared front-line types/helpers live in ./shared.js (used by both Convo and the Convo-MM
// multimodal subagent). Re-export the types so existing imports of `./convo/client.js` still resolve.
export type {
  StandardReactionType, ReactionType, MessageEffect, MessageService, Reaction,
  ChatContext, ImageInput, AudioInput, ChatResponse,
} from './shared.js';

export async function chat(
  chatId: string,
  userMessage: string,
  images: ImageInput[] = [],
  audio: AudioInput[] = [],
  chatContext?: ChatContext,
): Promise<ChatResponse> {
  const cmd = userMessage.toLowerCase().trim();

  if (cmd === '/help') {
    return { text: "commands:\n/clear - reset our conversation\n/forget me - erase what i know about you\n/help - this message", ...emptyExtras() };
  }
  if (cmd === '/clear') {
    await clearConversation(chatId);
    // Voiced AFTER the wipe, so no stale history leaks into it — a clean confirmation.
    return { text: await voiceOutcome({ kind: 'confirmed', summary: 'their conversation with you is cleared — fresh start' }, chatId, chatContext?.senderHandle), ...emptyExtras() };
  }
  if (cmd === '/forget me' || cmd === '/forgetme') {
    if (chatContext?.senderHandle) {
      await Promise.all([clearUserProfile(chatContext.senderHandle), clearDossier(chatContext.senderHandle)]);
      return { text: await voiceOutcome({ kind: 'confirmed', summary: 'you forgot everything you knew about them' }, chatId, chatContext.senderHandle), ...emptyExtras() };
    }
    return { text: await voiceOutcome({ kind: 'failed', summary: "couldn't figure out who they are to forget" }, chatId), ...emptyExtras() };
  }

  const history = await getConversation(chatId);
  const handle = chatContext?.senderHandle;
  if (handle) void ensureChatId(handle, chatId); // so the sweeper/poller can reach them
  const [gmailConnected, gmailDeclined, contextBlock] = handle
    ? await Promise.all([
        getGmailToken(handle).then(Boolean),
        getPreference<boolean>(handle, 'gmail_declined').then(v => v === true),
        buildContextBlock(handle),
      ])
    : [false, false, ''];

  // Transcribe audio (in parallel) and fold into the text.
  const transcriptionResults = await Promise.all(audio.map(a => transcribeAudio(a.url, a.mimeType)));
  const transcriptions = transcriptionResults.filter((t): t is string => Boolean(t));
  const transcriptionFailed = transcriptionResults.some(t => !t);

  let textToSend = userMessage.trim();
  if (transcriptions.length) {
    const t = transcriptions.join('\n');
    textToSend = textToSend ? `[Voice memo transcript: "${t}"]\n\n${textToSend}` : `[Voice memo transcript: "${t}"]\n\nRespond naturally.`;
  } else if (audio.length && transcriptionFailed) {
    textToSend = textToSend || "[A voice memo came in but transcription failed. Ask them to retype it.]";
  } else if (!textToSend && images.length) {
    textToSend = "what's in this photo? (real-estate read if relevant)";
  }

  // If they tapped reply on an earlier Maria bubble, fold that quote into the message itself so
  // it persists in history and reaches the API — not just this turn's system prompt.
  if (textToSend) textToSend = annotateReply(textToSend, chatContext?.repliedToText);

  if (textToSend) await addMessage(chatId, 'user', textToSend, chatContext?.senderHandle);

  // Build the current user message content (images + text).
  const content: LlmContentBlock[] = [];
  for (const img of images) content.push({ type: 'image', url: img.url, mimeType: img.mimeType });
  if (textToSend) content.push({ type: 'text', text: textToSend });

  const tools: LlmToolDef[] = [
    REACTION_TOOL, EFFECT_TOOL, REMEMBER_USER_TOOL, DELEGATE_TO_OPS_TOOL, REQUEST_GMAIL_ACCESS_TOOL, SET_PREFERENCE_TOOL,
    SCHEDULE_AUTOMATION_TOOL, LIST_AUTOMATIONS_TOOL, CANCEL_AUTOMATION_TOOL, CANCEL_RESEARCH_TOOL, UPDATE_DIRECTIVES_TOOL,
  ];
  if (chatContext?.isGroupChat) tools.push(RENAME_CHAT_TOOL, REMOVE_MEMBER_TOOL);
  if (gmailConnected) tools.push(DISCONNECT_GMAIL_TOOL);

  const messages: LlmMessage[] = [
    ...formatHistory(history, chatContext?.isGroupChat ?? false),
    // The current turn is timed too (it just arrived, so "now" is its wall-clock label).
    { role: 'user', timestamp: timestampLabel(Date.now()) || undefined, content: content.length ? content : (textToSend || '...') },
  ];

  // Synchronous read of what Ops is working on for this chat RIGHT NOW (in-memory, race-free).
  const activeOps = getActiveOps(chatId);

  try {
    const res = await callConvoLLM({
      role: 'convo',
      system: buildSystemPrompt(chatContext, gmailConnected, gmailDeclined, contextBlock, activeOps, undefined, tools, history, textToSend),
      tools,
      jsonBubbles: true,   // force the schema-valid envelope at the API on BOTH providers
      toolsViaJson: true,  // tools are WRITTEN into that envelope (tool_calls), never sent natively
      messages,
      trace: { chatId, handle, label: 'convo' },
    });
    return await processConvoResult({ res, chatId, handle, chatContext, textToSend, history, imageUrls: images.map(i => i.url) });
  } catch (error) {
    console.error('[convo] API error:', error);
    throw error;
  }
}

export type GroupChatAction = 'respond' | 'react' | 'ignore';

export async function getGroupChatAction(message: string, sender: string, chatId: string): Promise<{ action: GroupChatAction; reaction?: Reaction }> {
  const history = await getConversation(chatId);
  const recent = history.slice(-4).map(m => (m.role === 'assistant' ? `Maria: ${m.content}` : `${m.handle || 'Someone'}: ${m.content}`)).join('\n');
  try {
    const res = await callLLM({
      role: 'classify',
      maxTokens: 20,
      system: `Classify how the real-estate assistant "Maria" should handle a group-chat message. Reply with one of: "respond" (default when addressed/asked/mentioned or unsure), "react:like" / "react:love" / "react:laugh" (brief ack only), or "ignore" (human-to-human, not about Maria).`,
      messages: [{ role: 'user', content: `${recent ? `Recent:\n${recent}\n\n` : ''}New from ${sender}: "${message}"\n\nHow should Maria handle this?` }],
      trace: { chatId, handle: sender, label: 'classify' },
    });
    const answer = (res.text || 'ignore').toLowerCase().trim();
    if (answer.includes('respond')) return { action: 'respond' };
    if (answer.includes('react')) {
      const reaction: Reaction = answer.includes('love') ? { type: 'love' } : answer.includes('laugh') ? { type: 'laugh' } : { type: 'like' };
      return { action: 'react', reaction };
    }
    return { action: 'ignore' };
  } catch (error) {
    console.error('[convo] groupChatAction error:', error);
    return { action: 'ignore' };
  }
}

export async function getTextForEffect(effectName: string): Promise<string> {
  try {
    const res = await callLLM({
      role: 'classify',
      maxTokens: 60,
      messages: [{ role: 'user', content: `Write a very short, warm message (under 10 words) to send with a ${effectName} iMessage effect. Just the message.` }],
      trace: { label: 'classify:effect' },
    });
    return res.text || effectLabelFloor(effectName);
  } catch {
    return effectLabelFloor(effectName);
  }
}

/** Maria does not generate images; stub keeps the webhook-handler contract type-safe. */
export async function generateImage(_prompt: string): Promise<string | null> {
  return null;
}
