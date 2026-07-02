import { formatFromMime } from './transcribe.js';
import type { LlmRequest, LlmContentBlock } from './types.js';

// Native audio/video for the OpenRouter multimodal route. Like images (see inlineImages.ts),
// messaging-CDN links (e.g. Linq's) aren't publicly fetchable, and Gemini/Vertex can't fetch remote
// media anyway — audio must be base64 (no URL form at all), and video needs a base64 data URL. So we
// fetch each block server-side and inline it: audio blocks get `{ data, format }`, video blocks get
// `{ data }` (the mapper wraps it into a data: URL). Kept separate from inlineImages so the image
// path — whose only job is rewriting a `url` string — stays simple and its tests stay green.

// Base64 inflates ~33%, and the VM heap is capped (--max-old-space-size). Cap the RAW bytes (checked
// BEFORE encoding, so oversized media is never base64-encoded into memory). Over cap ⇒ skip + log.
const MAX_MEDIA_BYTES = Number(process.env.LLM_MAX_MEDIA_BYTES || 10 * 1024 * 1024);

export interface FetchedMedia { base64: string; mime: string; bytes: number }
type MediaFetcher = (url: string, fallbackMime: string) => Promise<FetchedMedia | null>;

/** Fetch a remote media URL and return its base64 + resolved mime, or null on failure/oversize. */
export async function fetchMediaAsBase64(url: string, fallbackMime: string): Promise<FetchedMedia | null> {
  try {
    const resp = await fetch(url);
    if (!resp.ok) {
      console.warn(`[llm] media fetch failed (${resp.status}) for ${url.slice(0, 80)}`);
      return null;
    }
    const buf = Buffer.from(await resp.arrayBuffer());
    if (buf.byteLength > MAX_MEDIA_BYTES) {
      console.warn(`[llm] media ${Math.round(buf.byteLength / 1024)}KB exceeds ${Math.round(MAX_MEDIA_BYTES / 1024)}KB cap — skipping ${url.slice(0, 80)}`);
      return null;
    }
    const mime = (resp.headers.get('content-type') || '').split(';')[0].trim() || fallbackMime;
    return { base64: buf.toString('base64'), mime, bytes: buf.byteLength };
  } catch (err) {
    console.warn('[llm] media fetch error:', err);
    return null;
  }
}

/**
 * Return a copy of `req` with every remote audio/video block inlined to base64. Audio blocks gain
 * `data` + `format`; video blocks gain `data` (+ resolved `mimeType`). Blocks already carrying `data`
 * (or with no `url`) are left untouched; a fetch/size failure DROPS that block (a partial part would
 * 400 at the provider). Image/text/document blocks are untouched (images handled by inlineImageBlocks,
 * documents already carry base64). Returns the SAME req object when nothing changed. Fetcher is
 * injectable for testing.
 */
export async function inlineMediaBlocks(
  req: LlmRequest,
  fetchMedia: MediaFetcher = fetchMediaAsBase64,
): Promise<LlmRequest> {
  let touched = false;
  const messages = await Promise.all(req.messages.map(async m => {
    if (!Array.isArray(m.content)) return m;
    const mapped = await Promise.all(m.content.map(async (b): Promise<LlmContentBlock | null> => {
      if (b.type === 'audio') {
        if (b.data || !b.url) return b;               // already inlined, or nothing to fetch
        const got = await fetchMedia(b.url, b.mimeType);
        touched = true;
        if (!got) return null;                        // fetch/size failure → drop the block
        return { ...b, data: got.base64, format: formatFromMime(got.mime || b.mimeType) };
      }
      if (b.type === 'video') {
        if (b.data || !b.url) return b;
        const got = await fetchMedia(b.url, b.mimeType);
        touched = true;
        if (!got) return null;
        return { ...b, data: got.base64, mimeType: got.mime || b.mimeType };
      }
      return b;                                        // text / image / document untouched
    }));
    return { ...m, content: mapped.filter((b): b is LlmContentBlock => b !== null) };
  }));
  return touched ? { ...req, messages } : req;
}
