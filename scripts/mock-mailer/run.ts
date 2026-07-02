// Mock-mailer CLI — populates Maria's inbox with a realistic real-estate corpus over REAL SMTP.
//
//   npx tsx scripts/mock-mailer/run.ts --list                 # show scenarios
//   npx tsx scripts/mock-mailer/run.ts --dry-run [--offline]  # compose .eml + PDFs to ./out, no send
//   npx tsx scripts/mock-mailer/run.ts --verify               # check SMTP creds for all accounts
//   npx tsx scripts/mock-mailer/run.ts --generate             # pre-write email bodies to bodies cache
//   npx tsx scripts/mock-mailer/run.ts --send [--pace fast]   # send for real
//   npx tsx scripts/mock-mailer/run.ts --send --only 45-elm   # one scenario
//   npx tsx scripts/mock-mailer/run.ts --drip elm-07          # send a single beat "just now"
//
// Flags: --anchor YYYY-MM-DD (default today) | --only slug,slug | --pace fast|slow|<ms>
//        --offline (dry-run without LLM/API) | --regenerate (ignore body cache) | --limit N
import 'dotenv/config';
import { writeFileSync, mkdirSync, existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { allScenarios, scenariosBySlug, allBeats, validateCorpus } from './scenarios/index.js';
import type { Beat, Scenario } from './scenarios/types.js';
import { persona } from './personas.js';
import { agentEmail, personaAddress, isOwnedAddress, validateAccounts, requiredAccountIds, extractBareEmail } from './config.js';
import { parseAnchor, resolveDate, rfc2822, humanDate } from './dates.js';
import { substitute, substituteFacts } from './tokens.js';
import { buildRegistry } from './threads.js';
import { renderAttachment } from './pdf/templates.js';
import { sendMessage, composeRaw, verifyAccounts, closeTransports, type OutboundMessage } from './smtp.js';
import { generateBody, type ThreadContextEntry } from './llm.js';
import { authorizeAccount, getRefreshToken } from './oauth.js';
import { loadAccounts } from './config.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const BODIES_CACHE = join(HERE, 'corpus', 'bodies.generated.json');

interface Args {
  mode: 'list' | 'dry-run' | 'verify' | 'generate' | 'send' | 'auth' | 'help';
  anchor?: string;
  only?: string[];
  drip?: string;
  pace: 'fast' | 'slow' | number;
  offline: boolean;
  regenerate: boolean;
  limit?: number;
  outdir: string;
}

function parseArgs(argv: string[]): Args {
  const a: Args = { mode: 'help', pace: 'fast', offline: false, regenerate: false, outdir: join(HERE, 'out') };
  for (let i = 0; i < argv.length; i++) {
    const v = argv[i];
    const next = () => argv[++i];
    // Note: --auth, --dry-run, --offline collide with npm's own config flags when invoked as
    // `npm run mock:mail -- <flag>` (npm swallows them). Prefer `npx tsx scripts/mock-mailer/run.ts`.
    // Aliases below (--authorize, --dryrun) survive npm if you must use the npm script.
    if (v === '--list') a.mode = 'list';
    else if (v === '--dry-run' || v === '--dryrun') a.mode = 'dry-run';
    else if (v === '--verify') a.mode = 'verify';
    else if (v === '--generate') a.mode = 'generate';
    else if (v === '--send') a.mode = 'send';
    else if (v === '--auth' || v === '--authorize' || v === '--connect') a.mode = 'auth';
    else if (v === '--help' || v === '-h') a.mode = 'help';
    else if (v === '--anchor') a.anchor = next();
    else if (v === '--only') a.only = next().split(',').map((s) => s.trim()).filter(Boolean);
    else if (v === '--drip') a.drip = next();
    else if (v === '--offline') a.offline = true;
    else if (v === '--regenerate') a.regenerate = true;
    else if (v === '--limit') a.limit = Number(next());
    else if (v === '--outdir') a.outdir = next();
    else if (v === '--pace') {
      const p = next();
      a.pace = p === 'fast' || p === 'slow' ? p : Number(p);
    }
  }
  return a;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function paceMs(pace: Args['pace']): number {
  if (typeof pace === 'number') return Number.isFinite(pace) ? pace : 0;
  if (pace === 'slow') return 20_000 + Math.floor(Math.random() * 70_000);
  return 3_000 + Math.floor(Math.random() * 7_000); // fast
}

function ensureRe(subject: string): string {
  return /^re:/i.test(subject.trim()) ? subject : `Re: ${subject}`;
}

function loadBodyCache(): Record<string, { body: string }> {
  if (!existsSync(BODIES_CACHE)) return {};
  try {
    const parsed = JSON.parse(readFileSync(BODIES_CACHE, 'utf8'));
    return parsed.bodies ?? {};
  } catch {
    return {};
  }
}

/** Deterministic offline body when no cache + no API: readable, includes the facts. */
function offlineBody(beat: Beat, resolvedIntent: string, resolvedFacts: Record<string, string | number>): string {
  const lines = [resolvedIntent];
  const factEntries = Object.entries(resolvedFacts);
  if (factEntries.length) {
    lines.push('');
    for (const [k, v] of factEntries) lines.push(`${k}: ${v}`);
  }
  return lines.join('\n');
}

interface Composed {
  beat: Beat;
  scenario: Scenario;
  msg: OutboundMessage;
}

async function compose(
  beat: Beat,
  scenario: Scenario,
  anchor: Date,
  registry: ReturnType<typeof buildRegistry>,
  bodyCache: Record<string, { body: string }>,
  args: Args,
  threadCtx: Map<string, ThreadContextEntry[]>,
): Promise<Composed> {
  const p = persona(beat.fromPersona);
  const from = personaAddress(p);
  const to = beat.toPersonas.map((id) => personaAddress(persona(id)));
  const cc = (beat.ccPersonas ?? []).map((id) => personaAddress(persona(id)));

  const resolvedIntent = substitute(beat.intent, anchor);
  const resolvedFacts = substituteFacts(beat.facts, anchor);

  // Body: override > cache > (offline synth | LLM)
  let bodyText: string;
  if (beat.bodyOverride) {
    bodyText = substitute(beat.bodyOverride, anchor);
  } else if (!args.regenerate && bodyCache[beat.id]?.body) {
    bodyText = substitute(bodyCache[beat.id].body, anchor);
  } else if (args.offline || !process.env.ANTHROPIC_API_KEY) {
    bodyText = offlineBody(beat, resolvedIntent, resolvedFacts);
  } else {
    const ctx = beat.replyTo ? threadCtx.get(beat.replyTo) ?? [] : [];
    bodyText = await generateBody(beat, resolvedIntent, resolvedFacts, ctx);
  }

  const signed = `${bodyText}\n\n--\n${p.signature}`;

  // Record for downstream thread context (so replies can reference prior text if generating live).
  const rootKey = beat.replyTo ?? beat.id;
  const ctxList = threadCtx.get(rootKey) ?? [];
  ctxList.push({ fromName: p.name, subject: beat.subject, body: bodyText });
  threadCtx.set(rootKey, ctxList);
  threadCtx.set(beat.id, ctxList); // allow replies pointing at this beat to see the chain

  const attachments = beat.attachments
    ? await Promise.all(
        beat.attachments.map((spec) =>
          renderAttachment({ ...spec, data: substituteFacts(spec.data, anchor) as Record<string, string | number> }),
        ),
      )
    : undefined;

  const date = args.drip === beat.id ? new Date() : resolveDate(anchor, beat.dayOffset, beat.time);
  const messageId = registry.messageIdOf(beat.id);
  const threadHeaders = beat.replyTo ? registry.replyHeaders(beat.replyTo) : undefined;

  const isHtml = beat.format === 'html';
  const htmlBody = isHtml
    ? `<html><body>${signed.split('\n').map((l) => `<p>${l || '&nbsp;'}</p>`).join('')}</body></html>`
    : undefined;

  const msg: OutboundMessage = {
    from,
    to,
    cc: cc.length ? cc : undefined,
    subject: beat.replyTo ? ensureRe(beat.subject) : beat.subject,
    text: isHtml ? undefined : signed,
    html: htmlBody,
    date,
    messageId,
    inReplyTo: threadHeaders?.inReplyTo,
    references: threadHeaders?.references,
    attachments,
  };

  // Fact self-check (warn only): every pinned numeric/date/name fact should appear in the body.
  if (!args.offline && (beat.facts || beat.bodyOverride || bodyCache[beat.id])) {
    for (const [k, v] of Object.entries(resolvedFacts)) {
      const needle = String(v).replace(/^\$/, '');
      if (needle.length > 3 && !signed.includes(needle) && !(attachments?.some(() => false))) {
        // eslint-disable-next-line no-console
        console.warn(`  ⚠ beat ${beat.id}: fact "${k}"="${v}" not found verbatim in body (ok if it's only in an attachment).`);
      }
    }
  }
  return { beat, scenario, msg };
}

function orderedBeats(scenarios: Scenario[], anchor: Date): { beat: Beat; scenario: Scenario }[] {
  const rows: { beat: Beat; scenario: Scenario; t: number }[] = [];
  for (const s of scenarios) for (const b of s.beats) rows.push({ beat: b, scenario: s, t: resolveDate(anchor, b.dayOffset, b.time).getTime() });
  rows.sort((a, b) => a.t - b.t);
  return rows.map(({ beat, scenario }) => ({ beat, scenario }));
}

function guardRecipients(msg: OutboundMessage): void {
  for (const r of [...msg.to, ...(msg.cc ?? [])]) {
    if (!isOwnedAddress(r)) {
      throw new Error(
        `SAFETY: recipient "${r}" is not one of your configured mock accounts. Refusing to send to a real stranger. ` +
          `All personas must map to accounts you own (see config.ts).`,
      );
    }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.mode === 'help') {
    printHelp();
    return;
  }

  const anchor = parseAnchor(args.anchor);
  const scenarios = scenariosBySlug(args.only);

  // Always validate the corpus first.
  const v = validateCorpus(scenarios);
  if (v.warnings.length) v.warnings.forEach((w) => console.warn(`  ⚠ ${w}`));
  if (!v.ok) {
    console.error('Corpus validation FAILED:');
    v.errors.forEach((e) => console.error(`  ✗ ${e}`));
    process.exit(1);
  }

  if (args.mode === 'list') {
    console.log(`\nMock-mailer scenarios (anchor ${humanDate(anchor)}):\n`);
    for (const s of scenarios) {
      console.log(`  ${s.slug.padEnd(14)} ${s.beats.length} beats  — ${s.title}`);
      console.log(`  ${''.padEnd(14)} covers: ${s.covers}`);
    }
    console.log(`\n  Totals: ${v.stats.scenarios} scenarios, ${v.stats.beats} messages, ${v.stats.threads} threads, ${v.stats.withAttachments} with attachments.`);
    console.log(`\n  Required accounts: ${requiredAccountIds().join(', ')}`);
    return;
  }

  if (args.mode === 'auth') {
    const acc = validateAccounts();
    if (!acc.ok) {
      console.error('Account config problems:');
      acc.problems.forEach((p) => console.error(`  ✗ ${p}`));
      process.exit(1);
    }
    const accounts = loadAccounts();
    const oauthEmails = [...new Set(Object.values(accounts).filter((a) => a.authMode === 'oauth').map((a) => a.email))];
    if (oauthEmails.length === 0) {
      console.log('No accounts use authMode:"oauth" — nothing to authorize. (Set "authMode":"oauth" in accounts.local.json for Gmail sending.)');
      return;
    }
    for (const email of oauthEmails) {
      if (getRefreshToken(email)) {
        console.log(`  ✓ ${email} already authorized (delete its entry in oauth-tokens.local.json to redo).`);
        continue;
      }
      await authorizeAccount(email);
    }
    console.log('\nAll OAuth accounts authorized. Next: `--verify` to confirm, then `--send`.');
    return;
  }

  if (args.mode === 'verify') {
    const acc = validateAccounts();
    if (!acc.ok) {
      console.error('Account config problems:');
      acc.problems.forEach((p) => console.error(`  ✗ ${p}`));
      process.exit(1);
    }
    console.log('Verifying SMTP credentials…');
    const results = await verifyAccounts();
    for (const r of results) console.log(`  ${r.ok ? '✓' : '✗'} ${r.email}${r.error ? ` — ${r.error}` : ''}`);
    closeTransports();
    process.exit(results.every((r) => r.ok) ? 0 : 1);
  }

  // Needs account config for address resolution (dry-run included, to build real From/To headers).
  const acc = validateAccounts();
  if (!acc.ok) {
    console.error('Account config problems (needed to resolve persona → address):');
    acc.problems.forEach((p) => console.error(`  ✗ ${p}`));
    console.error('\nCreate scripts/mock-mailer/accounts.local.json — see README.');
    process.exit(1);
  }

  const beats = allBeats(scenarios);
  const runId = `${anchor.getFullYear()}${String(anchor.getMonth() + 1).padStart(2, '0')}${String(anchor.getDate()).padStart(2, '0')}-${Date.now().toString(36)}`;
  const registry = buildRegistry(beats, runId);
  const bodyCache = loadBodyCache();
  const threadCtx = new Map<string, ThreadContextEntry[]>();

  let ordered = orderedBeats(scenarios, anchor);
  if (args.drip) {
    ordered = ordered.filter(({ beat }) => beat.id === args.drip);
    if (ordered.length === 0) {
      console.error(`--drip: no beat with id "${args.drip}"`);
      process.exit(1);
    }
  }
  if (args.limit) ordered = ordered.slice(0, args.limit);

  console.log(`\nMode: ${args.mode}${args.offline ? ' (offline)' : ''} | anchor ${humanDate(anchor)} | agent inbox ${agentEmail()}`);
  console.log(`Messages to process: ${ordered.length}${args.drip ? ` (drip ${args.drip})` : ''}\n`);

  if (args.mode === 'generate') {
    if (!process.env.ANTHROPIC_API_KEY) {
      console.error('--generate needs ANTHROPIC_API_KEY (it writes natural bodies to the cache).');
      process.exit(1);
    }
    const out: Record<string, { body: string }> = { ...bodyCache };
    for (const { beat } of ordered) {
      if (beat.bodyOverride) continue;
      const resolvedIntent = substitute(beat.intent, anchor);
      const resolvedFacts = substituteFacts(beat.facts, anchor);
      const ctx = beat.replyTo ? threadCtx.get(beat.replyTo) ?? [] : [];
      const body = await generateBody(beat, resolvedIntent, resolvedFacts, ctx);
      out[beat.id] = { body };
      const p = persona(beat.fromPersona);
      const rootKey = beat.replyTo ?? beat.id;
      const list = threadCtx.get(rootKey) ?? [];
      list.push({ fromName: p.name, subject: beat.subject, body });
      threadCtx.set(rootKey, list);
      threadCtx.set(beat.id, list);
      console.log(`  ✓ ${beat.id}`);
    }
    mkdirSync(dirname(BODIES_CACHE), { recursive: true });
    writeFileSync(BODIES_CACHE, JSON.stringify({ _anchor: humanDate(anchor), _generatedAt: new Date().toISOString(), bodies: out }, null, 2));
    console.log(`\nWrote ${Object.keys(out).length} bodies to ${BODIES_CACHE}`);
    return;
  }

  if (args.mode === 'dry-run') {
    mkdirSync(args.outdir, { recursive: true });
    let n = 0;
    for (const { beat, scenario } of ordered) {
      const { msg } = await compose(beat, scenario, anchor, registry, bodyCache, args, threadCtx);
      const raw = await composeRaw(msg);
      const base = join(args.outdir, `${String(++n).padStart(3, '0')}_${beat.id}`);
      writeFileSync(`${base}.eml`, raw);
      console.log(`  ✓ ${beat.id.padEnd(16)} ${msg.subject}  ${msg.attachments?.length ? `(+${msg.attachments.length} attachment)` : ''}`);
    }
    console.log(`\nWrote ${n} .eml files to ${args.outdir}`);
    console.log('Open a few to eyeball headers, threading, bodies, and attachments before sending for real.');
    return;
  }

  if (args.mode === 'send') {
    // Guard: agent-account safety + only send to owned addresses.
    console.log('⚠ SEND MODE — real emails will be delivered. Connect Maria to the inbox FIRST so the');
    console.log('  live email-judge/reminder pipeline processes each message as it arrives.\n');
    let n = 0;
    const perScenario = new Map<string, number>();
    for (const { beat, scenario } of ordered) {
      const { msg } = await compose(beat, scenario, anchor, registry, bodyCache, args, threadCtx);
      guardRecipients(msg);
      try {
        await sendMessage(msg);
        n++;
        perScenario.set(scenario.slug, (perScenario.get(scenario.slug) ?? 0) + 1);
        console.log(`  → ${beat.id.padEnd(16)} ${extractBareEmail(msg.from)} → ${msg.to.map(extractBareEmail).join(', ')}  «${msg.subject}»`);
      } catch (e) {
        console.error(`  ✗ ${beat.id}: ${(e as Error).message}`);
      }
      if (!args.drip && n < ordered.length) await sleep(paceMs(args.pace));
    }
    closeTransports();
    console.log(`\nSent ${n}/${ordered.length} messages.`);
    for (const [slug, c] of perScenario) console.log(`  ${slug}: ${c}`);
    console.log('\nNow test Maria against the inbox — see scripts/mock-mailer/ANSWERS.md for expected replies.');
    return;
  }
}

function printHelp() {
  console.log(`
Mock-mailer — populate Maria's Gmail inbox with a realistic real-estate corpus over real SMTP.

  --list                 List scenarios and totals (no accounts needed).
  --auth                 One-time OAuth consent for each authMode:"oauth" Gmail account (recommended).
  --verify               Verify credentials (SMTP or OAuth) for every configured account.
  --dry-run [--offline]  Compose .eml + attachments to ./out without sending.
                         --offline skips the LLM (uses intent+facts as the body) for a zero-setup preview.
  --generate             Pre-write natural email bodies to corpus/bodies.generated.json (needs ANTHROPIC_API_KEY).
  --send                 Send for real. Connect Maria to the inbox FIRST.

  --anchor YYYY-MM-DD    Anchor date all relative offsets resolve against (default: today).
  --only slug,slug       Restrict to specific scenarios (see --list for slugs).
  --drip <beatId>        Send exactly one beat, dated "now" (to trigger proactive alerts post-connect).
  --pace fast|slow|<ms>  Delay between sends (default fast: 3–10s; slow: 20–90s).
  --regenerate           Ignore the body cache and regenerate.
  --limit N              Process only the first N (by date) messages.

Setup: create scripts/mock-mailer/accounts.local.json (see README) and set MOCK_AGENT_EMAIL.
`);
}

main().catch((err) => {
  console.error(err);
  closeTransports();
  process.exit(1);
});
