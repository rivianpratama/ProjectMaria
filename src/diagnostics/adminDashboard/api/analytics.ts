import { Router, Request, Response } from 'express';
import { getLlmRoleStats, getLlmHourly, listSlowestCalls } from '../../../db/repositories/tokenUsage.js';
import { driver } from '../../../db/client.js';
import { authed } from '../auth.js';
import { cached } from '../cache.js';

// LLM call analytics over the durable token_usage ledger.

const WINDOWS: Record<string, number> = {
  '1h': 3600_000,
  '24h': 24 * 3600_000,
  '7d': 7 * 86400_000,
  '30d': 30 * 86400_000,
};

export function registerAnalyticsRoutes(router: Router): void {
  router.get('/dashboard/api/analytics', async (req: Request, res: Response) => {
    if (!authed(req)) { res.status(401).json({ error: 'unauthorized' }); return; }
    try {
      const windowKey = WINDOWS[String(req.query.since ?? '')] ? String(req.query.since) : '24h';
      const handle = req.query.handle ? String(req.query.handle) : undefined;
      const since = Date.now() - WINDOWS[windowKey];
      const payload = await cached(`analytics:${windowKey}:${handle ?? ''}`, 15_000, async () => {
        const [roleStats, hourly, slowest] = await Promise.all([
          getLlmRoleStats(since, handle),
          getLlmHourly(since),
          listSlowestCalls(since, 20),
        ]);
        const totals = roleStats.reduce((acc, s) => ({
          calls: acc.calls + s.calls,
          errors: acc.errors + s.errors,
          fallbacks: acc.fallbacks + s.fallbacks,
          totalTokens: acc.totalTokens + s.totalTokens,
          inputTokens: acc.inputTokens + s.inputTokens,
          outputTokens: acc.outputTokens + s.outputTokens,
        }), { calls: 0, errors: 0, fallbacks: 0, totalTokens: 0, inputTokens: 0, outputTokens: 0 });
        const denom = totals.calls + totals.errors;
        return {
          since: windowKey,
          driver,
          roleStats,
          hourly,
          slowest,
          totals,
          fallbackRate: { calls: denom, fallbacks: totals.fallbacks, rate: denom ? totals.fallbacks / denom : 0 },
          errorRate: { calls: denom, errors: totals.errors, rate: denom ? totals.errors / denom : 0 },
        };
      });
      res.json(payload);
    } catch (err) {
      console.error('[dashboard] /api/analytics failed', err);
      res.status(500).json({ error: 'internal' });
    }
  });
}
