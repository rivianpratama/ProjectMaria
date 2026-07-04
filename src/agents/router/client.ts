import { hasMedia, type IncomingMedia } from '../../webhook/types.js';
import { addMessage, getConversation } from '../../state/conversation.js';
import * as convo from '../convo/client.js';
import * as convomm from '../convomm/client.js';
import { emptyExtras } from '../convo/shared.js';
import { voiceOutcome } from '../fallfirm/client.js';
import type { ChatContext, ChatResponse } from '../convo/shared.js';
import {
  MEDIA_RECALL_TTL_MS, DEICTIC_RECALL_MS, mightReferencePriorMedia, rememberMedia, recallMedia, needsMediaReanalysis,
} from './mediaRecall.js';

// Media router: the single front-line entry the webhook is wired to. It picks which agent handles the
// turn based on whether media is involved — text (and slash commands) stay on the text Convo model;
// anything with an image/audio/video/document goes to the multimodal Convo-MM subagent, which ingests
// it natively. It also handles RE-ANALYSIS: a later text follow-up that needs detail from an earlier
// attachment (which history, being text-only, has lost) is detected by a tiny DeepSeek classifier and
// re-routed to Convo-MM with the recalled media re-attached. All three agents share the same persona,
// tools, and tool-result handling (../convo/shared).

// Slash commands are text control commands — keep them on Convo even if media is attached (e.g. an
// image sent alongside "/clear" should still clear), so the command handling lives in one place.
const COMMANDS = new Set(['/help', '/clear', '/forget me', '/forgetme']);

export async function chat(
  chatId: string,
  userMessage: string,
  media: IncomingMedia,
  chatContext?: ChatContext,
): Promise<ChatResponse> {
  const cmd = userMessage.toLowerCase().trim();
  if (COMMANDS.has(cmd)) {
    return convo.chat(chatId, userMessage, media.images, media.audio, chatContext);
  }

  const handle = chatContext?.senderHandle;

  // Fresh media this turn → Convo-MM (native), and stash it so a later text follow-up can recall it.
  if (hasMedia(media)) {
    if (handle) void rememberMedia(handle, chatId, media);
    return convomm.chat(chatId, userMessage, media, chatContext);
  }

  // Text-only: it might be a follow-up that needs an earlier attachment re-examined. Cheap regex gate
  // first (keeps ordinary turns free), then a durable pref read + a tiny DeepSeek YES/NO before paying
  // for the multimodal path.
  const ref = handle ? mightReferencePriorMedia(userMessage) : null;
  if (handle && ref) {
    const recalled = await recallMedia(handle, chatId);
    if (recalled) {
      const ageMs = Date.now() - recalled.at;
      // A bare deictic ("what about that one?") points at whatever is freshest in the conversation.
      // It only plausibly means the attachment while the attachment IS the fresh thing — past that,
      // treating "it/that" as the old photo is how Maria kept resurfacing yesterday's attachment on
      // ordinary follow-ups. Explicit references ("the photo", "zoom in") keep the full window.
      const deicticTooOld = ref === 'deictic' && ageMs > DEICTIC_RECALL_MS;
      if (!deicticTooOld) {
        // Give the classifier the live topic + the media's age, so "that one" is judged against
        // what's actually being discussed, not against the attachment in a vacuum.
        const recentLines = (await getConversation(chatId)).slice(-6)
          .map(m => `${m.role === 'assistant' ? 'maria' : 'user'}: ${m.content}`).join('\n');
        if (await needsMediaReanalysis(userMessage, recalled.media, { ageMs, recentLines })) {
          if (ageMs <= MEDIA_RECALL_TTL_MS) {
            // Re-attach the earlier media and let Convo-MM look again, FRAMED as a recall — never as
            // a fresh send. `at` is NOT refreshed — the recall window runs from the original send.
            return convomm.chat(chatId, userMessage, recalled.media, chatContext, { ageMs });
          }
          // Referenced, but older than the recall window — Fallfirm voices the honest miss (floor
          // underneath), instead of guessing at the attachment or shipping dev copy.
          const apology = await voiceOutcome({ kind: 'failed', summary: "the attachment they're pointing back to is older than you can pull up again", nextStep: 'ask them to send it again' }, chatId, handle);
          await addMessage(chatId, 'user', userMessage, handle);
          await addMessage(chatId, 'assistant', apology.split(/(?:---|[\r\n]+)/).map(s => s.trim()).filter(Boolean).join(' '));
          return { text: apology, ...emptyExtras() };
        }
      }
    }
  }

  return convo.chat(chatId, userMessage, media.images, media.audio, chatContext);
}

// The rest of the AgentClient surface is unchanged — reuse Convo's (group-chat classify runs on the
// text/classify model; effects + image-gen are text-only).
export { getGroupChatAction, getTextForEffect, generateImage } from '../convo/client.js';
