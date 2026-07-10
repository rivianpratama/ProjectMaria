// Standalone one-time deal-index backfill. Indexes an already-received inbox (which the connect
// watermark skipped) into the deals / contract_facts / deadlines store the pipeline_* tools read.
//
//   npx tsx scripts/backfill-index.ts --handle <phone> [--dry-run] [--max-extractions 60] [--days 365]
//
// IMPORTANT: with DATA_BACKEND=memory this writes to THIS process's memory and exits — useless for a
// separately-running server. Use it with Supabase (shared store), or, for the memory backend, set
// EMAIL_BACKFILL_ON_BOOT=true and (re)start the server so the backfill runs in the server process.
import 'dotenv/config';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const has = (name: string) => process.argv.includes(`--${name}`);

async function main() {
  const handle = arg('handle') || process.env.MOCK_AGENT_HANDLE;
  if (!handle) {
    console.error('Usage: npx tsx scripts/backfill-index.ts --handle <phone> [--dry-run] [--max-extractions N] [--days N]');
    process.exit(1);
  }
  if ((process.env.DATA_BACKEND || '').toLowerCase() === 'memory') {
    console.warn('⚠ DATA_BACKEND=memory: this standalone run writes to its OWN memory and exits — a separate server won\'t see it.');
    console.warn('  Use Supabase, or set EMAIL_BACKFILL_ON_BOOT=true and restart the server to index in-process.\n');
  }

  const { backfillIndexForHandle } = await import('../src/pipeline/indexEmail.js');
  const { getMemory } = await import('../src/db/repositories/memory.js');

  const mem = await getMemory(handle);
  const chatId = (mem?.prefs?.chat_id as string | undefined) || handle;

  const dryRun = has('dry-run');
  const maxExtractions = arg('max-extractions') ? Number(arg('max-extractions')) : 60;
  const newerThanDays = arg('days') ? Number(arg('days')) : 365;

  console.log(`Backfilling deal index for ${handle} (chat ${chatId})${dryRun ? ' — DRY RUN' : ''}…`);
  const r = await backfillIndexForHandle(handle, chatId, { dryRun, maxExtractions, newerThanDays, useCache: true });
  console.log(`\nScanned ${r.scanned} emails · ${r.dealsTouched} deals touched · ${r.extracted} PDFs extracted`);
  if (Object.keys(r.skipped).length) console.log(`Skipped: ${JSON.stringify(r.skipped)}`);
  if (dryRun) { console.log('(dry run — nothing was written)'); return; }

  // Also (re)fill the mail SEARCH index (the emails table search_inbox_local reads) — broad
  // fetch covering inbox+sent+archive, no LLM cost, paced against the Gmail quota budget.
  const { backfillEmailSearchIndex } = await import('../src/pipeline/indexEmail.js');
  const s = await backfillEmailSearchIndex(handle, { newerThanDays: Math.max(newerThanDays, 730) });
  console.log(`Search index: ${s.indexed} messages indexed`);
}

main().catch(err => { console.error(err); process.exit(1); });
