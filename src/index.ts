import 'dotenv/config';
import express from 'express';
import { createWebhookHandler } from './webhook/handler.js';
import { sendMessage, markAsRead, startTyping, stopTyping, sendReaction, shareContactCard, getChat, renameGroupChat, setGroupChatIcon, removeParticipant } from './linq/client.js';
import * as convoClient from './agents/convo/client.js';
import * as deepseekClient from './deepseek/client.js';
import { getUserProfile, addMessage } from './state/conversation.js';
import { runOpsAndFollowUp } from './agents/orchestrator.js';
import { createOAuthRouter } from './oauth/routes.js';
import type { DeferredTask } from './oauth/google.js';
import { startSweeper } from './pipeline/sweeper.js';
import { ingestForHandle, startEmailPoller } from './pipeline/emailIngest.js';
import { ensureChatId } from './db/repositories/memory.js';
import { createDiagnosticsRouter } from './diagnostics/dashboard.js';
import { loadContext } from './agents/loadContext.js';
import type { OpsTask } from './agents/types.js';

// Short, stable fingerprint of a persona body so /health can confirm which version is live.
function personaFingerprint(body: string): { chars: number; hash: string } {
  let h = 0;
  for (let i = 0; i < body.length; i++) h = (Math.imul(h, 31) + body.charCodeAt(i)) | 0;
  return { chars: body.length, hash: (h >>> 0).toString(16).padStart(8, '0') };
}

// Clean up LLM response formatting quirks before sending
function cleanResponse(text: string): string {
  return text
    // Em-dashes / en-dashes read as an AI tell in a text. A mid-sentence dash
    // becomes a comma pause; a dash next to other punctuation just becomes a space.
    .replace(/(\w)\s*[—–]\s*(\w)/g, '$1, $2')
    .replace(/\s*[—–]\s*/g, ' ')
    // Turn newline-dash into inline dash (e.g., "foo\n - bar" → "foo - bar")
    .replace(/\n\s*-\s*/g, ' - ')
    // Remove markdown underlines/italics (_text_ → text)
    .replace(/(?<!\w)_([^_]+)_(?!\w)/g, '$1')
    // Remove markdown bold (**text** → text)
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    // Remove stray asterisks used for emphasis
    .replace(/(?<!\w)\*([^*]+)\*(?!\w)/g, '$1')
    // Clean up multiple spaces
    .replace(/  +/g, ' ')
    // Clean up extra newlines (but preserve intentional double-newlines for --- splits)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Split a reply into chat bubbles. Breaks ONLY on "---", newlines, and em/en-dashes.
// Normal sentence punctuation (. , ? !) is left intact so replies are not chopped
// into too many bubbles. An em-dash that slips through (the persona bans them)
// becomes a bubble break instead of an inline dash.
function splitIntoBubbles(text: string): string[] {
  return text
    .split(/\s*---\s*|[\r\n]+|\s*[—–]\s*/)
    .map(m => cleanResponse(m))
    .filter(m => m.length > 0);
}

// Track message count per chat for contact card sharing
const chatMessageCount = new Map<string, number>();
const CONTACT_CARD_INTERVAL = 5; // Share every N messages

const app = express();
const PORT = process.env.PORT || 3000;

// Parse JSON bodies
app.use(express.json());

// Health check — includes a live-persona fingerprint so you can confirm which
// Context.md version the running process is actually serving (in dev it reflects
// the latest file via loadContext's mtime hot-reload).
app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    timestamp: new Date().toISOString(),
    persona: { convo: personaFingerprint(loadContext('convo')), ops: personaFingerprint(loadContext('ops')) },
  });
});

// Types for debounce queue
import { ExtractedMedia, MessageEffect, ReplyTo } from './webhook/types.js';
import { MessageService } from './webhook/handler.js';

interface PendingMessage {
  from: string;
  text: string;
  messageId: string;
  images: ExtractedMedia[];
  audio: ExtractedMedia[];
  incomingEffect?: MessageEffect;
  incomingReplyTo?: ReplyTo;
  service?: MessageService;
}

// Reaction shape used by the Linq sendReaction call.
type Reaction = { type: 'love' | 'like' | 'dislike' | 'laugh' | 'emphasize' | 'question' } | { type: 'custom'; emoji: string };

// Result returned by an agent's chat(). New orchestration fields (delegatedTask,
// gmailConsentUrl) are optional so the legacy Deepseek agent still satisfies it.
interface AgentChatResult {
  text: string | null;
  reaction: Reaction | null;
  effect: { type: 'screen' | 'bubble'; name: string } | null;
  renameChat: string | null;
  rememberedUser: { name?: string; fact?: string; isForSender?: boolean } | null;
  generatedImage: { url: string; prompt: string } | null;
  groupChatIcon: { prompt: string } | null;
  removeMember: string | null;
  delegatedTask?: OpsTask | null;
  gmailConsentUrl?: string | null;
}

interface AgentClient {
  chat: (chatId: string, userMessage: string, images: ExtractedMedia[], audio: ExtractedMedia[], chatContext?: unknown) => Promise<AgentChatResult>;
  getGroupChatAction: (message: string, sender: string, chatId: string) => Promise<{ action: 'respond' | 'react' | 'ignore'; reaction?: Reaction }>;
  getTextForEffect: (effectName: string) => Promise<string>;
  generateImage: (prompt: string) => Promise<string | null>;
}

interface PendingChat {
  chatId: string;
  messages: PendingMessage[];
  timer: NodeJS.Timeout | null;
  isTyping: boolean;
  isProcessing: boolean;
  agentClient: AgentClient;
}

const pendingChats = new Map<string, PendingChat>();
const userTypingState = new Map<string, boolean>();
const userTypingVersion = new Map<string, number>();

// Reply pacing / latency. All env-overridable; defaults tuned for sub-2s replies.
// The front agent should answer near-instantly — the only "pacing" we keep is an
// honest typing indicator while the model generates plus a tiny gap between bubbles.
const REPLY_DEBOUNCE_MS = Number(process.env.REPLY_DEBOUNCE_MS || 0);          // burst-batch window before processing (0 = instant)
const USER_QUIET_WAIT_MS = Number(process.env.USER_QUIET_WAIT_MS || 600);      // quiet required after the user stops typing before we send
const BUBBLE_CADENCE_MS = Number(process.env.BUBBLE_CADENCE_MS || 300);        // gap between bubbles (never before the first)
const BUBBLE_CADENCE_MAX_MS = Number(process.env.BUBBLE_CADENCE_MAX_MS || 800); // hard cap on the cadence

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

function setUserTyping(chatId: string, isTyping: boolean) {
  userTypingState.set(chatId, isTyping);
  userTypingVersion.set(chatId, (userTypingVersion.get(chatId) || 0) + 1);
}

function clearTypingAfterMessage(chatId: string) {
  const versionAtMessage = userTypingVersion.get(chatId) || 0;

  setTimeout(() => {
    if ((userTypingVersion.get(chatId) || 0) !== versionAtMessage || !userTypingState.get(chatId)) {
      return;
    }

    setUserTyping(chatId, false);
    const pending = pendingChats.get(chatId);
    if (pending) {
      pending.isTyping = false;
      startDebounceTimer(chatId);
    }
  }, 250);
}

async function waitForUserQuiet(chatId: string) {
  if (!userTypingState.get(chatId)) return;

  console.log(`[main] Pausing agent send because user is currently typing...`);
  await stopTyping(chatId);

  while (true) {
    while (userTypingState.get(chatId)) {
      await sleep(500);
    }

    const quietVersion = userTypingVersion.get(chatId) || 0;
    await sleep(USER_QUIET_WAIT_MS);

    if (!userTypingState.get(chatId) && (userTypingVersion.get(chatId) || 0) === quietVersion) {
      return;
    }

    console.log(`[main] User typed again during quiet window. Restarting ${USER_QUIET_WAIT_MS}ms wait...`);
  }
}

async function processPendingChat(chatId: string) {
  const pending = pendingChats.get(chatId);
  if (!pending) return;

  if (pending.isProcessing) {
    return;
  }

  if (pending.isTyping || userTypingState.get(chatId)) {
    startDebounceTimer(chatId);
    return;
  }

  if (pending.messages.length === 0) {
    pendingChats.delete(chatId);
    return;
  }

  pending.isProcessing = true;

  try {
    await waitForUserQuiet(chatId);

    const messagesToProcess = pending.messages.splice(0);
    if (messagesToProcess.length === 0) {
      return;
    }

    // Combine all currently queued messages into one agent prompt.
    const combinedText = messagesToProcess.map(m => m.text).filter(Boolean).join('\n\n');
    const combinedImages = messagesToProcess.flatMap(m => m.images);
    const combinedAudio = messagesToProcess.flatMap(m => m.audio);
    const lastMsg = messagesToProcess[messagesToProcess.length - 1];

    console.log(`[main] Processing ${messagesToProcess.length} queued message${messagesToProcess.length === 1 ? '' : 's'} as one prompt`);
    await processMessage(
      pending.agentClient,
      chatId,
      lastMsg.from,
      combinedText,
      lastMsg.messageId,
      combinedImages,
      combinedAudio,
      lastMsg.incomingEffect,
      lastMsg.incomingReplyTo,
      lastMsg.service
    );
  } catch (error) {
    console.error(`[main] Error processing debounced chat ${chatId}:`, error);
  } finally {
    pending.isProcessing = false;
    if (pending.messages.length > 0) {
      startDebounceTimer(chatId);
    } else {
      pendingChats.delete(chatId);
    }
  }
}

function startDebounceTimer(chatId: string) {
  const pending = pendingChats.get(chatId);
  if (!pending) return;

  if (pending.timer) {
    clearTimeout(pending.timer);
  }

  pending.timer = setTimeout(() => {
    pending.timer = null;
    if (!pending.isTyping && !pending.isProcessing) {
      processPendingChat(chatId);
    }
  }, REPLY_DEBOUNCE_MS);
}

interface SendBubbleOpts {
  effectForLast?: MessageEffect;  // an iMessage effect attaches only to the final text bubble
  replyToFirst?: ReplyTo;         // thread-reply attaches only to the first bubble
  record?: boolean;               // append the joined text to history (default true)
}

/**
 * Send pre-split bubbles fast, with an HONEST typing indicator and no fake per-word
 * delay. The indicator is (re)started per bubble because it auto-expires; a small
 * env-tunable cadence separates bubbles so they don't all land at once. waitForUserQuiet
 * keeps us from talking over the user. This is the single send path for both the live
 * reply and out-of-band follow-ups (Ops, sweeper, email, post-OAuth).
 */
async function sendBubbles(chatId: string, bubbles: string[], opts: SendBubbleOpts = {}): Promise<void> {
  if (bubbles.length === 0) return;
  for (let i = 0; i < bubbles.length; i++) {
    if (i > 0) await sleep(Math.min(BUBBLE_CADENCE_MS, BUBBLE_CADENCE_MAX_MS));
    await waitForUserQuiet(chatId);
    await startTyping(chatId);
    const isLast = i === bubbles.length - 1;
    await sendMessage(
      chatId,
      bubbles[i],
      isLast ? opts.effectForLast : undefined,
      i === 0 ? opts.replyToFirst : undefined,
    );
  }
  if (opts.record !== false) await addMessage(chatId, 'assistant', bubbles.join(' '));
}

/**
 * Send an out-of-band message (Ops follow-up, proactive alert, post-OAuth reply)
 * using the same fast pacing as a normal reply. Splits on "---"/newlines into
 * separate bubbles. Records to history by default.
 */
async function sendFollowUp(chatId: string, text: string, record = true): Promise<void> {
  const bubbles = splitIntoBubbles(text);
  await sendBubbles(chatId, bubbles, { record });
}

/** Re-run a request after Gmail connects (the OAuth callback fires this). */
async function runDeferredTask(task: DeferredTask): Promise<void> {
  try {
    const profile = await getUserProfile(task.agentHandle);
    const result = await convoClient.chat(task.chatId, task.request, [], [], {
      isGroupChat: false, participantNames: [], chatName: null,
      senderHandle: task.agentHandle, senderProfile: profile,
    });
    if (result.delegatedTask) void runOpsAndFollowUp(result.delegatedTask, sendFollowUp);
    else if (result.text) await sendFollowUp(task.chatId, result.text, false);
  } catch (err) {
    console.error('[main] runDeferredTask failed', err);
  }
}

// The core processing logic extracted from the webhook handler
async function processMessage(agentClient: AgentClient, chatId: string, from: string, text: string, messageId: string, images: ExtractedMedia[], audio: ExtractedMedia[], incomingEffect?: MessageEffect, incomingReplyTo?: ReplyTo, service?: MessageService) {

  const start = Date.now();
  console.log(`[main] Processing message from ${from}`);

  // Track message count for this chat
  const count = (chatMessageCount.get(chatId) || 0) + 1;
  chatMessageCount.set(chatId, count);

  // Share contact card on first message or every N messages
  const shouldShareContact = count === 1 || count % CONTACT_CARD_INTERVAL === 0;

  // Mark as read, start typing, get chat info, and fetch user profile in parallel
  const parallelTasks: Promise<unknown>[] = [markAsRead(chatId), startTyping(chatId), getChat(chatId), getUserProfile(from)];
  if (shouldShareContact) {
    console.log(`[main] Sharing contact card (message #${count})`);
    parallelTasks.push(shareContactCard(chatId));
  }
  const [, , chatInfo, senderProfile] = await Promise.all(parallelTasks) as [void, void, Awaited<ReturnType<typeof getChat>>, Awaited<ReturnType<typeof getUserProfile>>];
  console.log(`[timing] markAsRead+startTyping+getChat+getProfile${shouldShareContact ? '+shareContact' : ''}: ${Date.now() - start}ms`);
  if (senderProfile?.name) {
    console.log(`[main] Known user: ${senderProfile.name} (${senderProfile.facts.length} facts)`);
  }

  // Determine if this is a group chat (more than 2 participants)
  const isGroupChat = chatInfo.handles.length > 2;
  const participantNames = chatInfo.handles.map(h => h.handle);

  // In group chats, check if agent should respond, react, or ignore
  // Always respond to voice memos/images - someone sending media is clearly trying to communicate
  if (isGroupChat && audio.length === 0 && images.length === 0) {
    await waitForUserQuiet(chatId);
    const { action, reaction: quickReaction } = await agentClient.getGroupChatAction(text, from, chatId);

    if (action === 'ignore') {
      console.log(`[main] Ignoring group chat message`);
      return;
    }

    if (action === 'react') {
      // Just send a reaction, no full response needed
      if (quickReaction) {
        await sendReaction(messageId, quickReaction);
        console.log(`[timing] quick reaction: ${Date.now() - start}ms`);

        // Save to conversation history so agent knows what happened (include sender for group chats)
        await addMessage(chatId, 'user', text, from);
        const reactionDisplay = quickReaction.type === 'custom' ? (quickReaction as { type: 'custom'; emoji: string }).emoji : quickReaction.type;
        await addMessage(chatId, 'assistant', `[reacted with ${reactionDisplay}]`);

        console.log(`[main] Reacted to ${from} with ${reactionDisplay}`);
      }
      return;
    }

    console.log(`[main] Agent should respond to this group message`);
  } else if (isGroupChat) {
    console.log(`[main] Responding to group media (skipping classifier)`);
  }

  // Get agent's response (typing indicator shows while this runs)
  await waitForUserQuiet(chatId);
  const { text: responseText, reaction, effect, renameChat, rememberedUser, generatedImage, groupChatIcon, removeMember, delegatedTask, gmailConsentUrl } = await agentClient.chat(chatId, text, images, audio, {
    isGroupChat,
    participantNames,
    chatName: chatInfo.display_name,
    incomingEffect,
    senderHandle: from,
    senderProfile,
    service,
  });
  console.log(`[timing] agent: ${Date.now() - start}ms`);
  console.log(`[debug] responseText: ${responseText ? `"${responseText.substring(0, 50)}..."` : 'null'}, effect: ${effect ? JSON.stringify(effect) : 'null'}, renameChat: ${renameChat || 'null'}, generatedImage: ${generatedImage ? 'yes' : 'null'}, removeMember: ${removeMember || 'null'}`);

  // Send reaction if agent wants to
  if (reaction) {
    await sendReaction(messageId, reaction);
    console.log(`[timing] reaction: ${Date.now() - start}ms`);
  }

  // Rename group chat if agent wants to
  if (renameChat && isGroupChat) {
    await renameGroupChat(chatId, renameChat);
    console.log(`[timing] renameChat: ${Date.now() - start}ms`);
  }

  // Remove member from group chat if agent wants to
  if (removeMember && isGroupChat) {
    try {
      await removeParticipant(chatId, removeMember);
      console.log(`[timing] removeMember: ${Date.now() - start}ms`);
    } catch (error) {
      console.error(`[main] Failed to remove member ${removeMember}:`, error);
    }
  }

  // Send text response if there is one (with optional effect)
  let finalText = responseText;
  if (!finalText && effect) {
    console.log(`[main] Agent sent effect without text, getting message...`);
    finalText = await agentClient.getTextForEffect(effect.name);
    console.log(`[timing] effect text followup: ${Date.now() - start}ms`);
  }

  // If agent renamed chat but didn't send text, add a simple acknowledgment (group chats only)
  if (!finalText && renameChat && isGroupChat) {
    console.log(`[main] Agent renamed chat without text, adding acknowledgment`);
    finalText = `renamed the chat to "${renameChat}" 😎`;
  }

  // If agent used remember_user without text, just log it - no automatic acknowledgments
  if (!finalText && rememberedUser) {
    console.log(`[main] Agent saved user info without text response (no auto-ack)`);
  }

  if (finalText || generatedImage || groupChatIcon) {
    // Split into separate chat bubbles (on --- / newlines / sentence punctuation).
    const messages = finalText ? splitIntoBubbles(finalText) : [];

    // If the incoming message was a reply, continue the thread by replying to that message
    const replyTo = incomingReplyTo ? { message_id: messageId } : undefined;

    // Send text messages first (before generating image). The Convo client already
    // recorded the assistant turn, so don't double-record here (record: false).
    if (messages.length > 0) {
      await sendBubbles(chatId, messages, {
        effectForLast: !generatedImage ? (effect ?? undefined) : undefined,
        replyToFirst: replyTo,
        record: false,
      });
      console.log(`[timing] sendMessage (${messages.length} text msg${messages.length !== 1 ? 's' : ''}): ${Date.now() - start}ms`);
    }

    // Now generate and send image if requested
    if (generatedImage) {
      await startTyping(chatId);
      console.log(`[main] Generating image after sending text...`);
      const imageUrl = await agentClient.generateImage(generatedImage.prompt);
      if (imageUrl) {
        await new Promise(resolve => setTimeout(resolve, 300));
        await sendMessage(chatId, '', effect ?? undefined, undefined, [{ url: imageUrl }]);
        await addMessage(chatId, 'assistant', `[generated an image: ${generatedImage.prompt.substring(0, 50)}...]`);
        console.log(`[timing] generateImage + sendImage: ${Date.now() - start}ms`);
      } else {
        await sendMessage(chatId, 'sorry the image didnt work, try again?');
        console.log(`[main] Image generation failed`);
      }
    }

    // Generate and set group chat icon if requested
    if (groupChatIcon && isGroupChat) {
      await startTyping(chatId);
      console.log(`[main] Generating group chat icon...`);
      const imageUrl = await agentClient.generateImage(groupChatIcon.prompt);
      if (imageUrl) {
        await setGroupChatIcon(chatId, imageUrl);
        await addMessage(chatId, 'assistant', `[set group chat icon]`);
        console.log(`[timing] generateIcon + setIcon: ${Date.now() - start}ms`);
      } else {
        await sendMessage(chatId, 'sorry couldnt set the icon, try again?');
        console.log(`[main] Group icon generation failed`);
      }
    }

    const extras = [effect && 'effect', replyTo && 'thread', generatedImage && 'image', groupChatIcon && 'icon', removeMember && 'removeMember'].filter(Boolean).join(', ');
    console.log(`[timing] total: ${Date.now() - start}ms (${extras || 'text only'})`);
  } else if (reaction) {
    console.log(`[main] Reaction-only response (saved to history for context)`);
  }

  // Send the Gmail consent link as its own tappable bubble (after the ack text).
  if (gmailConsentUrl) {
    await sendBubbles(chatId, [gmailConsentUrl], { record: false });
    console.log(`[main] Sent Gmail consent link to ${from}`);
  }

  // Kick off delegated deep work out-of-band; the follow-up arrives via sendFollowUp.
  if (delegatedTask) {
    console.log(`[main] Delegating ${delegatedTask.kind} task to Ops`);
    void runOpsAndFollowUp(delegatedTask, sendFollowUp);
  }

  console.log(`[main] Reply sent to ${from}`);
}

const createAgentWebhookHandler = (agentClient: AgentClient) => {
  return createWebhookHandler(
    async (chatId, from, text, messageId, images, audio, incomingEffect, incomingReplyTo, service) => {
      if (!pendingChats.has(chatId)) {
        pendingChats.set(chatId, {
          chatId,
          messages: [],
          timer: null,
          isTyping: userTypingState.get(chatId) || false,
          isProcessing: false,
          agentClient
        });
      }

      const pending = pendingChats.get(chatId)!;
      pending.messages.push({
        from, text, messageId, images, audio, incomingEffect, incomingReplyTo, service
      });

      clearTypingAfterMessage(chatId);
      startDebounceTimer(chatId);
    },
    // onTypingStarted
    async (chatId) => {
      setUserTyping(chatId, true);
      const pending = pendingChats.get(chatId);
      if (pending) {
        pending.isTyping = true;
        if (pending.timer) {
          clearTimeout(pending.timer);
          pending.timer = null;
        }
      }
    },
    // onTypingStopped
    async (chatId) => {
      setUserTyping(chatId, false);
      const pending = pendingChats.get(chatId);
      if (pending) {
        pending.isTyping = false;
        startDebounceTimer(chatId);
      }
    }
  );
};

// Gmail per-user OAuth callback (consent link is generated in chat by Maria).
// onConnected: persist their chat + backfill their inbox so reminders start flowing.
app.use(createOAuthRouter({
  sendFollowUp,
  runDeferredTask,
  onConnected: (handle, chatId) => {
    void ensureChatId(handle, chatId);
    void ingestForHandle(handle, chatId, { backfill: true });
  },
}));

// In-app prompt diagnostics dashboard (guarded by DEBUG_TOKEN / localhost).
app.use(createDiagnosticsRouter());

// Primary webhook — Maria (Convo agent, delegates to Ops). The casts bridge each
// agent's concrete client to the relaxed AgentClient contract.
app.post('/webhook', createAgentWebhookHandler(convoClient as unknown as AgentClient));

// Legacy webhook — original Deepseek persona, kept as a regression anchor.
app.post('/webhook/deepseek', createAgentWebhookHandler(deepseekClient as unknown as AgentClient));

// Start server
app.listen(PORT, () => {
  // Proactive deadline sweeper (fires due reminders) + email poller (creates them
  // from new mail once Gmail is connected). Both reuse the paced sender.
  startSweeper(sendFollowUp);
  startEmailPoller();

  console.log(`
╔═══════════════════════════════════════════════════════╗
║          Project Maria — Real-Estate Assistant         ║
╠═══════════════════════════════════════════════════════╣
║  Server running on http://localhost:${PORT}              ║
║                                                       ║
║  Endpoints:                                           ║
║    POST /webhook                 - Maria (Convo→Ops)   ║
║    POST /webhook/deepseek        - legacy persona      ║
║    GET  /oauth/google/callback   - Gmail OAuth         ║
║    GET  /debug                   - Prompt diagnostics  ║
║    GET  /health                  - Health check        ║
║                                                       ║
║  Next steps:                                          ║
║    1. Run: ngrok http ${PORT}                            ║
║    2. Configure webhook URL in Linq Blue              ║
║    3. Text your Linq Blue number!                     ║
╚═══════════════════════════════════════════════════════╝
  `);
});
