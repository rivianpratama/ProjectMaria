// Client history & relationship context (inventory bucket 8). Pulls from Gmail.
//
// Beyond prior deals + last contact, this now covers the rest of the bucket:
// preference signals (what the client said they wanted), offer activity (offers,
// counters, outcomes), response tracking (last INBOUND from them vs last OUTBOUND
// to them), and a chronological thread timeline for "brief me on everything".
// All of it is raw signal — the Ops model reads the snippets and reasons; nothing
// here tries to be smart about meaning.
import { findDealEmails, lastContactDate, type DealEmail } from './gmail.js';
import { findDealsByAgent } from '../db/repositories/deals.js';
import type { Deal } from '../db/types.js';

interface ThreadRef { date: string; subject: string; snippet: string }

export interface ClientHistoryResult {
  status: 'ok' | 'none';
  lastContact: ThreadRef | null;
  priorDeals: Array<{ address: string; status: string; closingDate: string | null }>;
  recentThreads: ThreadRef[];
  /** Emails where the client states needs/wants/budget — read these for preference recall. */
  preferenceSignals: ThreadRef[];
  /** Offer/counter/outcome traffic — read these to reconstruct their offer history. */
  offerActivity: ThreadRef[];
  /** Last email FROM the client vs last one TO them — "have they responded?" */
  lastInbound: ThreadRef | null;
  lastOutbound: ThreadRef | null;
  /** Distinct threads oldest-first, for a chronological recap. */
  timeline: Array<{ date: string; subject: string }>;
}

const PREFERENCE_QUERY = '("looking for" OR "must have" OR budget OR "pre-approved" OR preapproved OR bedrooms OR "school district" OR "price range" OR wants OR needs)';
const OFFER_QUERY = '(offer OR counter OR counteroffer OR "highest and best" OR accepted OR rejected OR outbid)';

function toRef(e: DealEmail): ThreadRef {
  return { date: e.date, subject: e.subject, snippet: e.snippet };
}

/** Does this email look like it came FROM the client (vs from the user/agent side)? */
function isFromClient(e: DealEmail, client: string): boolean {
  const from = e.from.toLowerCase();
  const c = client.toLowerCase();
  if (c.includes('@')) return from.includes(c);
  // Name match: every word of the name appears in the From header.
  const words = c.split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every(w => from.includes(w));
}

export async function clientHistory(handle: string, client: string): Promise<ClientHistoryResult> {
  const anchor = client.includes('@') ? `(from:${client} OR to:${client})` : `"${client}"`;

  const [emails, prefEmails, offerEmails, last, deals] = await Promise.all([
    findDealEmails(handle, { query: anchor, newerThanDays: 730, maxResults: 25 }),
    findDealEmails(handle, { query: `${anchor} ${PREFERENCE_QUERY}`, newerThanDays: 730, maxResults: 8 }),
    findDealEmails(handle, { query: `${anchor} ${OFFER_QUERY}`, newerThanDays: 730, maxResults: 10 }),
    lastContactDate(handle, client),
    findDealsByAgent(handle),
  ]);

  const clientLower = client.toLowerCase();
  const priorDeals = deals
    .filter((d: Deal) => `${d.addressLine1} ${d.nickname ?? ''} ${d.notes ?? ''}`.toLowerCase().includes(clientLower))
    .map(d => ({ address: d.addressLine1, status: d.status, closingDate: d.closingDate }));

  if (!emails.length && !priorDeals.length) {
    return {
      status: 'none', lastContact: null, priorDeals: [], recentThreads: [],
      preferenceSignals: [], offerActivity: [], lastInbound: null, lastOutbound: null, timeline: [],
    };
  }

  const byNewest = [...emails].sort((a, b) => Date.parse(b.date || '0') - Date.parse(a.date || '0'));
  const inbound = byNewest.find(e => isFromClient(e, client)) ?? null;
  const outbound = byNewest.find(e => !isFromClient(e, client)) ?? null;

  // Distinct threads, oldest first, for the chronological recap.
  const seenThreads = new Set<string>();
  const timeline = [...emails]
    .sort((a, b) => Date.parse(a.date || '0') - Date.parse(b.date || '0'))
    .filter(e => {
      const key = e.threadId || e.subject;
      if (seenThreads.has(key)) return false;
      seenThreads.add(key);
      return true;
    })
    .slice(0, 12)
    .map(e => ({ date: e.date, subject: e.subject }));

  return {
    status: 'ok',
    lastContact: last ? toRef(last) : null,
    priorDeals,
    recentThreads: byNewest.slice(0, 8).map(toRef),
    preferenceSignals: prefEmails.slice(0, 6).map(toRef),
    offerActivity: offerEmails.slice(0, 8).map(toRef),
    lastInbound: inbound ? toRef(inbound) : null,
    lastOutbound: outbound ? toRef(outbound) : null,
    timeline,
  };
}
