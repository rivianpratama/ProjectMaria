import OpenAI from 'openai';

// Voice-memo transcription via OpenRouter's multimodal audio input (no OpenAI/Whisper).
// Linq delivers voice memos as media parts (audio/mp4 = m4a from cdn.linqapp.com).
// OpenRouter takes an `input_audio` content block: base64 data + a format string
// (wav/mp3/m4a/aac/ogg/flac/...). The model must be audio-capable — default to a
// Gemini flash model (accepts m4a); override with TRANSCRIBE_MODEL.
// Ref: https://openrouter.ai/docs/guides/overview/multimodal/audio

const TRANSCRIBE_MODEL = process.env.TRANSCRIBE_MODEL || 'google/gemini-2.5-flash';

const client = process.env.OPENROUTER_API_KEY
  ? new OpenAI({ apiKey: process.env.OPENROUTER_API_KEY, baseURL: 'https://openrouter.ai/api/v1' })
  : null;

/** Map an audio MIME type to the OpenRouter `format` string. Shared with the media inliner. */
export function formatFromMime(mime: string): string {
  const m = (mime || '').toLowerCase();
  if (m.includes('mp4') || m.includes('m4a') || m.includes('aac')) return 'm4a'; // iMessage voice memos
  if (m.includes('mpeg') || m.includes('mp3')) return 'mp3';
  if (m.includes('wav')) return 'wav';
  if (m.includes('ogg') || m.includes('opus')) return 'ogg';
  if (m.includes('flac')) return 'flac';
  if (m.includes('aiff')) return 'aiff';
  return 'm4a';
}

/**
 * Fetch a voice-memo URL and transcribe it through OpenRouter audio input.
 * Returns the transcript text, or null on any failure (callers degrade gracefully).
 */
export async function transcribeAudio(url: string, mimeType = 'audio/mp4'): Promise<string | null> {
  if (!client) {
    console.error('[transcribe] OPENROUTER_API_KEY not set — cannot transcribe voice memos');
    return null;
  }
  try {
    const resp = await fetch(url);
    if (!resp.ok) {
      console.error(`[transcribe] failed to fetch audio: ${resp.status}`);
      return null;
    }
    const buffer = Buffer.from(await resp.arrayBuffer());
    const format = formatFromMime(resp.headers.get('content-type') || mimeType);
    console.log(`[transcribe] ${Math.round(buffer.byteLength / 1024)}KB as ${format} via ${TRANSCRIBE_MODEL}`);

    // SDK types restrict input_audio.format to wav/mp3; OpenRouter accepts more, so cast.
    const content: unknown[] = [
      { type: 'text', text: 'Transcribe this voice memo verbatim. Output only the transcription text, nothing else.' },
      { type: 'input_audio', input_audio: { data: buffer.toString('base64'), format } },
    ];

    const completion = await client.chat.completions.create({
      model: TRANSCRIBE_MODEL,
      messages: [{ role: 'user', content: content as OpenAI.Chat.Completions.ChatCompletionContentPart[] }],
      max_tokens: 1024,
    });

    const text = completion.choices[0]?.message?.content?.trim();
    if (text) console.log(`[transcribe] "${text.substring(0, 50)}..."`);
    return text || null;
  } catch (err) {
    console.error('[transcribe] error:', err);
    return null;
  }
}
