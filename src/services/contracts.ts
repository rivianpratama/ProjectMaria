// Contract/PDF intelligence (inventory bucket 1). Extracts structured facts from
// a contract/addendum/inspection-report PDF using the Ops/Opus model's native
// document support, persists them, and promotes dated facts to deadlines+reminders.
import { callLLM } from '../llm/callLLM.js';
import { BudgetExceededError } from '../llm/budget.js';
import { getAttachment } from './gmail.js';
import { getDeal } from '../db/repositories/deals.js';
import { updateDeal, updateDealStatus, statusAuditLine } from '../db/repositories/deals.js';
import { saveContractFacts } from '../db/repositories/contractFacts.js';
import { upsertDeadline } from '../db/repositories/deadlines.js';
import { createAutomation, rearmDeadlineReminder, retireDeadlineReminder } from '../db/repositories/automations.js';
import { dateTimeInZone } from '../pipeline/zonedTime.js';
import type { DeadlineKind } from '../db/types.js';

// 8MB covers real contracts (a 200-page scan). The old 30MB value was sized to Anthropic's request
// cap with no thought to token cost: a 30MB PDF is ~40MB of base64 and a multi-million-token parse
// on whatever model the ops role points at, per email, from a fire-and-forget indexer path.
const MAX_PDF_BYTES = Number(process.env.CONTRACT_MAX_PDF_BYTES || 8 * 1024 * 1024);

export interface ContractFacts {
  property_address: string | null;
  accepted_purchase_price: number | null;
  earnest_money_amount: number | null;
  closing_date: string | null;            // ISO
  inspection_deadline: string | null;     // ISO
  financing_contingency_expiry: string | null; // ISO
  appraisal_deadline: string | null;      // ISO
  home_sale_contingency: boolean | null;
  home_sale_contingency_note: string | null;
  repair_requests: string[];
  counter_terms: { price: number | null; changes: string[] } | null;
  inclusions: string[];
  possession: { type: 'at_close' | 'rent_back' | 'other' | null; date: string | null; note: string | null };
  as_is_addendum: { present: boolean; summary: string | null };
  hoa_disclosure_received: boolean | null;
  parties: { buyer: string | null; seller: string | null } | null;
  doc_kind: 'purchase_agreement' | 'addendum' | 'counter' | 'inspection_report' | 'disclosure' | 'termination' | 'other' | null;
  confidence_notes: string | null;
}

const EXTRACTION_PROMPT = `You are extracting structured facts from a real-estate transaction document for a licensed agent.
Return ONLY a single JSON object (no prose, no code fences) matching this TypeScript type:
{
  "property_address": string|null,
  "accepted_purchase_price": number|null,
  "earnest_money_amount": number|null,
  "closing_date": string|null,                 // ISO date YYYY-MM-DD
  "inspection_deadline": string|null,          // ISO
  "financing_contingency_expiry": string|null, // ISO
  "appraisal_deadline": string|null,           // ISO
  "home_sale_contingency": boolean|null,
  "home_sale_contingency_note": string|null,
  "repair_requests": string[],
  "counter_terms": {"price": number|null, "changes": string[]}|null,
  "inclusions": string[],
  "possession": {"type": "at_close"|"rent_back"|"other"|null, "date": string|null, "note": string|null},
  "as_is_addendum": {"present": boolean, "summary": string|null},
  "hoa_disclosure_received": boolean|null,
  "parties": {"buyer": string|null, "seller": string|null}|null,
  "doc_kind": "purchase_agreement"|"addendum"|"counter"|"inspection_report"|"disclosure"|"termination"|"other"|null,
  "confidence_notes": string|null
}
Rules: extract only what is literally in the document. Use ISO dates. Use null for absent fields. Never infer a deadline that is not stated. Put scan-quality or ambiguity caveats in confidence_notes. doc_kind is "termination" ONLY for an EXECUTED release or cancellation that actually ends the contract (a signed mutual release, a cancellation agreement, a fully executed termination) — a termination NOTICE, demand, threat, or one party merely stating intent to terminate is NOT a termination: classify those as "other". This is read-only intelligence, never legal advice.`;

export interface ExtractResult {
  // 'budget' = an LLM budget breaker (daily token cap / per-call ceiling) blocked the call before it
  // dispatched — distinct from 'error' (a genuine parse failure) so callers can stop re-attempting an
  // open breaker instead of misreading it as a corrupt PDF and hammering it every re-delivery.
  status: 'ok' | 'too_large' | 'not_pdf' | 'error' | 'budget';
  facts: ContractFacts | null;
  warning?: string;
}

// Gmail frequently reports PDFs as application/octet-stream (and occasionally x-pdf), so the mime
// gate alone would refuse real PDFs. Let those through and verify the %PDF magic bytes after fetch.
const PDF_MIME_ALLOWED = new Set(['application/pdf', 'application/x-pdf', 'application/octet-stream']);

/** Pre-fetch gate on the metadata Gmail reports. null = worth fetching. */
export function pdfGateReason(
  mimeType?: string,
  sizeBytes?: number,
): { status: 'not_pdf' | 'too_large'; warning: string } | null {
  if (mimeType && !PDF_MIME_ALLOWED.has(mimeType.toLowerCase().split(';')[0].trim())) {
    return { status: 'not_pdf', warning: `unsupported attachment type ${mimeType}` };
  }
  if (sizeBytes && sizeBytes > MAX_PDF_BYTES) {
    return { status: 'too_large', warning: 'PDF exceeds size limit for inline reading' };
  }
  return null;
}

/** Post-fetch content check. The header must appear near the start (some generators prepend a BOM/junk line). */
export function looksLikePdf(buffer: Buffer): boolean {
  return buffer.subarray(0, 1024).includes('%PDF-');
}

type PdfFetch =
  | { status: 'ok'; buffer: Buffer }
  | { status: 'too_large' | 'not_pdf' | 'error'; buffer: null; warning: string };

/** Fetch + validate a Gmail attachment as a PDF. Shared gate for every PDF-reading tool. */
async function fetchPdfAttachment(args: {
  handle: string;
  messageId: string;
  attachmentId: string;
  mimeType?: string;
  sizeBytes?: number;
}): Promise<PdfFetch> {
  const gated = pdfGateReason(args.mimeType, args.sizeBytes);
  if (gated) return { ...gated, buffer: null };
  let buffer: Buffer;
  try {
    buffer = await getAttachment(args.handle, args.messageId, args.attachmentId);
  } catch (err) {
    console.error('[contracts] attachment fetch failed', err);
    return { status: 'error', buffer: null, warning: 'could not fetch attachment' };
  }
  if (buffer.byteLength > MAX_PDF_BYTES) {
    return { status: 'too_large', buffer: null, warning: 'PDF exceeds size limit for inline reading' };
  }
  if (!looksLikePdf(buffer)) {
    return { status: 'not_pdf', buffer: null, warning: 'attachment content is not a PDF' };
  }
  return { status: 'ok', buffer };
}

export async function extractContractFacts(args: {
  handle: string;
  messageId: string;
  attachmentId: string;
  mimeType?: string;
  sizeBytes?: number;
  dealId?: string;
  // Ops-tool callers pass these so the extraction bills against the task's budget (callLLM's
  // reportTaskUsage keys on taskId) and the ledger row is attributable. Indexer paths omit them.
  chatId?: string;
  taskId?: string;
}): Promise<ExtractResult> {
  const fetched = await fetchPdfAttachment(args);
  if (fetched.status !== 'ok') return { status: fetched.status, facts: null, warning: fetched.warning };
  const buffer = fetched.buffer;

  try {
    const res = await callLLM({
      role: 'ops',
      messages: [{
        role: 'user',
        content: [
          { type: 'document', mediaType: 'application/pdf', data: buffer.toString('base64') },
          { type: 'text', text: EXTRACTION_PROMPT },
        ],
      }],
      // Untagged, these calls were unattributable in the token_usage ledger (the July 24 forensics
      // found 7 mystery ops-role rows with no label/handle — this path).
      trace: { handle: args.handle, chatId: args.chatId, taskId: args.taskId, label: 'contracts:extract' },
    });
    const facts = parseFacts(res.text);
    if (!facts) return { status: 'error', facts: null, warning: 'model returned unparseable output' };

    if (args.dealId) {
      await persistFactsForDeal(args.dealId, facts, { messageId: args.messageId, attachmentId: args.attachmentId });
    }
    return { status: 'ok', facts };
  } catch (err) {
    // A tripped budget breaker (daily cap / per-call ceiling) is not a parse failure — surface it as
    // its own status so the indexer stops re-attempting the open breaker (a corrupt-PDF read would be
    // pointless retries too, but this one re-fires identically for EVERY contract email until the UTC
    // reset). Recorded loud in the ledger already (recordLlmError); here we just classify it.
    if (err instanceof BudgetExceededError) {
      return { status: 'budget', facts: null, warning: err.message };
    }
    const msg = String((err as { status?: number; message?: string })?.status === 413 ? 'too_large' : (err as Error)?.message);
    if (msg === 'too_large') return { status: 'too_large', facts: null, warning: 'PDF too large for the model' };
    console.error('[contracts] extraction failed', err);
    return { status: 'error', facts: null, warning: 'extraction failed' };
  }
}

function parseFacts(text: string | null): ContractFacts | null {
  if (!text) return null;
  const match = text.match(/\{[\s\S]*\}/);
  if (!match) return null;
  try { return JSON.parse(match[0]) as ContractFacts; } catch { return null; }
}

/**
 * Persist extracted facts for a deal + promote their dated fields to deadlines. The single
 * write path shared by the on-demand Ops tool and the ingestion indexer, so a deal's facts are
 * stored and its deadlines promoted identically no matter which trigger produced them.
 */
export async function persistFactsForDeal(
  dealId: string,
  facts: ContractFacts,
  source?: { messageId?: string; attachmentId?: string },
): Promise<void> {
  await saveContractFacts(dealId, facts as unknown as Record<string, unknown>, source);
  // An EXECUTED termination/release kills the deal: flip status to 'dead' so cross-deal sweeps
  // (pipeline_financial_summary, closingThisWeek, etc. — all filter on the ACTIVE status set) stop
  // counting it, and DON'T promote deadlines off a release document. Because the ONLY trigger is a
  // single LLM doc_kind, we deliberately keep the effect to the status flip alone — we do NOT complete
  // deadlines or retire reminders, since a status flip is fully reversible (a misclassified live deal
  // can be flipped back and everything returns) while completeDeadline has no inverse. A genuinely
  // dead deal is already hidden from every user-facing pipeline view by the ACTIVE filter, so the flip
  // is sufficient; the residual cost is that one already-armed 48h reminder may still fire, which is a
  // recoverable annoyance, not silent irreversible data loss. The prompt classifies 'termination' only
  // for an executed release (a notice/threat stays doc_kind 'other'); body-only termination emails
  // with no PDF don't reach extraction — accepted gap, correctable by a manual status change. Facts
  // are still saved above (the earnest-refund figure stays on file for history).
  if (facts.doc_kind === 'termination') {
    // Route the flip through updateDealStatus so a dated audit line lands in notes: a deal DYING is the
    // single most material status move, and the bare updateDeal left it with no trace the pipeline
    // digest could read. lastGmailActivityAt is a separate partial patch (doesn't touch status/notes).
    await updateDealStatus(dealId, 'dead', p => statusAuditLine(p, 'dead', 'contract', 'executed termination/release'));
    await updateDeal(dealId, { lastGmailActivityAt: new Date().toISOString() });
    return;
  }
  // A new executed purchase agreement on a previously-dead deal means the property re-listed and went
  // back under contract (resolveOrCreateDeal re-attaches to the same address row regardless of status).
  // Revive it so the fresh earnest/price/closing rejoin the active sweeps instead of staying invisibly
  // 'dead'. Scoped to purchase_agreement (the clearest re-list signal) so a stray addendum can't flip it.
  if (facts.doc_kind === 'purchase_agreement') {
    const deal = await getDeal(dealId);
    if (deal?.status === 'dead') {
      await updateDealStatus(dealId, 'active', p => statusAuditLine(p, 'active', 'contract', 're-listed: new executed purchase agreement'));
    }
  }
  await promoteDeadlines(dealId, facts);
}

/** Promote dated facts to deadlines + 48h automations so the Autonome runner can fire. */
export async function promoteDeadlines(dealId: string, facts: ContractFacts): Promise<void> {
  const deal = await getDeal(dealId);
  if (!deal) return;

  const dated: Array<{ kind: DeadlineKind; date: string | null; label: string }> = [
    { kind: 'inspection', date: facts.inspection_deadline, label: 'inspection contingency' },
    { kind: 'financing', date: facts.financing_contingency_expiry, label: 'financing contingency' },
    { kind: 'appraisal', date: facts.appraisal_deadline, label: 'appraisal deadline' },
    { kind: 'closing', date: facts.closing_date, label: 'closing' },
  ];

  for (const d of dated) {
    if (!d.date) continue;
    // Anchor the 5pm deadline to the agent's IANA timezone (not the host's), so the
    // instant — and its 48h reminder — land at the intended local time even on a
    // UTC-deployed server. dateTimeInZone returns NaN for a malformed/non-existent
    // LLM-extracted date; skip just that one rather than aborting the whole loop
    // (new Date(NaN).toISOString() would throw and drop every later deadline).
    const dueMs = dateTimeInZone(d.date, { hour: 17 });
    if (Number.isNaN(dueMs)) { console.warn(`[contracts] skipping unparseable ${d.kind} date: ${d.date}`); continue; }
    const dueIso = new Date(dueMs).toISOString();
    const { deadline, previousDueAt } = await upsertDeadline(dealId, { kind: d.kind, dueAt: dueIso, label: d.label, source: 'contract' });
    const fireAt = new Date(Date.parse(dueIso) - 48 * 3600_000).toISOString();
    const dedupeKey = `${deadline.id}|48h`;
    // Day-granular by construction: the 5pm anchor means due_at differs only when the calendar
    // date moved. Gates BOTH mutations below so an unchanged re-index is a strict no-op.
    const dateMoved = previousDueAt != null && Date.parse(previousDueAt) !== Date.parse(dueIso);
    // chat_id is required to deliver; skip if this deal has no chat (the old
    // sweeper likewise failed reminders with no chat_id).
    if (Date.parse(fireAt) > Date.now() && deal.chatId) {
      const instruction = `${d.label} on ${deal.addressLine1} is in 48h (${d.date})`;
      // deadline.id is now STABLE across re-promotions (upsertDeadline keys on deal+kind), so this
      // dedupeKey collapses the same deadline re-stated by a second contract document into ONE
      // reminder instead of one per document — the fix for the duplicate-reminder burst.
      await createAutomation({
        agentHandle: deal.agentHandle,
        chatId: deal.chatId,
        source: 'ops',
        instruction,
        scheduleKind: 'once',
        nextRunAt: fireAt,
        respectQuietHours: true,
        dealId,
        deadlineId: deadline.id,
        dedupeKey,
      });
      // If an amended contract MOVED this deadline's date, createAutomation above just deduped on the
      // stable key and left the reminder at the stale time (or already fired). Re-point it at the new
      // fire time and re-arm it so the reminder tracks the corrected date. dateMoved gates this, so
      // an unchanged re-index never re-fires a reminder the user already got.
      if (dateMoved) {
        await rearmDeadlineReminder(deal.agentHandle, dedupeKey, fireAt, instruction);
      }
    } else if (dateMoved) {
      // The date moved but the new 48h mark is already past (the deadline was pulled EARLIER, or
      // is now inside the 48h window). A still-pending reminder is armed at the OLD time with the
      // OLD date baked into its text — firing it would tell the user wrong information. Retire it
      // instead. (No-op if it already fired or the user cancelled it.)
      await retireDeadlineReminder(deal.agentHandle, dedupeKey);
    }
  }

  if (facts.closing_date) await updateDeal(dealId, { closingDate: facts.closing_date });
  await updateDeal(dealId, { lastGmailActivityAt: new Date().toISOString() });
}
