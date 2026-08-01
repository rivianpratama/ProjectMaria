import { Router, Request, Response } from 'express';
import { listDealsAllHandles } from '../../../db/repositories/deals.js';
import { financialSummary } from '../../../pipeline/queries.js';
import { describeDateVsToday, describeAgeDays, daysBetween } from '../../../pipeline/dateAge.js';
import { authed } from '../auth.js';
import { cached } from '../cache.js';

// Pipeline: every deal across every handle with its status, closing date vs today, activity
// staleness, and earnest/price on file — the read-only view that surfaces obsolete-looking rows
// (an ACTIVE deal whose closing date is well past, or that's gone quiet for weeks) at a glance.

const ACTIVE = new Set(['active', 'under_contract', 'pending']);
const STALE_ACTIVITY_DAYS = 14;

interface DealRow {
  handle: string;
  id: string;
  address: string;
  status: string;
  closingDate: string | null;
  closingDelta: string | null;   // "25d past" / "in 7d"
  lastActivity: string | null;   // ISO
  activityAge: string | null;    // "31d ago"
  earnest: number | null;
  price: number | null;
  hasFacts: boolean;
  looksStale: boolean;           // active-set AND (closing past OR long-idle) → highlight
}

export function registerDealRoutes(router: Router): void {
  router.get('/dashboard/api/deals', async (req: Request, res: Response) => {
    if (!authed(req)) { res.status(401).json({ error: 'unauthorized' }); return; }
    try {
      const now = Date.now();
      const rows = await cached('deals:rows', 15_000, async () => {
        const deals = await listDealsAllHandles();
        const byHandle = new Map<string, typeof deals>();
        for (const d of deals) (byHandle.get(d.agentHandle) ?? byHandle.set(d.agentHandle, []).get(d.agentHandle)!).push(d);

        const out: DealRow[] = [];
        for (const [handle, hdeals] of byHandle) {
          // financialSummary already computes operative earnest/price per deal (bulk facts read).
          const fin = await financialSummary(handle, { activeOnly: false });
          const byAddr = new Map(fin.lines.map(l => [l.address, l]));
          for (const d of hdeals) {
            const f = byAddr.get(d.addressLine1);
            const closingDelta = daysBetween(d.closingDate, now);
            const activityDelta = daysBetween(d.lastGmailActivityAt, now);
            const looksStale = ACTIVE.has(d.status) && (
              (closingDelta != null && closingDelta > 0) ||
              activityDelta == null || activityDelta > STALE_ACTIVITY_DAYS
            );
            out.push({
              handle,
              id: d.id,
              address: d.addressLine1,
              status: d.status,
              closingDate: d.closingDate,
              closingDelta: describeDateVsToday(d.closingDate, now),
              lastActivity: d.lastGmailActivityAt,
              activityAge: describeAgeDays(d.lastGmailActivityAt, now),
              earnest: f?.earnest ?? null,
              price: f?.price ?? null,
              hasFacts: f?.hasFacts ?? false,
              looksStale,
            });
          }
        }
        // Stale first, then soonest/most-overdue closing, then by address.
        out.sort((a, b) =>
          (Number(b.looksStale) - Number(a.looksStale))
          || ((daysBetween(b.closingDate, now) ?? -1e9) - (daysBetween(a.closingDate, now) ?? -1e9))
          || a.address.localeCompare(b.address));
        return out;
      });
      res.json({ now, deals: rows });
    } catch (err) {
      console.error('[dashboard] /api/deals failed', err);
      res.status(500).json({ error: 'internal' });
    }
  });
}
