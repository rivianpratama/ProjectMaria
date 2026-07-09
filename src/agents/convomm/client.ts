import { fetchMediaAsBase64 } from '../../llm/inlineMedia.js';
import { transcribeAudio } from '../../llm/transcribe.js';
import { loadContext } from '../loadContext.js';
import { describeAge } from '../router/mediaRecall.js';
import {
  REACTION_TOOL, EFFECT_TOOL, REMEMBER_USER_TOOL, DELEGATE_TO_OPS_TOOL,
  REQUEST_GMAIL_ACCESS_TOOL, DISCONNECT_GMAIL_TOOL, RENAME_CHAT_TOOL, REMOVE_MEMBER_TOOL, SET_PREFERENCE_TOOL,
  SCHEDULE_AUTOMATION_TOOL, LIST_AUTOMATIONS_TOOL, CANCEL_AUTOMATION_TOOL, CANCEL_RESEARCH_TOOL, UPDATE_DIRECTIVES_TOOL,
} from '../convo/tools.js';
import { getPreference, ensureChatId } from '../../db/repositories/memory.js';
import { getGmailToken } from '../../db/repositories/tokens.js';
import { buildContextBlock } from '../../memory/dossier.js';
import { getActiveOps } from '../../state/opsCoordination.js';
import { getConversation, addMessage } from '../../state/conversation.js';
import { timestampLabel } from '../../pipeline/chatTime.js';
import type { LlmMessage, LlmContentBlock, LlmToolDef } from '../../llm/types.js';
import type { IncomingMedia } from '../../webhook/types.js';
import { buildSystemPrompt, processConvoResult, formatHistory, emptyExtras, callConvoLLM, annotateReply } from '../convo/shared.js';
import { voiceOutcome } from '../fallfirm/client.js';
import type { ChatContext, ChatResponse } from '../convo/shared.js';

// Convo-MM: the multimodal chat surface. Same persona, tools, and tool-result handling as Convo
// (all shared via ../convo/shared.js) — it differs only in that it (a) runs on a media-capable model
// (role 'convo_mm', default Gemini) and (b) hands the media to that model NATIVELY (image/audio/video
// as content blocks, documents fetched to base64) instead of transcribing. The media router
// (../router/client.ts) sends any turn with media here; text-only turns stay on Convo.

/** A short bracketed placeholder for history when a media turn has no caption of its own. */
function mediaPlaceholder(media: IncomingMedia): string {
  const bits: string[] = [];
  const n = (c: number, one: string, many: string) => (c === 1 ? one : `${c} ${many}`);
  if (media.images.length) bits.push(n(media.images.length, 'a photo', 'photos'));
  if (media.video.length) bits.push(n(media.video.length, 'a video', 'videos'));
  if (media.audio.length) bits.push(n(media.audio.length, 'a voice memo', 'voice memos'));
  if (media.docs.length) bits.push(n(media.docs.length, 'a document', 'documents'));
  return bits.length ? `[sent ${bits.join(' + ')}]` : '[sent an attachment]';
}

export async function chat(
  chatId: string,
  userMessage: string,
  media: IncomingMedia,
  chatContext?: ChatContext,
  // Set by the media-recall router when `media` is an EARLIER attachment re-attached for a text
  // follow-up. Without this framing the model reads the old file as part of the user's current
  // message — a fresh send — and starts talking about yesterday's photo unprompted.
  recalled?: { ageMs: number },
): Promise<ChatResponse> {
  const history = await getConversation(chatId);
  const handle = chatContext?.senderHandle;
  if (handle) void ensureChatId(handle, chatId);
  const [gmailConnected, gmailDeclined, contextBlock] = handle
    ? await Promise.all([
        getGmailToken(handle).then(Boolean),
        getPreference<boolean>(handle, 'gmail_declined').then(v => v === true),
        buildContextBlock(handle),
      ])
    : [false, false, ''];

  const userText = userMessage.trim();
  // What we STORE in history (human-readable) vs. what we SEND the model as the text block. When there's
  // no caption, store a placeholder so the transcript stays coherent, and nudge the model to react to
  // the attached media.
  // A tapped-reply quote is folded into both (history AND the model's text block) so the reply
  // context persists past this turn instead of living only in the system prompt.
  const historyText = annotateReply(userText || mediaPlaceholder(media), chatContext?.repliedToText);
  let promptText = annotateReply(userText || '(no caption — respond to the attached media, real-estate read if relevant)', chatContext?.repliedToText);
  if (recalled) {
    // Recall framing: the attachment is OLD, re-attached only so the model can look again. Answer
    // the question from it; if it doesn't actually help, ignore it — never greet it as a new send
    // ("love the photo!") and never bring it up beyond what their question needs.
    promptText = `(the attachment isn't new — it's the one they sent ${describeAge(recalled.ageMs)}, re-attached so you can look at it again because their message seems to refer to it. use it to answer their question. if it turns out their message isn't about this file, ignore the file completely and answer normally — don't mention it.)\n\n${promptText}`;
  }

  await addMessage(chatId, 'user', historyText, handle);

  // Fetch documents to base64 up front (the document block carries base64, not a URL). Images/audio/
  // video keep their remote URL and are inlined at the OpenRouter boundary (see inlineMedia.ts). A
  // fetch failure just drops that one doc — the rest of the turn still goes through.
  const docBlocks = (await Promise.all(media.docs.map(async (d): Promise<LlmContentBlock | null> => {
    const got = await fetchMediaAsBase64(d.url, d.mimeType);
    if (!got) { console.warn(`[convomm] could not fetch document ${d.url.slice(0, 80)} — skipping`); return null; }
    return { type: 'document', mediaType: got.mime || d.mimeType, data: got.base64 };
  }))).filter((b): b is LlmContentBlock => b !== null);

  const content: LlmContentBlock[] = [];
  for (const img of media.images) content.push({ type: 'image', url: img.url, mimeType: img.mimeType });
  for (const v of media.video) content.push({ type: 'video', url: v.url, mimeType: v.mimeType });
  for (const a of media.audio) content.push({ type: 'audio', url: a.url, mimeType: a.mimeType });
  for (const d of docBlocks) content.push(d);
  content.push({ type: 'text', text: promptText });

  const tools: LlmToolDef[] = [
    REACTION_TOOL, EFFECT_TOOL, REMEMBER_USER_TOOL, DELEGATE_TO_OPS_TOOL, REQUEST_GMAIL_ACCESS_TOOL, SET_PREFERENCE_TOOL,
    SCHEDULE_AUTOMATION_TOOL, LIST_AUTOMATIONS_TOOL, CANCEL_AUTOMATION_TOOL, CANCEL_RESEARCH_TOOL, UPDATE_DIRECTIVES_TOOL,
  ];
  if (chatContext?.isGroupChat) tools.push(RENAME_CHAT_TOOL, REMOVE_MEMBER_TOOL);
  if (gmailConnected) tools.push(DISCONNECT_GMAIL_TOOL);

  const messages: LlmMessage[] = [
    ...formatHistory(history, chatContext?.isGroupChat ?? false),
    // The current turn is timed too (it just arrived, so "now" is its wall-clock label).
    { role: 'user', timestamp: timestampLabel(Date.now()) || undefined, content },
  ];

  const activeOps = getActiveOps(chatId);

  try {
    const res = await callConvoLLM({
      role: 'convo_mm',
      system: buildSystemPrompt(chatContext, gmailConnected, gmailDeclined, contextBlock, activeOps, loadContext('convomm'), tools, history, historyText),
      tools,
      jsonBubbles: true,
      toolsViaJson: true, // tools ride the envelope (tool_calls), never the native param
      messages,
      trace: { chatId, handle, label: 'convo_mm' },
    });
    // Only image URLs go to Ops on a delegation — its vision escalation reads image blocks only.
    return await processConvoResult({ res, chatId, handle, chatContext, textToSend: historyText, history, imageUrls: media.images.map(i => i.url) });
  } catch (error) {
    // Graceful degrade: the multimodal model is OpenRouter-only and never falls back on its own.
    console.error('[convomm] API error:', error);

    // A voice memo gets a second chance before we ask for a resend: transcribe it server-side
    // (separate, cheaper call) and retry the turn on the TEXT model with the transcript in place
    // of the audio blocks. Images/docs ride along (the text role handles those); video can't.
    if (media.audio.length) {
      try {
        const transcripts = (await Promise.all(media.audio.map(a => transcribeAudio(a.url, a.mimeType)))).filter((t): t is string => !!t);
        if (transcripts.length) {
          const fallbackContent: LlmContentBlock[] = [
            ...content.filter(b => b.type === 'image' || b.type === 'document'),
            { type: 'text', text: `${promptText}\n\n[voice memo transcript]\n${transcripts.join('\n')}` },
          ];
          const res = await callConvoLLM({
            role: 'convo',
            system: buildSystemPrompt(chatContext, gmailConnected, gmailDeclined, contextBlock, activeOps, loadContext('convomm'), tools, history, historyText),
            tools,
            jsonBubbles: true,
            toolsViaJson: true,
            messages: [...formatHistory(history, chatContext?.isGroupChat ?? false), { role: 'user', timestamp: timestampLabel(Date.now()) || undefined, content: fallbackContent }],
            trace: { chatId, handle, label: 'convo_mm_audio_fallback' },
          });
          return await processConvoResult({ res, chatId, handle, chatContext, textToSend: historyText, history, imageUrls: media.images.map(i => i.url) });
        }
      } catch (fallbackErr) {
        console.error('[convomm] audio transcription fallback failed too', fallbackErr);
      }
    }

    // Nothing worked — Fallfirm voices the miss in-character (floor underneath), never silent.
    const text = await voiceOutcome({ kind: 'failed', summary: "you can't open that attachment right now", nextStep: 'ask them to resend it or describe it in a text' }, chatId, handle);
    return { text, ...emptyExtras() };
  }
}
