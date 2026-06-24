// Smoke test for the DealMachine client. Run with: npx tsx scripts/dealmachine-smoke.ts
//
// Offline guard checks (path validation, write-blocking, docs loader) always run.
// Live free-endpoint checks (usage/filters/count) run only when a real DEALMACHINE_API_KEY
// is present — they hit the network but consume NO credits.
import 'dotenv/config';

async function main() {
  const hasRealKey = !!process.env.DEALMACHINE_API_KEY;
  if (!process.env.DEALMACHINE_API_KEY) {
    process.env.DEALMACHINE_API_KEY = 'dm_sk_test_dummy_offline_only';
  }
  const writesEnabled = process.env.DEALMACHINE_ALLOW_WRITES === 'true';

  // Dynamic import AFTER env is set (the module reads env at load time).
  const { dealmachineRequest, getDealMachineDocs, summarizeRequestResult } = await import(
    '../src/services/dealmachine.js'
  );

  let failures = 0;
  const check = (name: string, cond: boolean, detail?: unknown) => {
    const tag = cond ? 'PASS' : 'FAIL';
    if (!cond) failures++;
    console.log(`[${tag}] ${name}${detail !== undefined && !cond ? ` -> ${JSON.stringify(detail)}` : ''}`);
  };

  // 1. Docs loader (proves the bundled .txt resolves under tsx / node dist).
  const docs = getDealMachineDocs();
  check('docs: full reference non-empty', docs.length > 1000);
  const enrich = getDealMachineDocs('Enrichment');
  check('docs: "Enrichment" section slices', /enrichment\/address/i.test(enrich));
  check('docs: unknown section is handled', /not found/i.test(getDealMachineDocs('Nope')));

  // 2. Path validation rejects host injection / wrong prefix / traversal (no network).
  for (const bad of ['https://evil.com/v1/x', '/v2/x', '/v1/../secret', 'v1/x', '/v1//x']) {
    const r = await dealmachineRequest({ method: 'GET', path: bad });
    check(`path rejected: ${bad}`, r.status === 'error' && r.httpStatus === null, r);
  }

  // 3. Read-only allowlist: a POST/DELETE write is blocked with no network call (unless writes enabled).
  {
    const r = await dealmachineRequest({ method: 'POST', path: '/v1/lists', body: { name: 'x' } });
    check('write blocked: POST /v1/lists', writesEnabled ? r.status !== 'blocked' : r.status === 'blocked', r);
  }
  {
    const r = await dealmachineRequest({ method: 'DELETE', path: '/v1/lists/123' });
    check('write blocked: DELETE /v1/lists/123', writesEnabled ? r.status !== 'blocked' : r.status === 'blocked', r);
  }

  // 4. summarizeRequestResult truncates a large array to whole records.
  {
    const big = { status: 'ok' as const, httpStatus: 200, json: Array.from({ length: 50 }, (_, i) => ({ i })) };
    const s = summarizeRequestResult(big);
    check('summarize: array truncated to 5 items', s.includes('"_truncated":true') && s.includes('"_total":50'), s.slice(0, 120));
  }

  // 5. Live, FREE endpoints (real key only — no credits consumed).
  if (hasRealKey) {
    for (const path of ['/v1/usage', '/v1/filters']) {
      const r = await dealmachineRequest({ method: 'GET', path });
      check(`live GET ${path} -> ok`, r.status === 'ok', { status: r.status, httpStatus: r.httpStatus, error: r.error });
    }
    const count = await dealmachineRequest({ method: 'POST', path: '/v1/properties/search/count', body: { locations: [{ type: 'state', code: 'TX' }] } });
    check('live POST /v1/properties/search/count -> ok (free)', count.status === 'ok', {
      status: count.status, httpStatus: count.httpStatus, error: count.error,
    });
    console.log('  (live count result)', summarizeRequestResult(count).slice(0, 300));
  } else {
    console.log('[SKIP] live endpoint checks — set DEALMACHINE_API_KEY to run them (free, no credits).');
  }

  console.log(`\n${failures === 0 ? '✅ all offline checks passed' : `❌ ${failures} check(s) failed`}`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((err) => { console.error(err); process.exit(1); });
