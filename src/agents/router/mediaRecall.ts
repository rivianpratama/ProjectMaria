import { callLLM } from '../../llm/callLLM.js';
import { getPreference, setPreference } from '../../db/repositories/memory.js';
import { hasMedia, type IncomingMedia } from '../../webhook/types.js';

// Re-analysis of previously-sent media. Conversation history is text-only, so when a text follow-up
// needs RAW detail from an earlier image/video/voice memo/document ("zoom into the corner", "read the
// 3rd line"), the text model (DeepSeek) can't help — it never saw the file. A tiny DeepSeek classifier
// (the 'reanalyze' role) decides whether re-examination is needed; if so and the media is still within
// the recall window, the router re-routes to Convo-MM with it re-attached. The media (URLs + mimeTypes
// only) is stashed in a durable per-handle pref, mirroring `recent_research`.

// How long after the user SENT media we can still re-attach it. Past this we apologize and ask them to
// resend. NOTE: Linq CDN URLs are short-lived, so even inside this window a re-fetch can fail (Convo-MM
// then degrades to "can't see it"); guaranteeing the full day would require storing the bytes. Env-tunable.
export const MEDIA_RECALL_TTL_MS = Number(process.env.MEDIA_RECALL_TTL_MS || 24 * 60 * 60 * 1000);

const RECENT_MEDIA_PREF = 'recent_media';

interface StoredRecentMedia {
  chatId: string;      // scope recall to the same conversation
  media: IncomingMedia; // URLs + mimeTypes only (small)
  at: number;          // epoch ms the media was received
}

// How long a BARE DEICTIC ("what about it?", "and that one?") can still mean the attachment. A
// deictic points at whatever is freshest in the conversation — minutes after a photo, "it" is very
// plausibly the photo; a day later, "that one" is about whatever they're discussing NOW, and
// recalling the old photo makes Maria bring up an attachment nobody asked about. Explicit media
// words ("the photo", "that contract", "zoom in") keep the full recall window. Env-tunable.
export const DEICTIC_RECALL_MS = Number(process.env.DEICTIC_RECALL_MS || 15 * 60 * 1000);

// Cheap sync pre-filter: does this text plausibly refer to a previously-sent attachment? Keeps the
// pref read + DeepSeek classifier off ordinary text turns. Generous by design — the classifier is the
// real gate — mirroring the regex-then-LLM screen in memory/preferences.ts.
const MEDIA_REFERENCE_RE = new RegExp([
  // media nouns
  'photos?|pics?|pictures?|images?|screenshots?|screen shots?|videos?|clips?|footage|memos?|recordings?|voice notes?|audio',
  'docs?|documents?|pdfs?|files?|contracts?|attachments?|receipts?|statements?|scans?',
  // re-examination cues
  'zoom|crop|enlarge|re-?read|re-?check|read (it|that|the|again)|look (at (it|that)|again)|what did (it|that|the)',
  'in the (photo|pic|picture|image|video|doc|pdf|file|scan|contract)|corner|background|foreground|caption',
].join('|'), 'i');

// A bare deictic in a short message ("what about it?", "and that one?") — likely a follow-up.
const DEICTIC_RE = /\b(it|that|this|those|these|them|one)\b/i;

/**
 * 'explicit' = names media or a re-examination cue (honors the full recall window).
 * 'deictic'  = a bare "it/that/this/one" in a short message (only trusted for FRESH media —
 *              the caller gates it with DEICTIC_RECALL_MS).
 */
export type MediaReference = 'explicit' | 'deictic' | null;

export function mightReferencePriorMedia(text: string): MediaReference {
  const t = text.trim();
  if (!t) return null;
  if (MEDIA_REFERENCE_RE.test(t)) return 'explicit';
  return DEICTIC_RE.test(t) && t.split(/\s+/).length <= 8 ? 'deictic' : null;
}

/** Stash the media from a fresh media turn so a later text follow-up can recall it (overwrites the last). */
export async function rememberMedia(handle: string, chatId: string, media: IncomingMedia): Promise<void> {
  try {
    const value: StoredRecentMedia = { chatId, media, at: Date.now() };
    await setPreference(handle, RECENT_MEDIA_PREF, value);
  } catch (err) {
    console.error('[mediaRecall] rememberMedia failed', err);
  }
}

/** The most recent media stashed for this handle+chat, or null (none / different chat / no media). */
export async function recallMedia(handle: string, chatId: string): Promise<{ media: IncomingMedia; at: number } | null> {
  const rec = await getPreference<StoredRecentMedia>(handle, RECENT_MEDIA_PREF);
  if (!rec || rec.chatId !== chatId || !rec.media || !hasMedia(rec.media)) return null;
  return { media: rec.media, at: typeof rec.at === 'number' ? rec.at : 0 };
}

/** Human phrase for the stashed media, e.g. "a photo", "a PDF + 2 photos". */
function describeMedia(media: IncomingMedia): string {
  const bits: string[] = [];
  const n = (c: number, one: string, many: string) => (c === 1 ? one : `${c} ${many}`);
  if (media.images.length) bits.push(n(media.images.length, 'a photo', 'photos'));
  if (media.video.length) bits.push(n(media.video.length, 'a video', 'videos'));
  if (media.audio.length) bits.push(n(media.audio.length, 'a voice memo', 'voice memos'));
  if (media.docs.length) bits.push(n(media.docs.length, 'a document', 'documents'));
  return bits.join(' + ') || 'an attachment';
}

/** Human phrase for how long ago the media was sent, for the classifier and Convo-MM framing. */
export function describeAge(ageMs: number): string {
  const min = Math.round(ageMs / 60_000);
  if (min < 2) return 'moments ago';
  if (min < 60) return `about ${min} minutes ago`;
  const h = Math.round(min / 60);
  if (h < 24) return h === 1 ? 'about an hour ago' : `about ${h} hours ago`;
  return 'about a day ago';
}

/**
 * Tiny DeepSeek YES/NO: does answering `userText` require RE-EXAMINING the earlier attachment for
 * detail not already in the conversation? YES → the router re-routes to Convo-MM. Fails safe to false
 * on any error (the turn just proceeds on the text model).
 *
 * The classifier is given the media's AGE and the recent conversation — without them it judged
 * "what about that one?" against a bare "user earlier shared a photo" and said YES to messages that
 * were about the live topic, which is exactly how day-old photos kept resurfacing. Ambiguity
 * defaults to NO: a wrong NO costs one "which one do you mean?" turn, a wrong YES makes Maria
 * bring up an old attachment nobody asked about.
 */
export async function needsMediaReanalysis(
  userText: string,
  media: IncomingMedia,
  ctx: { ageMs: number; recentLines?: string },
): Promise<boolean> {
  try {
    const recent = ctx.recentLines
      ? `\nRecent conversation (what "it"/"that" most likely refers to):\n${ctx.recentLines}\n`
      : '';
    const res = await callLLM({
      role: 'reanalyze',
      maxTokens: 8,
      system: `The user shared ${describeMedia(media)} with a real-estate assistant ${describeAge(ctx.ageMs)}. Decide if answering their NEW message requires RE-EXAMINING that file — looking at the image/video again, re-listening to the audio, or re-reading the document — for detail that ISN'T already in the conversation. Reply with exactly one word: YES or NO.\nYES only when the message is UNAMBIGUOUSLY about that file and needs raw detail from it (e.g. "zoom into the corner", "read the 3rd line", "what's in the background of the photo", "what did the memo say exactly").\nNO if it's answerable from what was already discussed, could plausibly be about the current conversation topic instead of the file, or is unrelated. The older the file, the less likely a vague reference means it. When unsure, NO.`,
      messages: [{ role: 'user', content: `${recent}\nNew message: "${userText.trim()}"\n\nRe-examine the file to answer? YES or NO.` }],
      trace: { label: 'reanalyze' },
    });
    return (res.text || '').toUpperCase().includes('YES');
  } catch (err) {
    console.error('[mediaRecall] needsMediaReanalysis failed', err);
    return false;
  }
}
