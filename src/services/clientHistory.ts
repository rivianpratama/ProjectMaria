// Client history & relationship context (inventory bucket 8). Pulls from Gmail.
import { findDealEmails, lastContactDate } from './gmail.js';
import { findDealsByAgent } from '../db/repositories/deals.js';
import type { Deal } from '../db/types.js';

export interface ClientHistoryResult {
  status: 'ok' | 'none';
  lastContact: { date: string; subject: string; snippet: string } | null;
  priorDeals: Array<{ address: string; status: string; closingDate: string | null }>;
  recentThreads: Array<{ date: string; subject: string; snippet: string }>;
}

export async function clientHistory(handle: string, client: string): Promise<ClientHistoryResult> {
  const [emails, last, deals] = await Promise.all([
    findDealEmails(handle, {
      query: client.includes('@') ? `(from:${client} OR to:${client})` : `"${client}"`,
      newerThanDays: 730,
      maxResults: 25,
    }),
    lastContactDate(handle, client),
    findDealsByAgent(handle),
  ]);

  const clientLower = client.toLowerCase();
  const priorDeals = deals
    .filter((d: Deal) => `${d.addressLine1} ${d.nickname ?? ''} ${d.notes ?? ''}`.toLowerCase().includes(clientLower))
    .map(d => ({ address: d.addressLine1, status: d.status, closingDate: d.closingDate }));

  if (!emails.length && !priorDeals.length) {
    return { status: 'none', lastContact: null, priorDeals: [], recentThreads: [] };
  }

  return {
    status: 'ok',
    lastContact: last ? { date: last.date, subject: last.subject, snippet: last.snippet } : null,
    priorDeals,
    recentThreads: emails
      .sort((a, b) => Date.parse(b.date || '0') - Date.parse(a.date || '0'))
      .slice(0, 8)
      .map(e => ({ date: e.date, subject: e.subject, snippet: e.snippet })),
  };
}
