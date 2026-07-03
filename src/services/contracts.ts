// Contract/PDF intelligence (inventory bucket 1). Extracts structured facts from
// a contract/addendum/inspection-report PDF using the Ops/Opus model's native
// document support, persists them, and promotes dated facts to deadlines+reminders.
import { callLLM } from '../llm/callLLM.js';
import { getAttachment } from './gmail.js';
import { getDeal } from '../db/repositories/deals.js';
import { updateDeal } from '../db/repositories/deals.js';
import { saveContractFacts } from '../db/repositories/contractFacts.js';
import { upsertDeadline } from '../db/repositories/deadlines.js';
import { createAutomation } from '../db/repositories/automations.js';
import { dateTimeInZone } from '../pipeline/zonedTime.js';
import type { DeadlineKind } from '../db/types.js';

const MAX_PDF_BYTES = 30 * 1024 * 1024; // headroom under Anthropic's 32MB request cap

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
  doc_kind: 'purchase_agreement' | 'addendum' | 'counter' | 'inspection_report' | 'disclosure' | 'other' | null;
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
  "doc_kind": "purchase_agreement"|"addendum"|"counter"|"inspection_report"|"disclosure"|"other"|null,
  "confidence_notes": string|null
}
Rules: extract only what is literally in the document. Use ISO dates. Use null for absent fields. Never infer a deadline that is not stated. Put scan-quality or ambiguity caveats in confidence_notes. This is read-only intelligence, never legal advice.`;

export interface ExtractResult {
  status: 'ok' | 'too_large' | 'not_pdf' | 'error';
  facts: ContractFacts | null;
  warning?: string;
}

export async function extractContractFacts(args: {
  handle: string;
  messageId: string;
  attachmentId: string;
  mimeType?: string;
  sizeBytes?: number;
  dealId?: string;
}): Promise<ExtractResult> {
  if (args.mimeType && args.mimeType !== 'application/pdf') {
    return { status: 'not_pdf', facts: null, warning: `unsupported attachment type ${args.mimeType}` };
  }
  if (args.sizeBytes && args.sizeBytes > MAX_PDF_BYTES) {
    return { status: 'too_large', facts: null, warning: 'PDF exceeds size limit for inline extraction' };
  }

  let buffer: Buffer;
  try {
    buffer = await getAttachment(args.handle, args.messageId, args.attachmentId);
  } catch (err) {
    console.error('[contracts] attachment fetch failed', err);
    return { status: 'error', facts: null, warning: 'could not fetch attachment' };
  }
  if (buffer.byteLength > MAX_PDF_BYTES) {
    return { status: 'too_large', facts: null, warning: 'PDF exceeds size limit for inline extraction' };
  }

  try {
    const res = await callLLM({
      role: 'ops',
      maxTokens: 2048,
      messages: [{
        role: 'user',
        content: [
          { type: 'document', mediaType: 'application/pdf', data: buffer.toString('base64') },
          { type: 'text', text: EXTRACTION_PROMPT },
        ],
      }],
    });
    const facts = parseFacts(res.text);
    if (!facts) return { status: 'error', facts: null, warning: 'model returned unparseable output' };

    if (args.dealId) {
      await persistFactsForDeal(args.dealId, facts, { messageId: args.messageId, attachmentId: args.attachmentId });
    }
    return { status: 'ok', facts };
  } catch (err) {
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
    const deadline = await upsertDeadline(dealId, { kind: d.kind, dueAt: dueIso, label: d.label, source: 'contract' });
    const fireAt = new Date(Date.parse(dueIso) - 48 * 3600_000).toISOString();
    // chat_id is required to deliver; skip if this deal has no chat (the old
    // sweeper likewise failed reminders with no chat_id).
    if (Date.parse(fireAt) > Date.now() && deal.chatId) {
      await createAutomation({
        agentHandle: deal.agentHandle,
        chatId: deal.chatId,
        source: 'ops',
        instruction: `${d.label} on ${deal.addressLine1} is in 48h (${d.date})`,
        scheduleKind: 'once',
        nextRunAt: fireAt,
        respectQuietHours: true,
        dealId,
        deadlineId: deadline.id,
        dedupeKey: `${deadline.id}|48h`,
      });
    }
  }

  if (facts.closing_date) await updateDeal(dealId, { closingDate: facts.closing_date });
  await updateDeal(dealId, { lastGmailActivityAt: new Date().toISOString() });
}
