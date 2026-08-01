// Ingestion-time deal indexer. The system is architected index-first (deals / deadlines /
// contract_facts feed the cross-deal pipeline_* tools), but nothing populated that index: the Judge
// reads body text only and never extracts PDFs, so deal rows + facts were created lazily, only when
// Ops extracted on-demand for a deal the user explicitly asked about. This module fills the index
// from inbound mail (and, via backfillIndexForHandle, from the already-received inbox the connect
// watermark skipped), so aggregate and pinpoint queries read a consistent, correct store.
//
// Cost discipline: PDF extraction is an Opus call, so it runs ONLY for a PDF whose filename/subject
// looks contract-bearing, and never twice for the same (message, attachment) — a local file cache
// (backfill) and a DB source check (live) both guard the spend. A plain deal email with no PDF still
// (cheaply) creates/touches its deal row so the deal is enumerable and its activity time is fresh.

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { extractContractFacts, persistFactsForDeal, type ContractFacts } from '../services/contracts.js';
import { resolveOrCreateDeal } from './resolveDeal.js';
import { updateDeal } from '../db/repositories/deals.js';
import { contractFactsExistForSource } from '../db/repositories/contractFacts.js';
import { upsertEmails, emailIndexStats } from '../db/repositories/emails.js';
import type { DealEmail, AttachmentRef } from '../services/gmail.js';

export type IndexMode = 'inline' | 'deferred' | 'off';
export function indexMode(): IndexMode {
  const v = (process.env.EMAIL_INDEX_MODE || 'deferred').toLowerCase();
  return v === 'off' || v === 'inline' ? v : 'deferred';
}

const STREET_TYPES = 'St|Street|Ave|Avenue|Blvd|Boulevard|Rd|Road|Ln|Lane|Dr|Drive|Ct|Court|Pl|Place|Way|Cir|Circle|Ter|Terrace|Hwy|Highway|Pkwy|Parkway|Trl|Trail|Loop|Pike|Row';
const ADDR_RE = new RegExp(`\\b\\d+\\s+[A-Za-z0-9]+(?:\\s+[A-Za-z0-9]+){0,3}?\\s+(?:${STREET_TYPES})\\b`, 'i');
const CONTRACT_HINT = /(contract|agreement|purchase|counter|addendum|inspection|disclosure|commitment|title|escrow|amendment|termination|closing)/i;

export function firstAddress(text: string): string | null {
  const m = text.match(ADDR_RE);
  return m ? m[0].replace(/\s+/g, ' ').trim() : null;
}

export function looksLikeContractPdf(att: AttachmentRef, subject: string): boolean {
  if (att.mimeType !== 'application/pdf') return false;
  return CONTRACT_HINT.test(att.filename) || CONTRACT_HINT.test(subject);
}

// Bulk/automated senders (Zillow/MLS alerts, newsletters, no-reply) shouldn't spawn deal rows off a
// stray address in their body (e.g. the "123 Main Avenue" price-drop decoy). A real contract PDF from
// any sender still indexes; this only gates the cheap address-only deal creation.
const AUTOMATED_FROM = /(no-?reply|do-?not-?reply|notifications?@|alerts?@|updates?@|mailer@|zillow|realtor\.com|redfin|trulia|mls|newsletter|marketing)/i;
export function looksAutomated(from: string): boolean {
  return AUTOMATED_FROM.test(from);
}

// ── extraction cache (backfill only; makes memory-backend re-runs after a restart free) ──
const CACHE_PATH = process.env.EMAIL_INDEX_CACHE_PATH || 'scripts/.index-cache.json';
let cache: Record<string, ContractFacts> | null = null;
function loadCache(): Record<string, ContractFacts> {
  if (cache) return cache;
  try { cache = existsSync(CACHE_PATH) ? JSON.parse(readFileSync(CACHE_PATH, 'utf8')) : {}; }
  catch { cache = {}; }
  return cache!;
}
function saveCache(): void {
  if (!cache) return;
  try { mkdirSync(dirname(CACHE_PATH), { recursive: true }); writeFileSync(CACHE_PATH, JSON.stringify(cache, null, 2)); }
  catch (err) { console.warn('[index] could not write extraction cache', err); }
}

export interface IndexOptions {
  /** Use the local extraction cache (backfill): skip Opus if we've extracted this source before. */
  useCache?: boolean;
  /** Stop spending Opus extractions once this many have run in the batch (deal rows still created). */
  budget?: { extractions: number };
}

export interface IndexOutcome {
  dealId: string | null;
  extracted: boolean;
  // 'budget'      = the LOCAL extraction cap (EMAIL_EXTRACT_DAILY_CAP / opts.budget) is spent — a
  //                 graceful anchor-only degrade; cheap deal creation continues for the rest of the batch.
  // 'llm-budget'  = the GLOBAL/ops LLM daily-token breaker is OPEN — every further extraction this UTC
  //                 day fails identically, so backfill stops the sweep instead of hammering it.
  skipped: 'no-address' | 'no-contract-pdf' | 'deduped' | 'budget' | 'llm-budget' | 'extract-failed' | null;
}

// In-process guard against DOUBLE Opus extraction for the same attachment: the DB dedup read is
// lock-free, so two concurrent index calls (push + backstop delivering the same email) could both
// miss it and both pay for extraction. First caller claims the key; the second skips as deduped.
const inFlightExtractions = new Set<string>();

// Live-path extraction ceiling. The push/backstop indexer is fire-and-forget with NO caller budget
// (only the backfill passes one), so a storm of contract-looking PDFs could buy an unbounded number
// of ops-model parses in a day. Rolling UTC-day counter; over the cap → anchor-only ('budget' skip).
const EMAIL_EXTRACT_DAILY_CAP = Number(process.env.EMAIL_EXTRACT_DAILY_CAP || 40);
let extractDay = '';
let extractCount = 0;
function takeDailyExtraction(): boolean {
  const day = new Date().toISOString().slice(0, 10);
  if (day !== extractDay) { extractDay = day; extractCount = 0; }
  if (extractCount >= EMAIL_EXTRACT_DAILY_CAP) return false;
  extractCount++;
  return true;
}

/**
 * Index one email into the deal store. Fire-and-forget safe (never throws to the caller).
 * @param chatId the agent's chat, so a newly-created deal row can carry it (for reminders).
 */
export async function indexEmailIntoIndex(
  handle: string,
  chatId: string,
  email: DealEmail,
  opts: IndexOptions = {},
): Promise<IndexOutcome> {
  try {
    const activityIso = email.internalDate ? new Date(email.internalDate).toISOString() : new Date().toISOString();
    const contractPdf = email.attachments.find(a => looksLikeContractPdf(a, email.subject));

    if (!contractPdf) {
      // No contract PDF — still (cheaply) create/touch the deal so it's enumerable + activity is fresh.
      // But don't let a bulk/automated alert (Zillow price-drop decoy, MLS blast) spawn a deal off a
      // stray address in its body.
      if (looksAutomated(email.from)) return { dealId: null, extracted: false, skipped: 'no-contract-pdf' };
      const addr = firstAddress(email.subject) || firstAddress(email.bodyText);
      if (!addr) return { dealId: null, extracted: false, skipped: 'no-contract-pdf' };
      const dealId = await resolveOrCreateDeal(handle, chatId, addr);
      await updateDeal(dealId, { lastGmailActivityAt: activityIso });
      return { dealId, extracted: false, skipped: null };
    }

    // Dedup before the Opus call.
    const key = `${email.id}:${contractPdf.attachmentId}`;
    const cached = opts.useCache ? loadCache()[key] : undefined;
    if (!cached && await contractFactsExistForSource(email.id, contractPdf.attachmentId)) {
      // Already indexed on a prior run/push — still refresh the deal's activity time, then stop.
      const addr = firstAddress(email.subject) || firstAddress(email.bodyText);
      if (addr) { const dealId = await resolveOrCreateDeal(handle, chatId, addr); await updateDeal(dealId, { lastGmailActivityAt: activityIso }); return { dealId, extracted: false, skipped: 'deduped' }; }
      return { dealId: null, extracted: false, skipped: 'deduped' };
    }

    let facts: ContractFacts | null = cached ?? null;
    let claimed = false;
    if (!facts) {
      // Callers with an explicit budget (backfill) spend that; the budget-less live path spends
      // the module's rolling daily cap instead.
      const outOfBudget = opts.budget ? opts.budget.extractions <= 0 : !takeDailyExtraction();
      if (outOfBudget) {
        // Out of extraction budget — anchor the deal from the subject/body address if we can.
        const addr = firstAddress(email.subject) || firstAddress(email.bodyText);
        if (addr) { const dealId = await resolveOrCreateDeal(handle, chatId, addr); await updateDeal(dealId, { lastGmailActivityAt: activityIso }); return { dealId, extracted: false, skipped: 'budget' }; }
        return { dealId: null, extracted: false, skipped: 'budget' };
      }
      // Claim the key so a concurrent call for the same attachment (push + backstop double delivery)
      // can't ALSO pay for extraction. Held until AFTER persist (releasing at extraction-done would
      // reopen the window: extracted but the DB row not yet written → the dedup read still misses).
      if (inFlightExtractions.has(key)) return { dealId: null, extracted: false, skipped: 'deduped' };
      inFlightExtractions.add(key);
      claimed = true;
    }
    try {
      if (!facts) {
        const res = await extractContractFacts({
          handle, messageId: email.id, attachmentId: contractPdf.attachmentId,
          mimeType: contractPdf.mimeType, sizeBytes: contractPdf.sizeBytes,
          // dealId omitted on purpose: extract first (no persist), then anchor to the PDF's own address.
        });
        // A tripped LLM budget breaker isn't a real extraction — don't charge the backfill's extraction
        // budget for it (the loop below stops on this outcome, so the remaining budget stays intact for
        // the next run after the UTC reset). Still anchor the deal cheaply so it's enumerable meanwhile.
        if (res.status === 'budget') {
          const addr = firstAddress(email.subject) || firstAddress(email.bodyText);
          if (addr) { const dealId = await resolveOrCreateDeal(handle, chatId, addr); await updateDeal(dealId, { lastGmailActivityAt: activityIso }); return { dealId, extracted: false, skipped: 'llm-budget' }; }
          return { dealId: null, extracted: false, skipped: 'llm-budget' };
        }
        if (opts.budget) opts.budget.extractions--;
        if (res.status !== 'ok' || !res.facts) return { dealId: null, extracted: false, skipped: 'extract-failed' };
        facts = res.facts;
        if (opts.useCache) { loadCache()[key] = facts; saveCache(); }
      }

      // Anchor to the PDF's authoritative property address; fall back to the subject/body.
      const addr = facts.property_address || firstAddress(email.subject) || firstAddress(email.bodyText);
      if (!addr) return { dealId: null, extracted: true, skipped: 'no-address' };
      const dealId = await resolveOrCreateDeal(handle, chatId, addr);
      await persistFactsForDeal(dealId, facts, { messageId: email.id, attachmentId: contractPdf.attachmentId });
      await updateDeal(dealId, { lastGmailActivityAt: activityIso });
      return { dealId, extracted: true, skipped: null };
    } finally {
      if (claimed) inFlightExtractions.delete(key); // never release a claim another call holds
    }
  } catch (err) {
    console.error(`[index] failed to index email ${email.id}`, err);
    return { dealId: null, extracted: false, skipped: 'extract-failed' };
  }
}

export interface BackfillResult {
  scanned: number;
  dealsTouched: number;
  extracted: number;
  skipped: Record<string, number>;
}

/**
 * Index the whole (already-received) inbox for one handle. Used by the standalone backfill script,
 * a boot-time trigger, and the fresh-connect path. Idempotent; capped by `maxExtractions`.
 */
export async function backfillIndexForHandle(
  handle: string,
  chatId: string,
  opts: { newerThanDays?: number; maxResults?: number; maxExtractions?: number; useCache?: boolean; dryRun?: boolean } = {},
): Promise<BackfillResult> {
  const { fetchInboxForBackfill } = await import('../services/gmail.js');
  const emails = await fetchInboxForBackfill(handle, { newerThanDays: opts.newerThanDays ?? 365, maxResults: opts.maxResults ?? 400 });
  emails.sort((a, b) => a.internalDate - b.internalDate); // oldest→newest so newest activity wins
  // These messages are already fetched in full — feed the search index for free (never on dry runs).
  if (!opts.dryRun && emails.length) void upsertEmails(handle, emails);
  const budget = { extractions: opts.maxExtractions ?? 60 };
  const dealIds = new Set<string>();
  let extracted = 0;
  const skipped: Record<string, number> = {};
  for (const email of emails) {
    if (opts.dryRun) {
      const pdf = email.attachments.find(a => looksLikeContractPdf(a, email.subject));
      const addr = (pdf ? '(pdf)' : '') + (firstAddress(email.subject) || firstAddress(email.bodyText) || '');
      console.log(`  [dry] ${email.subject.slice(0, 50)} | ${pdf ? 'contract-pdf ' : ''}${addr || '(no address)'}`);
      continue;
    }
    const r = await indexEmailIntoIndex(handle, chatId, email, { useCache: opts.useCache ?? true, budget });
    if (r.dealId) dealIds.add(r.dealId);
    if (r.extracted) extracted++;
    if (r.skipped) skipped[r.skipped] = (skipped[r.skipped] ?? 0) + 1;
    // The daily LLM breaker is open — every remaining contract PDF would fail its extraction
    // identically (zero-cost, but pointless log noise). Stop the sweep; deal rows for the rest get
    // created on the next run after the UTC-midnight reset. (Address-only emails already indexed above.)
    if (r.skipped === 'llm-budget') { console.warn(`[index] backfill for ${handle} halted early: LLM daily budget breaker is open`); break; }
  }
  return { scanned: emails.length, dealsTouched: dealIds.size, extracted, skipped };
}

// ── mail SEARCH index (the emails table Ops queries via search_inbox_local) ──
// Distinct from the deal index above: no LLM extraction, no deal rows — just every message's
// text/headers persisted so retrieval is substring-capable, deterministic, and quota-free.

/** Search-index backfill: broad fetch (inbox + sent + archive), paced, upserted. */
export async function backfillEmailSearchIndex(
  handle: string,
  opts: { newerThanDays?: number; maxResults?: number } = {},
): Promise<{ indexed: number }> {
  const { fetchAllMailForIndex } = await import('../services/gmail.js');
  const emails = await fetchAllMailForIndex(handle, opts);
  await upsertEmails(handle, emails);
  console.log(`[index] search-index backfill for ${handle}: ${emails.length} messages indexed`);
  return { indexed: emails.length };
}

/**
 * Ensure the search index exists for a handle: backfill only when it's empty (one cheap count
 * on every other call). Runs at boot for every connected handle and after a fresh connect.
 */
export async function ensureEmailSearchIndex(handle: string): Promise<void> {
  if ((process.env.EMAIL_SEARCH_INDEX || '').toLowerCase() === 'off') return;
  try {
    const stats = await emailIndexStats(handle);
    if (stats.count > 0) return;
    await backfillEmailSearchIndex(handle);
  } catch (err) {
    console.error(`[index] search-index ensure failed for ${handle}`, err);
  }
}
