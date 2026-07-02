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

export function mightReferencePriorMedia(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (MEDIA_REFERENCE_RE.test(t)) return true;
  return DEICTIC_RE.test(t) && t.split(/\s+/).length <= 8;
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

/**
 * Tiny DeepSeek YES/NO: does answering `userText` require RE-EXAMINING the earlier attachment for
 * detail not already in the conversation? YES → the router re-routes to Convo-MM. Fails safe to false
 * on any error (the turn just proceeds on the text model).
 */
export async function needsMediaReanalysis(userText: string, media: IncomingMedia): Promise<boolean> {
  try {
    const res = await callLLM({
      role: 'reanalyze',
      maxTokens: 8,
      system: `The user earlier shared ${describeMedia(media)} with a real-estate assistant. Decide if answering their NEW message requires RE-EXAMINING that file — looking at the image/video again, re-listening to the audio, or re-reading the document — for detail that ISN'T already in the conversation. Reply with exactly one word: YES or NO.\nYES for asks that need raw detail from the file (e.g. "zoom into the corner", "read the 3rd line", "what's in the background", "what did the memo say exactly", "what's the number on it"). NO if it's answerable from what was already discussed, or is unrelated to that file.`,
      messages: [{ role: 'user', content: `New message: "${userText.trim()}"\n\nRe-examine the file to answer? YES or NO.` }],
      trace: { label: 'reanalyze' },
    });
    return (res.text || '').toUpperCase().includes('YES');
  } catch (err) {
    console.error('[mediaRecall] needsMediaReanalysis failed', err);
    return false;
  }
}
