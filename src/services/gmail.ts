// Gmail read layer (inventory buckets 1, 6, 8). Pure data — no LLM calls.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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
  labelIds: string[]; // Gmail labels (e.g. UNREAD) — used to skip already-read mail before judging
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
      if (f.data?.id) results.push(messageToDealEmail(f.data, 20000));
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
): Promise<FetchByIdsResult> {
  const gmail = await getGmailClientForHandle(handle);
  // is:unread — the Judge should only spend a Sonnet call on mail the agent hasn't seen yet, so we
  // never even fetch read mail on this fallback/backstop path (the pipeline applies the same gate
  // per-email for the push/history path, which has no query to filter on).
  const q = ['in:inbox', 'category:primary', 'is:unread', opts.newerThanDays ? `newer_than:${opts.newerThanDays}d` : '']
    .filter(Boolean).join(' ');

  const list = await gmail.users.messages.list({ userId: 'me', q, maxResults: opts.maxResults ?? 25 });
  const ids = (list.data.messages ?? []).map(m => m.id!).filter(Boolean);

  const results: DealEmail[] = [];
  let hadFetchGap = false;
  for (let i = 0; i < ids.length; i += 5) {
    const batch = ids.slice(i, i + 5);
    // Per-message resilience mirrors fetchMessagesByIds: one flaky get() must NOT abort the whole
    // fallback scan (that would strand the entire backlog). 404/410 = gone; any other failure is a
    // transient gap the caller must not advance its watermark past.
    const fetched = await Promise.all(batch.map(async id => {
      try {
        return await gmail.users.messages.get({ userId: 'me', id, format: 'full' });
      } catch (err) {
        const status = (err as { code?: number; status?: number })?.code ?? (err as { status?: number })?.status;
        if (status !== 404 && status !== 410) {
          console.warn(`[gmail] transient fetch failure for message ${id} (status ${status ?? '?'})`);
          hadFetchGap = true;
        }
        return null;
      }
    }));
    for (const f of fetched) {
      const msg = f?.data;
      if (!msg) continue;
      const internalDate = Number(msg.internalDate ?? 0);
      if (opts.afterEpochMs && internalDate <= opts.afterEpochMs) continue;
      if (msg.id) results.push(messageToDealEmail(msg, 8000));
    }
  }
  return { emails: results, hadFetchGap };
}

/**
 * Fetch the inbox for one-time INDEXING (not triage): unlike fetchInbox this does NOT filter to
 * is:unread (the seeded/existing inbox has been read), keeps primary-category mail, follows
 * pageToken up to `maxResults`, and hydrates larger bodies. Read-only; never advances any watermark.
 */
export async function fetchInboxForBackfill(
  handle: string,
  opts: { newerThanDays?: number; maxResults?: number } = {},
): Promise<DealEmail[]> {
  const gmail = await getGmailClientForHandle(handle);
  const cap = opts.maxResults ?? 400;
  const q = ['in:inbox', 'category:primary', opts.newerThanDays ? `newer_than:${opts.newerThanDays}d` : '']
    .filter(Boolean).join(' ');

  const ids: string[] = [];
  let pageToken: string | undefined;
  do {
    const list = await gmail.users.messages.list({ userId: 'me', q, maxResults: Math.min(100, cap - ids.length), pageToken });
    for (const m of list.data.messages ?? []) if (m.id) ids.push(m.id);
    pageToken = list.data.nextPageToken ?? undefined;
  } while (pageToken && ids.length < cap);

  const results: DealEmail[] = [];
  for (let i = 0; i < ids.length; i += 5) {
    const batch = ids.slice(i, i + 5);
    const fetched = await Promise.all(batch.map(id =>
      gmail.users.messages.get({ userId: 'me', id, format: 'full' }).catch(() => null)));
    for (const f of fetched) if (f?.data?.id) results.push(messageToDealEmail(f.data, 20000));
  }
  return results;
}

/** Hydrate a raw Gmail message into a DealEmail. Shared by the push/history path. */
function messageToDealEmail(msg: gmail_v1.Schema$Message, bodyLimit = 8000): DealEmail {
  const payload = msg.payload;
  const attachments: AttachmentRef[] = [];
  collectAttachments(msg.id!, payload, attachments);
  return {
    id: msg.id!,
    threadId: msg.threadId ?? '',
    from: header(payload, 'From'),
    to: header(payload, 'To').split(',').map(s => s.trim()).filter(Boolean),
    date: header(payload, 'Date'),
    internalDate: Number(msg.internalDate ?? 0),
    subject: header(payload, 'Subject'),
    snippet: msg.snippet ?? '',
    bodyText: decodeBody(payload).slice(0, bodyLimit),
    attachments,
    labelIds: msg.labelIds ?? [],
  };
}

export interface WatchResult {
  emailAddress: string | null;
  historyId: string | null;
  expiration: string | null; // epoch ms as string (Gmail's format)
}

/**
 * Subscribe the agent's INBOX to Gmail push notifications via Cloud Pub/Sub. Returns the
 * authorized email address (for push -> handle mapping) and the current historyId/expiration
 * so the caller can persist them. users.watch needs only the gmail.readonly scope we already
 * hold. The watch lapses in <=7 days, so a renewal cron must re-call this.
 */
export async function watchMailbox(handle: string, topicName: string): Promise<WatchResult> {
  const gmail = await getGmailClientForHandle(handle);
  const profile = await gmail.users.getProfile({ userId: 'me' });
  const watch = await gmail.users.watch({
    userId: 'me',
    requestBody: { topicName, labelIds: ['INBOX'], labelFilterBehavior: 'include' },
  });
  return {
    emailAddress: profile.data.emailAddress ?? null,
    historyId: watch.data.historyId ? String(watch.data.historyId) : (profile.data.historyId ? String(profile.data.historyId) : null),
    expiration: watch.data.expiration ? String(watch.data.expiration) : null,
  };
}

/** Stop push notifications for a handle (best-effort; used on disconnect/revoke). */
export async function stopWatch(handle: string): Promise<void> {
  const gmail = await getGmailClientForHandle(handle);
  await gmail.users.stop({ userId: 'me' });
}

export interface HistoryResult {
  messageIds: string[];   // INBOX messages added since startHistoryId, de-duplicated
  newHistoryId: string | null;
}

/**
 * List INBOX messages added since `startHistoryId` (the incremental push sync). Throws if the
 * history id is too old (Gmail 404s) so the caller can fall back to a watermark sync.
 */
export async function listNewMessageIds(handle: string, startHistoryId: string): Promise<HistoryResult> {
  const gmail = await getGmailClientForHandle(handle);
  const ids = new Set<string>();
  let pageToken: string | undefined;
  let newHistoryId: string | null = null;

  do {
    const res = await gmail.users.history.list({
      userId: 'me',
      startHistoryId,
      historyTypes: ['messageAdded'],
      labelId: 'INBOX',
      pageToken,
      maxResults: 100,
    });
    if (res.data.historyId) newHistoryId = String(res.data.historyId);
    for (const h of res.data.history ?? []) {
      for (const added of h.messagesAdded ?? []) {
        const m = added.message;
        const labels = m?.labelIds ?? [];
        // Match the watermark-scan path's `category:primary`: only genuinely-new PRIMARY inbox
        // mail. Skip drafts/sent/trash/spam and Gmail's Promotions/Social/Forums tabs, so the
        // push path and the fallback judge the same set (and we don't burn the Judge on promos).
        const excluded = ['DRAFT', 'SENT', 'TRASH', 'SPAM', 'CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_FORUMS'];
        if (m?.id && labels.includes('INBOX') && !excluded.some(l => labels.includes(l))) {
          ids.add(m.id);
        }
      }
    }
    pageToken = res.data.nextPageToken ?? undefined;
  } while (pageToken);

  return { messageIds: [...ids], newHistoryId };
}

/** Fetch one message by id with the full body (the read-email path for the Ops agent). */
export async function fetchMessageById(handle: string, messageId: string): Promise<DealEmail | null> {
  const gmail = await getGmailClientForHandle(handle);
  const res = await gmail.users.messages.get({ userId: 'me', id: messageId, format: 'full' }).catch(() => null);
  if (!res?.data?.id) return null;
  return messageToDealEmail(res.data, 20000);
}

/** Fetch a whole thread in order (every message, full-ish bodies) for timeline/response questions. */
export async function fetchThread(handle: string, threadId: string): Promise<DealEmail[]> {
  const gmail = await getGmailClientForHandle(handle);
  const res = await gmail.users.threads.get({ userId: 'me', id: threadId, format: 'full' });
  const messages = (res.data.messages ?? [])
    .filter((m): m is gmail_v1.Schema$Message => !!m?.id)
    .map(m => messageToDealEmail(m, 4000));
  return messages.sort((a, b) => a.internalDate - b.internalDate);
}

export interface FetchByIdsResult {
  emails: DealEmail[];
  // True when at least one id failed to hydrate for a TRANSIENT reason. The caller must not
  // advance its history cursor past this batch, or the missed message is skipped forever.
  hadFetchGap: boolean;
}

/** Fetch full messages by id and hydrate them into DealEmails (bounded concurrency). */
export async function fetchMessagesByIds(handle: string, ids: string[]): Promise<FetchByIdsResult> {
  if (!ids.length) return { emails: [], hadFetchGap: false };
  const gmail = await getGmailClientForHandle(handle);
  const results: DealEmail[] = [];
  let hadFetchGap = false;
  for (let i = 0; i < ids.length; i += 5) {
    const batch = ids.slice(i, i + 5);
    const fetched = await Promise.all(batch.map(async id => {
      try {
        return await gmail.users.messages.get({ userId: 'me', id, format: 'full' });
      } catch (err) {
        const status = (err as { code?: number; status?: number })?.code ?? (err as { status?: number })?.status;
        // 404/410 = the message is gone (deleted between history.list and now) — safe to skip
        // for good. Anything else is transient; flag it so the cursor holds and a retry re-lists it.
        if (status !== 404 && status !== 410) {
          console.warn(`[gmail] transient fetch failure for message ${id} (status ${status ?? '?'})`);
          hadFetchGap = true;
        }
        return null;
      }
    }));
    for (const f of fetched) {
      if (f?.data?.id) results.push(messageToDealEmail(f.data));
    }
  }
  return { emails: results, hadFetchGap };
}

export async function getAttachment(handle: string, messageId: string, attachmentId: string): Promise<Buffer> {
  const gmail = await getGmailClientForHandle(handle);
  const res = await gmail.users.messages.attachments.get({ userId: 'me', messageId, id: attachmentId });
  return Buffer.from(res.data.data ?? '', 'base64url');
}

// --- bundled research reference (read by the Ops agent before searching) ------
// Same pattern as getDealMachineDocs: a .txt shipped by the build's src/**/*.txt copy
// step, sliceable by `## / ### <section>` heading so the model pulls only what it needs.
let gmailDocsCache: string | null = null;

/** Return the bundled Gmail research reference, or a single `## / ### <section>` slice. */
export function getGmailDocs(section?: string): string {
  if (gmailDocsCache === null) {
    const path = process.env.GMAIL_DOCS_PATH || join(__dirname, 'gmail.llms-full.txt');
    try {
      gmailDocsCache = readFileSync(path, 'utf8').trim();
      if (!gmailDocsCache) throw new Error('empty');
    } catch {
      throw new Error(`[gmail] Missing research reference at ${path}. Did the build copy step run (npm run build copies src/**/*.txt into dist)?`);
    }
  }
  if (!section) return gmailDocsCache;

  const lines = gmailDocsCache.split('\n');
  const wanted = section.trim().toLowerCase();
  let start = -1;
  let startLevel = 2;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^(#{2,3})\s+(.*)$/);
    if (m && m[2].trim().toLowerCase() === wanted) { start = i; startLevel = m[1].length; break; }
  }
  if (start === -1) {
    return `Section "${section}" not found. Call gmail_docs with no section for the full reference. Top-level sections include: Tools, Search Operators, Recipes, Limits.`;
  }
  const out = [lines[start]];
  for (let i = start + 1; i < lines.length; i++) {
    const h = lines[i].match(/^(#+)\s/);
    if (h && h[1].length <= startLevel) break;
    out.push(lines[i]);
  }
  return out.join('\n').trim();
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
