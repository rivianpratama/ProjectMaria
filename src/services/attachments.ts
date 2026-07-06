// General attachment intelligence: open ANY Gmail attachment a model lane can ingest and answer
// a question about it. PDFs, images, and text-based files run on the Ops lane (native document /
// image input + inlined text). Audio/video can't enter the Ops models, so they route to the
// native-media lane (the convo_mm model on OpenRouter, same lane the multimodal chat route uses).
// Formats no lane can open (office docs, archives, executables) fail honestly with a reason the
// agent can relay — never a hallucinated "read".
import { callLLM } from '../llm/callLLM.js';
import { getAttachment } from './gmail.js';
import { looksLikePdf } from './contracts.js';
import { formatFromMime } from '../llm/transcribe.js';
import type { LlmContentBlock, LlmRole } from '../llm/types.js';

const MAX_DOC_BYTES = 30 * 1024 * 1024;   // PDFs: headroom under Anthropic's 32MB request cap
const MAX_MEDIA_BYTES = 20 * 1024 * 1024; // images/audio/video as base64 data URLs
const MAX_TEXT_CHARS = 120_000;           // decoded text files, truncated with a notice

export type AttachmentKind =
  | { kind: 'pdf' }
  | { kind: 'image'; mediaType: string }
  | { kind: 'audio'; mimeType: string }
  | { kind: 'video'; mimeType: string }
  | { kind: 'text' }
  | { kind: 'unsupported'; reason: string };

const TEXT_MIMES = new Set([
  'application/json', 'application/xml', 'application/csv', 'application/x-ndjson',
  'application/rtf', 'text/rtf', 'message/rfc822', 'text/calendar', 'application/ics',
]);
const TEXT_EXTS = new Set([
  'txt', 'csv', 'tsv', 'json', 'xml', 'html', 'htm', 'eml', 'ics', 'md', 'log', 'rtf', 'yaml', 'yml',
]);
// Zip containers we can name precisely in the refusal (the model cannot open these raw).
const ZIP_FORMATS: Record<string, string> = {
  docx: 'a Word document (.docx)', xlsx: 'an Excel spreadsheet (.xlsx)', pptx: 'a PowerPoint deck (.pptx)',
  zip: 'a ZIP archive',
};

function ext(filename?: string): string {
  const m = /\.([A-Za-z0-9]+)$/.exec(filename ?? '');
  return (m?.[1] ?? '').toLowerCase();
}

/** ~true when the buffer decodes as readable UTF-8 (no NULs, <1% replacement chars). */
function looksLikeText(buffer: Buffer): boolean {
  if (!buffer.byteLength) return false;
  const sample = buffer.subarray(0, 4096);
  if (sample.includes(0)) return false;
  const decoded = sample.toString('utf8');
  let bad = 0;
  for (const ch of decoded) if (ch === '�') bad++;
  return bad / decoded.length < 0.01;
}

/**
 * Classify an attachment by CONTENT first (magic bytes — Gmail's reported mime routinely lies,
 * e.g. PDFs as application/octet-stream), then reported mime, then filename extension, then a
 * text heuristic. Exported for tests.
 */
export function detectAttachmentKind(buffer: Buffer, mimeType?: string, filename?: string): AttachmentKind {
  const mime = (mimeType ?? '').toLowerCase().split(';')[0].trim();
  const e = ext(filename);

  // --- content magic ---
  if (looksLikePdf(buffer)) return { kind: 'pdf' };
  const head = buffer.subarray(0, 16);
  if (head.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return { kind: 'image', mediaType: 'image/png' };
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return { kind: 'image', mediaType: 'image/jpeg' };
  if (head.subarray(0, 4).toString('latin1') === 'GIF8') return { kind: 'image', mediaType: 'image/gif' };
  const riff = head.subarray(0, 4).toString('latin1') === 'RIFF' ? head.subarray(8, 12).toString('latin1') : '';
  if (riff === 'WEBP') return { kind: 'image', mediaType: 'image/webp' };
  if (riff === 'WAVE') return { kind: 'audio', mimeType: 'audio/wav' };
  if (head.subarray(0, 3).toString('latin1') === 'ID3' || (head[0] === 0xff && (head[1] & 0xe0) === 0xe0 && mime.startsWith('audio'))) {
    return { kind: 'audio', mimeType: 'audio/mpeg' };
  }
  if (head.subarray(0, 4).toString('latin1') === 'OggS') return { kind: 'audio', mimeType: 'audio/ogg' };
  if (head.subarray(4, 8).toString('latin1') === 'ftyp') {
    // ISO base-media container: audio vs video by brand, then by reported mime; default video/mp4.
    const brand = head.subarray(8, 12).toString('latin1').trim().toLowerCase();
    if (brand === 'm4a' || mime.startsWith('audio')) return { kind: 'audio', mimeType: 'audio/mp4' };
    return { kind: 'video', mimeType: 'video/mp4' };
  }
  if (head.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return { kind: 'video', mimeType: 'video/webm' };
  if (head.subarray(0, 2).toString('latin1') === 'PK') {
    const named = ZIP_FORMATS[e];
    return { kind: 'unsupported', reason: `${named ?? 'a zip-based file'} — the model cannot open it directly; ask the sender for a PDF export` };
  }

  // --- reported mime ---
  if (mime === 'application/pdf' || mime === 'application/x-pdf') return { kind: 'pdf' }; // magic missed but declared — let the model try
  if (/^image\/(png|jpe?g|gif|webp)$/.test(mime)) return { kind: 'image', mediaType: mime === 'image/jpg' ? 'image/jpeg' : mime };
  if (mime.startsWith('audio/')) return { kind: 'audio', mimeType: mime };
  if (mime.startsWith('video/')) return { kind: 'video', mimeType: mime };
  if (mime.startsWith('text/') || TEXT_MIMES.has(mime)) return { kind: 'text' };

  // --- filename extension, then content heuristic ---
  if (TEXT_EXTS.has(e)) return { kind: 'text' };
  if (looksLikeText(buffer)) return { kind: 'text' };

  return { kind: 'unsupported', reason: `unrecognized format (${mime || 'unknown type'}${e ? `, .${e}` : ''}) — not a document/image/text/audio/video the model can open` };
}

export interface ReadAttachmentResult {
  status: 'ok' | 'too_large' | 'unsupported' | 'error';
  answer: string | null;
  warning?: string;
}

function buildPrompt(kindNoun: string, question: string, filename?: string): string {
  return [
    `You are examining an emailed ${kindNoun}${filename ? ` (filename "${filename}")` : ''} for a licensed real-estate agent.`,
    `Task: ${question.trim() || 'Describe what this is and its key facts.'}`,
    'Start by stating what this actually is (its own title/heading/subject), then answer from what is literally in it.',
    'Quote exact dates, amounts, and names verbatim. If the requested information is not present, say so explicitly — never infer or fill gaps. This is read-only intelligence, never legal advice.',
  ].join('\n');
}

/**
 * Open a Gmail attachment of ANY supported kind and answer a question about it (the Ops
 * `read_attachment` tool). Read-only — nothing is persisted (contract persistence stays with
 * extractContractFacts).
 */
export async function readEmailAttachment(args: {
  handle: string;
  messageId: string;
  attachmentId: string;
  question: string;
  filename?: string;
  mimeType?: string;
  sizeBytes?: number;
  chatId?: string;
  taskId?: string;
}): Promise<ReadAttachmentResult> {
  if (args.sizeBytes && args.sizeBytes > MAX_DOC_BYTES) {
    return { status: 'too_large', answer: null, warning: 'attachment exceeds the size limit for inline reading' };
  }
  let buffer: Buffer;
  try {
    buffer = await getAttachment(args.handle, args.messageId, args.attachmentId);
  } catch (err) {
    console.error('[attachments] fetch failed', err);
    return { status: 'error', answer: null, warning: 'could not fetch attachment (the attachment id may be stale — re-run the email search and use the fresh id)' };
  }

  const detected = detectAttachmentKind(buffer, args.mimeType, args.filename);
  if (detected.kind === 'unsupported') {
    return { status: 'unsupported', answer: null, warning: detected.reason };
  }

  const cap = detected.kind === 'pdf' ? MAX_DOC_BYTES : MAX_MEDIA_BYTES;
  if (detected.kind !== 'text' && buffer.byteLength > cap) {
    return { status: 'too_large', answer: null, warning: 'attachment exceeds the size limit for inline reading' };
  }

  // Ops lane for anything its models ingest natively; the native-media lane (convo_mm model,
  // OpenRouter-only) for audio/video, which no Ops model accepts.
  let role: LlmRole = 'ops';
  const content: LlmContentBlock[] = [];
  let kindNoun = 'document';
  switch (detected.kind) {
    case 'pdf':
      kindNoun = 'PDF document';
      content.push({ type: 'document', mediaType: 'application/pdf', data: buffer.toString('base64') });
      break;
    case 'image':
      kindNoun = 'image';
      content.push({ type: 'image', url: `data:${detected.mediaType};base64,${buffer.toString('base64')}`, mimeType: detected.mediaType });
      break;
    case 'audio':
      kindNoun = 'audio recording';
      role = 'convo_mm';
      content.push({ type: 'audio', mimeType: detected.mimeType, data: buffer.toString('base64'), format: formatFromMime(detected.mimeType) });
      break;
    case 'video':
      kindNoun = 'video';
      role = 'convo_mm';
      content.push({ type: 'video', mimeType: detected.mimeType, data: buffer.toString('base64') });
      break;
    case 'text': {
      kindNoun = 'text file';
      const decoded = buffer.toString('utf8');
      const truncated = decoded.length > MAX_TEXT_CHARS;
      content.push({
        type: 'text',
        text: `Attachment content${truncated ? ` (first ${MAX_TEXT_CHARS} characters — file is longer)` : ''}:\n---\n${decoded.slice(0, MAX_TEXT_CHARS)}\n---`,
      });
      break;
    }
  }
  content.push({ type: 'text', text: buildPrompt(kindNoun, args.question, args.filename) });

  try {
    const res = await callLLM({
      role,
      messages: [{ role: 'user', content }],
      trace: { handle: args.handle, chatId: args.chatId, taskId: args.taskId, label: 'ops:read_attachment' },
    });
    if (!res.text?.trim()) return { status: 'error', answer: null, warning: 'model returned no text' };
    return { status: 'ok', answer: res.text.trim() };
  } catch (err) {
    console.error('[attachments] read failed', err);
    return { status: 'error', answer: null, warning: 'could not read the attachment' };
  }
}
