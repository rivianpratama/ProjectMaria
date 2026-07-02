import { hasMedia, type IncomingMedia } from '../../webhook/types.js';
import { addMessage } from '../../state/conversation.js';
import * as convo from '../convo/client.js';
import * as convomm from '../convomm/client.js';
import { emptyExtras } from '../convo/shared.js';
import type { ChatContext, ChatResponse } from '../convo/shared.js';
import {
  MEDIA_RECALL_TTL_MS, mightReferencePriorMedia, rememberMedia, recallMedia, needsMediaReanalysis,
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
  if (handle && mightReferencePriorMedia(userMessage)) {
    const recalled = await recallMedia(handle, chatId);
    if (recalled && await needsMediaReanalysis(userMessage, recalled.media)) {
      if (Date.now() - recalled.at <= MEDIA_RECALL_TTL_MS) {
        // Re-attach the earlier media and let Convo-MM look again. `at` is NOT refreshed — the recall
        // window runs from when they originally sent it.
        return convomm.chat(chatId, userMessage, recalled.media, chatContext);
      }
      // Referenced, but older than the recall window — be honest instead of guessing at it.
      const apology = 'sorry, i cant pull that one back up anymore\n---\nmind sending it again?';
      await addMessage(chatId, 'user', userMessage, handle);
      await addMessage(chatId, 'assistant', apology.split(/(?:---|[\r\n]+)/).map(s => s.trim()).filter(Boolean).join(' '));
      return { text: apology, ...emptyExtras() };
    }
  }

  return convo.chat(chatId, userMessage, media.images, media.audio, chatContext);
}

// The rest of the AgentClient surface is unchanged — reuse Convo's (group-chat classify runs on the
// text/classify model; effects + image-gen are text-only).
export { getGroupChatAction, getTextForEffect, generateImage } from '../convo/client.js';
