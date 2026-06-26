import { randomUUID } from 'node:crypto';
import { callLLM } from '../../llm/callLLM.js';
import { transcribeAudio } from '../../llm/transcribe.js';
import { loadContext } from '../loadContext.js';
import {
  REACTION_TOOL, EFFECT_TOOL, REMEMBER_USER_TOOL, DELEGATE_TO_OPS_TOOL,
  REQUEST_GMAIL_ACCESS_TOOL, RENAME_CHAT_TOOL, REMOVE_MEMBER_TOOL, SET_PREFERENCE_TOOL,
} from './tools.js';
import { createConsentLink } from '../../oauth/google.js';
import { getGmailToken } from '../../db/repositories/tokens.js';
import { getPreference, setPreference, ensureChatId, clearDossier } from '../../db/repositories/memory.js';
import { buildContextBlock, updateDossier } from '../../memory/dossier.js';
import {
  getConversation, addMessage, clearConversation, getUserProfile, setUserName,
  addUserFact, clearUserProfile, UserProfile, StoredMessage,
} from '../../state/conversation.js';
import { redactInternalTools } from '../guardrails.js';
import type { LlmMessage, LlmContentBlock, LlmToolDef } from '../../llm/types.js';
import type { OpsTask, TaskKind } from '../types.js';

export type StandardReactionType = 'love' | 'like' | 'dislike' | 'laugh' | 'emphasize' | 'question';
export type ReactionType = StandardReactionType | 'custom';
export type MessageEffect = { type: 'screen' | 'bubble'; name: string };
export type MessageService = 'iMessage' | 'SMS' | 'RCS';
export type Reaction = { type: StandardReactionType } | { type: 'custom'; emoji: string };

export interface ChatContext {
  isGroupChat: boolean;
  participantNames: string[];
  chatName: string | null;
  incomingEffect?: { type: 'screen' | 'bubble'; name: string };
  senderHandle?: string;
  senderProfile?: UserProfile | null;
  service?: MessageService;
  incomingMessageId?: string;  // the inbound message id, so a delegated follow-up can thread back to it
  repliedToText?: string;      // if the user tapped reply on an earlier Maria bubble, the text of that bubble
}

export interface ImageInput { url: string; mimeType: string }
export interface AudioInput { url: string; mimeType: string }

export interface ChatResponse {
  text: string | null;
  reaction: Reaction | null;
  effect: MessageEffect | null;
  renameChat: string | null;
  rememberedUser: { name?: string; fact?: string; isForSender?: boolean } | null;
  generatedImage: { url: string; prompt: string } | null;
  groupChatIcon: { prompt: string } | null;
  removeMember: string | null;
  delegatedTask: OpsTask | null;
  gmailConsentUrl: string | null;
}

function emptyExtras() {
  return {
    reaction: null, effect: null, renameChat: null, rememberedUser: null,
    generatedImage: null, groupChatIcon: null, removeMember: null,
    delegatedTask: null, gmailConsentUrl: null,
  };
}

// Fallback holding text for the rare case where the model delegated but wrote no text
// of its own. Kind-aware + randomized so even this path isn't one canned phrase.
const HOLDING_TEXTS: Partial<Record<TaskKind, string[]>> = {
  dealmachine: ['pulling that property up now', 'checking the property records, one sec', 'looking into that address 👍'],
  contract_intel: ['digging through your inbox for that contract', 'lemme find that contract, one sec', 'checking the paperwork now'],
  pipeline_view: ['pulling your deals together now', 'checking across your deals, one sec', 'lining up your pipeline 👍'],
  party_map: ['pulling the people on that deal now', "checking who's on it, one sec"],
  contact_enrich: ['looking that contact up now', 'checking who that is, one sec'],
  email_draft: ['drafting that for you now', 'writing that up, one sec'],
  client_history: ['pulling their history now', 'checking your past deals with them, one sec'],
  vision_escalation: ['taking a closer look at that photo', 'looking at that more carefully, one sec'],
  general: ['on it, give me a sec', 'looking into that now', 'let me think this through, one moment 👍'],
};

function holdingTextFor(kind: TaskKind): string {
  const options = HOLDING_TEXTS[kind] ?? HOLDING_TEXTS.general!;
  return options[Math.floor(Math.random() * options.length)];
}

function buildSystemPrompt(chatContext: ChatContext | undefined, gmailConnected: boolean, gmailDeclined: boolean, contextBlock: string): string {
  let prompt = loadContext('convo');

  if (chatContext?.senderHandle) {
    const profile = chatContext.senderProfile;
    if (profile?.name || (profile?.facts && profile.facts.length > 0)) {
      prompt += `\n\n## About the agent you're helping (already known, don't re-save)`;
      prompt += `\nHandle: ${chatContext.senderHandle}`;
      if (profile.name) prompt += `\nName: ${profile.name} (already saved)`;
      if (profile.facts?.length) prompt += `\nKnown facts:\n- ${profile.facts.join('\n- ')}`;
    } else {
      prompt += `\n\n## About the agent you're helping\nHandle: ${chatContext.senderHandle}\nYou don't know their name yet, so collect it during onboarding and save it with remember_user.`;
    }
  }

  if (gmailConnected) {
    prompt += `\n\n## Gmail status\nGmail is CONNECTED, you can delegate email/contract tasks too.`;
  } else if (gmailDeclined) {
    prompt += `\n\n## Gmail status\nGmail is NOT connected and the agent previously DECLINED. Do NOT bring it up on your own. Property/owner/people questions still work via DealMachine. Only if a request genuinely needs THEIR inbox, gently note it's required and offer the link once more, otherwise stay quiet about it.`;
  } else {
    prompt += `\n\n## Gmail status\nGmail is NOT connected. It's optional and only unlocks work on their OWN inbox (contracts, threads, party maps of their live deals). Property, owner, value, comps, and people lookups already work without it via DealMachine, so don't push Gmail as a setup step. Offer it (request_gmail_access) only when a request actually needs their inbox. If they decline, call set_preference key="gmail_declined" value=true and don't ask again.`;
  }

  // Durable memory + recent/active-deal context (the agent's profile injected each turn).
  if (contextBlock) prompt += `\n\n${contextBlock}`;

  if (chatContext?.isGroupChat) {
    const participants = chatContext.participantNames.join(', ');
    const chatName = chatContext.chatName ? `"${chatContext.chatName}"` : 'an unnamed group';
    prompt += `\n\n## Group chat\nYou're in ${chatName} with: ${participants}. Address people by name; keep replies tight.`;
  }

  if (chatContext?.incomingEffect) {
    prompt += `\n\n## Incoming effect\nThe agent sent a ${chatContext.incomingEffect.type} effect "${chatContext.incomingEffect.name}". Acknowledge if relevant.`;
  }

  if (chatContext?.repliedToText) {
    const snippet = chatContext.repliedToText.length > 200 ? `${chatContext.repliedToText.slice(0, 200)}…` : chatContext.repliedToText;
    prompt += `\n\n## They're replying to your earlier message\nThey tapped reply on this message you sent: "${snippet}"\nAnswer in the context of that message, not just the latest line.`;
  }

  if (chatContext?.service) {
    prompt += `\n\n## Platform\nThis conversation is over ${chatContext.service}.`;
    if (chatContext.service === 'SMS') prompt += ' Plain SMS, no reactions or effects, keep it simple.';
    else if (chatContext.service === 'RCS') prompt += ' RCS, reactions and typing work, no screen effects.';
  }

  return prompt;
}

function formatHistory(messages: StoredMessage[], isGroupChat: boolean): LlmMessage[] {
  return messages.map(msg => ({
    role: msg.role,
    content: isGroupChat && msg.role === 'user' && msg.handle ? `[${msg.handle}]: ${msg.content}` : msg.content,
  }));
}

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
    return { text: "all cleared, fresh start 🧹", ...emptyExtras() };
  }
  if (cmd === '/forget me' || cmd === '/forgetme') {
    if (chatContext?.senderHandle) {
      await Promise.all([clearUserProfile(chatContext.senderHandle), clearDossier(chatContext.senderHandle)]);
      return { text: "done, forgot everything i had on you 👋", ...emptyExtras() };
    }
    return { text: "couldnt figure out who you are to forget", ...emptyExtras() };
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

  if (textToSend) await addMessage(chatId, 'user', textToSend, chatContext?.senderHandle);

  // Build the current user message content (images + text).
  const content: LlmContentBlock[] = [];
  for (const img of images) content.push({ type: 'image', url: img.url, mimeType: img.mimeType });
  if (textToSend) content.push({ type: 'text', text: textToSend });

  const tools: LlmToolDef[] = [REACTION_TOOL, EFFECT_TOOL, REMEMBER_USER_TOOL, DELEGATE_TO_OPS_TOOL, REQUEST_GMAIL_ACCESS_TOOL, SET_PREFERENCE_TOOL];
  if (chatContext?.isGroupChat) tools.push(RENAME_CHAT_TOOL, REMOVE_MEMBER_TOOL);

  const messages: LlmMessage[] = [
    ...formatHistory(history, chatContext?.isGroupChat ?? false),
    { role: 'user', content: content.length ? content : (textToSend || '...') },
  ];

  try {
    const res = await callLLM({
      role: 'convo',
      system: buildSystemPrompt(chatContext, gmailConnected, gmailDeclined, contextBlock),
      tools,
      messages,
      trace: { chatId, handle, label: 'convo' },
    });

    const textParts: string[] = res.text ? [res.text] : [];
    let reaction: Reaction | null = null;
    let effect: MessageEffect | null = null;
    let renameChat: string | null = null;
    let rememberedUser: ChatResponse['rememberedUser'] = null;
    let removeMember: string | null = null;
    let delegatedTask: OpsTask | null = null;
    let gmailConsentUrl: string | null = null;

    for (const call of res.toolCalls) {
      const input = call.input;
      if (call.name === 'send_reaction') {
        if (input.type === 'custom' && input.emoji) reaction = { type: 'custom', emoji: String(input.emoji) };
        else if (input.type !== 'custom') reaction = { type: input.type as StandardReactionType };
      } else if (call.name === 'send_effect') {
        effect = { type: input.effect_type as 'screen' | 'bubble', name: String(input.effect) };
      } else if (call.name === 'rename_group_chat') {
        renameChat = String(input.name);
      } else if (call.name === 'remove_member') {
        removeMember = String(input.handle);
      } else if (call.name === 'remember_user') {
        const targetHandle = (input.handle as string) || chatContext?.senderHandle;
        if (targetHandle) {
          let nameChanged = false, factChanged = false;
          if (input.name) nameChanged = await setUserName(targetHandle, String(input.name));
          if (input.fact) factChanged = await addUserFact(targetHandle, String(input.fact));
          if (nameChanged || factChanged) {
            rememberedUser = {
              name: nameChanged ? String(input.name) : undefined,
              fact: factChanged ? String(input.fact) : undefined,
              isForSender: !input.handle || input.handle === chatContext?.senderHandle,
            };
          }
        }
      } else if (call.name === 'set_preference' && handle) {
        if (input.key) await setPreference(handle, String(input.key), input.value);
      } else if (call.name === 'delegate_to_ops' && chatContext?.senderHandle) {
        delegatedTask = {
          id: randomUUID(),
          chatId,
          agentHandle: chatContext.senderHandle,
          kind: input.kind as TaskKind,
          request: String(input.request ?? textToSend),
          metaPrompt: input.meta_prompt ? String(input.meta_prompt) : undefined,
          addressHint: input.address ? String(input.address) : undefined,
          dealHint: input.deal_ref ? String(input.deal_ref) : undefined,
          imageUrls: images.length ? images.map(i => i.url) : undefined,
          replyToMessageId: chatContext?.incomingMessageId,
          createdAt: Date.now(),
        };
      } else if (call.name === 'request_gmail_access' && chatContext?.senderHandle) {
        gmailConsentUrl = await createConsentLink(chatContext.senderHandle, chatId, {
          kind: 'reply_in_chat', chatId, agentHandle: chatContext.senderHandle, request: textToSend,
        });
      }
    }

    // Never leave the user hanging when we delegated or generated a consent link.
    let textResponse = textParts.length ? textParts.join('\n') : null;
    if (!textResponse && delegatedTask) textResponse = holdingTextFor(delegatedTask.kind);
    if (!textResponse && gmailConsentUrl) textResponse = 'tap the link to connect your gmail (read-only) and i can dig in';
    // Guardrail: scrub internal tool names (e.g. DealMachine) before this text is recorded to
    // history or returned, so the transcript the model reads next turn stays clean too. The
    // meta-prompt to Ops is a separate field and is intentionally NOT scrubbed.
    if (textResponse) textResponse = redactInternalTools(textResponse);

    if (textResponse) {
      const historyMessage = textResponse.split(/(?:---|[\r\n]+)/).map(m => m.trim()).filter(Boolean).join(' ');
      await addMessage(chatId, 'assistant', historyMessage);
    } else if (effect) {
      await addMessage(chatId, 'assistant', `[sent ${effect.name} effect]`);
    } else if (reaction) {
      const d = reaction.type === 'custom' ? (reaction as { type: 'custom'; emoji: string }).emoji : reaction.type;
      await addMessage(chatId, 'assistant', `[reacted with ${d}]`);
    }

    // Refresh the durable memory dossier in the background (throttled; never blocks).
    // Reuse the already-loaded history plus this turn's messages instead of re-querying
    // the DB on the hot path (updateDossier only reads the last ~12 messages).
    if (handle) {
      const recent: StoredMessage[] = [...history];
      if (textToSend) recent.push({ role: 'user', content: textToSend, handle });
      if (textResponse) recent.push({ role: 'assistant', content: textResponse });
      void updateDossier(handle, recent);
    }

    return { text: textResponse, reaction, effect, renameChat, rememberedUser, removeMember, delegatedTask, gmailConsentUrl, generatedImage: null, groupChatIcon: null };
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
    return res.text || `${effectName}!`;
  } catch {
    return `${effectName}!`;
  }
}

/** Maria does not generate images; stub keeps the webhook-handler contract type-safe. */
export async function generateImage(_prompt: string): Promise<string | null> {
  return null;
}
