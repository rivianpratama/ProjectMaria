// Gmail read layer (inventory buckets 1, 6, 8). Pure data — no LLM calls.
import type { gmail_v1 } from 'googleapis';
import { getGmailClientForHandle } from '../oauth/google.js';

export interface AttachmentRef {
  attachmentId: string;
  messageId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
}

export interface DealEmail {
  id: string;
  threadId: string;
  from: string;
  to: string[];
  date: string; // ISO-ish (raw header)
  internalDate: number; // epoch ms (Gmail internalDate) — used for incremental ingestion
  subject: string;
  snippet: string;
  bodyText: string;
  attachments: AttachmentRef[];
}

export interface FindEmailsOptions {
  query?: string;
  address?: string;
  clientName?: string;
  clientEmail?: string;
  maxResults?: number;
  newerThanDays?: number;
}

const STREET_ABBREV: Record<string, string> = {
  street: 'st', avenue: 'ave', boulevard: 'blvd', drive: 'dr', lane: 'ln',
  road: 'rd', court: 'ct', place: 'pl', terrace: 'ter', circle: 'cir',
};

/** Build an address-anchored Gmail search clause that tolerates St/Street style variance. */
export function buildAddressQuery(address: string): string {
  const m = address.trim().match(/^(\d+)\s+(.+)$/);
  if (!m) return `"${address}"`;
  const [, number, rest] = m;
  const words = rest.split(/\s+/);
  const variants = new Set<string>([`${number} ${rest}`]);
  const last = words[words.length - 1]?.toLowerCase().replace(/\./g, '');
  for (const [full, abbr] of Object.entries(STREET_ABBREV)) {
    if (last === full || last === abbr) {
      const base = words.slice(0, -1).join(' ');
      variants.add(`${number} ${base} ${full}`);
      variants.add(`${number} ${base} ${abbr}`);
    }
  }
  return '(' + [...variants].map(v => `"${v}"`).join(' OR ') + ')';
}

function header(payload: gmail_v1.Schema$MessagePart | undefined, name: string): string {
  const h = payload?.headers?.find(x => x.name?.toLowerCase() === name.toLowerCase());
  return h?.value ?? '';
}

function decodeBody(part: gmail_v1.Schema$MessagePart | undefined): string {
  if (!part) return '';
  // Prefer text/plain; recurse into multiparts.
  if (part.mimeType === 'text/plain' && part.body?.data) {
    return Buffer.from(part.body.data, 'base64url').toString('utf8');
  }
  if (part.parts) {
    const plain = part.parts.find(p => p.mimeType === 'text/plain');
    if (plain) return decodeBody(plain);
    for (const p of part.parts) {
      const got = decodeBody(p);
      if (got) return got;
    }
  }
  if (part.mimeType === 'text/html' && part.body?.data) {
    return Buffer.from(part.body.data, 'base64url').toString('utf8').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  }
  return '';
}

function collectAttachments(messageId: string, part: gmail_v1.Schema$MessagePart | undefined, out: AttachmentRef[]): void {
  if (!part) return;
  if (part.body?.attachmentId && part.filename) {
    out.push({
      attachmentId: part.body.attachmentId,
      messageId,
      filename: part.filename,
      mimeType: part.mimeType ?? 'application/octet-stream',
      sizeBytes: part.body.size ?? 0,
    });
  }
  for (const p of part.parts ?? []) collectAttachments(messageId, p, out);
}

export async function findDealEmails(handle: string, opts: FindEmailsOptions): Promise<DealEmail[]> {
  const gmail = await getGmailClientForHandle(handle);

  const clauses: string[] = [];
  if (opts.address) clauses.push(buildAddressQuery(opts.address));
  if (opts.query) clauses.push(`(${opts.query})`);
  if (opts.clientEmail) clauses.push(`(from:${opts.clientEmail} OR to:${opts.clientEmail})`);
  else if (opts.clientName) clauses.push(`"${opts.clientName}"`);
  clauses.push(`newer_than:${opts.newerThanDays ?? 180}d`);
  const q = clauses.join(' ');

  const list = await gmail.users.messages.list({ userId: 'me', q, maxResults: opts.maxResults ?? 15 });
  const ids = (list.data.messages ?? []).map(m => m.id!).filter(Boolean);

  // Bounded concurrency (~5) to respect per-user quotas.
  const results: DealEmail[] = [];
  for (let i = 0; i < ids.length; i += 5) {
    const batch = ids.slice(i, i + 5);
    const fetched = await Promise.all(batch.map(id => gmail.users.messages.get({ userId: 'me', id, format: 'full' })));
    for (const f of fetched) {
      const msg = f.data;
      const payload = msg.payload;
      const attachments: AttachmentRef[] = [];
      collectAttachments(msg.id!, payload, attachments);
      results.push({
        id: msg.id!,
        threadId: msg.threadId ?? '',
        from: header(payload, 'From'),
        to: header(payload, 'To').split(',').map(s => s.trim()).filter(Boolean),
        date: header(payload, 'Date'),
        internalDate: Number(msg.internalDate ?? 0),
        subject: header(payload, 'Subject'),
        snippet: msg.snippet ?? '',
        bodyText: decodeBody(payload).slice(0, 20000),
        attachments,
      });
    }
  }
  return results;
}

/**
 * Fetch recent primary-inbox messages for ingestion/triage. Skips Promotions/Social
 * up front (Gmail's own categorization) so triage sees mostly real mail.
 * `afterEpochMs` filters to messages newer than the last processed watermark.
 */
export async function fetchInbox(
  handle: string,
  opts: { newerThanDays?: number; afterEpochMs?: number; maxResults?: number },
): Promise<DealEmail[]> {
  const gmail = await getGmailClientForHandle(handle);
  const q = ['in:inbox', 'category:primary', opts.newerThanDays ? `newer_than:${opts.newerThanDays}d` : '']
    .filter(Boolean).join(' ');

  const list = await gmail.users.messages.list({ userId: 'me', q, maxResults: opts.maxResults ?? 25 });
  const ids = (list.data.messages ?? []).map(m => m.id!).filter(Boolean);

  const results: DealEmail[] = [];
  for (let i = 0; i < ids.length; i += 5) {
    const batch = ids.slice(i, i + 5);
    const fetched = await Promise.all(batch.map(id => gmail.users.messages.get({ userId: 'me', id, format: 'full' })));
    for (const f of fetched) {
      const msg = f.data;
      const internalDate = Number(msg.internalDate ?? 0);
      if (opts.afterEpochMs && internalDate <= opts.afterEpochMs) continue;
      const payload = msg.payload;
      const attachments: AttachmentRef[] = [];
      collectAttachments(msg.id!, payload, attachments);
      results.push({
        id: msg.id!,
        threadId: msg.threadId ?? '',
        from: header(payload, 'From'),
        to: header(payload, 'To').split(',').map(s => s.trim()).filter(Boolean),
        date: header(payload, 'Date'),
        internalDate,
        subject: header(payload, 'Subject'),
        snippet: msg.snippet ?? '',
        bodyText: decodeBody(payload).slice(0, 8000),
        attachments,
      });
    }
  }
  return results;
}

export async function getAttachment(handle: string, messageId: string, attachmentId: string): Promise<Buffer> {
  const gmail = await getGmailClientForHandle(handle);
  const res = await gmail.users.messages.attachments.get({ userId: 'me', messageId, id: attachmentId });
  return Buffer.from(res.data.data ?? '', 'base64url');
}

/** Most-recent message date for a client (for "when did I last email X"). */
export async function lastContactDate(handle: string, clientNameOrEmail: string): Promise<DealEmail | null> {
  const emails = await findDealEmails(handle, {
    query: clientNameOrEmail.includes('@')
      ? `(from:${clientNameOrEmail} OR to:${clientNameOrEmail})`
      : `"${clientNameOrEmail}"`,
    newerThanDays: 730,
    maxResults: 10,
  });
  if (!emails.length) return null;
  return emails.sort((a, b) => Date.parse(b.date || '0') - Date.parse(a.date || '0'))[0];
}
