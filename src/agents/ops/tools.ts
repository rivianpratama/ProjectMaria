// Ops agent tool definitions + dispatcher. Each handler returns a compact string
// the Opus model reads back. Gmail tools that hit a missing/expired token throw
// GmailReauthRequired, which the runTask loop converts into a needs_auth result.
import type { LlmToolDef } from '../../llm/types.js';
import type { OpsTask, TaskKind } from '../types.js';
import { lookupPropertyByAddress, formatPropertyForIMessage, dealmachineRequest, summarizeRequestResult, getDealMachineDocs } from '../../services/dealmachine.js';
import { findDealEmails, fetchMessageById, fetchThread, getGmailDocs } from '../../services/gmail.js';
import { searchMessages } from '../../db/repositories/conversations.js';
import { extractContractFacts } from '../../services/contracts.js';
import { readEmailAttachment } from '../../services/attachments.js';
import { assemblePartyMap } from '../../services/parties.js';
import { clientHistory } from '../../services/clientHistory.js';
import { draftEmail, DraftType } from '../../services/drafting.js';
import { identifyInbound, findEmailForPerson } from '../../contacts/enrich.js';
import { GmailReauthRequired } from '../../oauth/google.js';
import { resolveDeal, resolveOrCreateDeal } from '../../pipeline/resolveDeal.js';
import { createAutomation, deriveDedupeKey } from '../../db/repositories/automations.js';
import { isValidCron } from '../../pipeline/cron.js';
import { getContractFactsForDeal } from '../../db/repositories/contractFacts.js';
import {
  deadlineSweep, closingThisWeek, openContingencies, dealStatus, stalledDeals, weeklySanityCheck, listDeals,
} from '../../pipeline/queries.js';

export const ALL_OPS_TOOLS: Record<string, LlmToolDef> = {
  lookup_property: {
    name: 'lookup_property',
    description: 'Fast path for a single street address: returns formatted property specs/owner/history (beds, baths, sqft, year built, owner, lot, sale history, equity, owner-occupancy, type/zoning) via DealMachine, cached. Use this first for a plain "tell me about this address". If fields come back thin/unconfirmed, fall back to dealmachine_request on /v1/enrichment/address and read the raw record.',
    inputSchema: { type: 'object', properties: { address: { type: 'string' } }, required: ['address'] },
  },
  dealmachine_docs: {
    name: 'dealmachine_docs',
    description: 'Read the official DealMachine API reference. Call this FIRST whenever you are unsure which endpoint or which request body/params to use, before calling dealmachine_request. Omit "section" for the full reference, or pass a heading (e.g. "Enrichment", "Properties", "People", "Comparable Properties", "Filters & Fields", "Lists", "CRM") to get just that part.',
    inputSchema: { type: 'object', properties: { section: { type: 'string', description: 'Optional section heading to return just that slice.' } } },
  },
  dealmachine_request: {
    name: 'dealmachine_request',
    description: 'Make an authenticated call to any DealMachine endpoint (Gmail-free). Use for anything beyond a simple address lookup: property/people search, enrichment by address/apn/email/phone/name, comps, filters/fields discovery, locations, usage, etc. Read dealmachine_docs first if unsure of the path or body. Path MUST start with /v1/ (e.g. /v1/properties/search/count). Reads are allowed; writes/spend (creating lists, CRM writes, sending mail, checkout) are blocked unless the server enables them. Prefer free endpoints first: /v1/properties/search/count, estimate_cost:true on searches, /v1/filters, /v1/fields.',
    inputSchema: {
      type: 'object',
      properties: {
        method: { type: 'string', enum: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'], description: 'HTTP method.' },
        path: { type: 'string', description: 'Endpoint path starting with /v1/ (no host).' },
        query: { type: 'object', additionalProperties: true, description: 'Optional query-string params.' },
        body: { type: 'object', additionalProperties: true, description: 'Optional JSON request body.' },
      },
      required: ['method', 'path'],
    },
  },
  gmail_docs: {
    name: 'gmail_docs',
    description: 'Read the Gmail research reference: full search-operator syntax (from:, subject:, OR, has:attachment, after:/before:, filename:), what each Gmail tool returns, and worked recipes for status checks, response tracking, timeline recaps, and in-body terms. Call this FIRST when unsure how to phrase a search. Omit "section" for everything, or pass a heading ("Tools", "Search Operators", "Recipes", "Limits").',
    inputSchema: { type: 'object', properties: { section: { type: 'string', description: 'Optional section heading to return just that slice.' } } },
  },
  search_deal_emails: {
    name: 'search_deal_emails',
    description: "Search the user's Gmail. Provide an address and/or a raw Gmail query (full operator syntax — from:, subject:, OR, has:attachment, filename:; see gmail_docs). Returns matches with ids, a body preview, and attachment ids. The preview is truncated — when the answer is in the body, follow up with read_email. Widen newer_than_days (default 180, up to 730) for history questions.",
    inputSchema: { type: 'object', properties: { address: { type: 'string' }, query: { type: 'string' }, client: { type: 'string' }, newer_than_days: { type: 'number', description: 'How far back to search (default 180, max 730).' }, max_results: { type: 'number', description: 'Max matches (default 15, max 25).' } } },
  },
  read_email: {
    name: 'read_email',
    description: "Read email content from the user's Gmail. Pass message_id for one full body (plus attachment ids), or thread_id for the whole conversation oldest-first (use for \"has X responded\", back-and-forth, and timeline questions). Get ids from search_deal_emails.",
    inputSchema: { type: 'object', properties: { message_id: { type: 'string' }, thread_id: { type: 'string' } } },
  },
  read_attachment: {
    name: 'read_attachment',
    description: "OPEN and read ANY attachment from the user's Gmail — PDFs (inspection reports, notices, disclosures, appraisals), Office files (docx/xlsx/pptx, converted to text), photos/images, text-based files (csv, txt, html, eml, json, ics), even audio/video. Pass the message_id + attachment_id (copy the attachment id EXACTLY as returned by search_deal_emails/read_email; pass filename and mime_type too when you have them) and a question saying what to look for, or \"summarize this document\". Returns what the attachment actually contains. If a search hit lists an attachment that could hold the answer, open it with this tool — never conclude a document is missing while an unopened attachment sits in the results. Only legacy pre-2007 Office files (.doc/.xls/.ppt) and archives can't be opened — the tool says so; relay that honestly. For a contract/addendum whose facts should be SAVED to the deal, use extract_contract_facts instead.",
    inputSchema: { type: 'object', properties: { message_id: { type: 'string' }, attachment_id: { type: 'string' }, question: { type: 'string', description: 'What to find or answer from the attachment, or "summarize this document".' }, filename: { type: 'string' }, mime_type: { type: 'string' }, size_bytes: { type: 'number' } }, required: ['message_id', 'attachment_id', 'question'] },
  },
  extract_contract_facts: {
    name: 'extract_contract_facts',
    description: 'Extract structured contract facts (deadlines, price, earnest money, contingencies, inclusions, AS-IS, etc.) from a PDF attachment found via search_deal_emails, and SAVE them to the deal. Requires message_id and attachment_id; pass the address so the facts attach to the right deal. For just reading/answering from a PDF without persisting, use read_attachment.',
    inputSchema: { type: 'object', properties: { message_id: { type: 'string' }, attachment_id: { type: 'string' }, address: { type: 'string' }, mime_type: { type: 'string' }, size_bytes: { type: 'number' } }, required: ['message_id', 'attachment_id', 'address'] },
  },
  get_deal_facts: {
    name: 'get_deal_facts',
    description: 'Read already-extracted contract facts for a deal (fast path, no re-extraction). Provide the address.',
    inputSchema: { type: 'object', properties: { address: { type: 'string' } }, required: ['address'] },
  },
  assemble_party_map: {
    name: 'assemble_party_map',
    description: 'List the parties on a deal (buyer, seller, agents, lender, title, inspector, attorney) with contact info, assembled from Gmail. Provide the address.',
    inputSchema: { type: 'object', properties: { address: { type: 'string' } }, required: ['address'] },
  },
  list_all_deals: {
    name: 'list_all_deals',
    description: "List ALL of the user's deals (address, side, status, closing date). START HERE for any cross-deal or portfolio question — \"all my deals\", \"which deals is X on\", \"listings vs buyer-side\", \"what am I closing\" — then use the per-deal tools to fill in details. Never answer a portfolio question from a single email search.",
    inputSchema: { type: 'object', properties: { active_only: { type: 'boolean', description: 'Only active/under-contract/pending deals (default false = all).' } } },
  },
  recall_history: {
    name: 'recall_history',
    description: "Search Maria's own recent chat history with this user (last ~7 days) by keyword — for \"what did we discuss about X\", a detail they mentioned in passing, or context from an earlier conversation. Returns matching messages with who said them and when. Older than that, durable facts live in the user context block instead.",
    inputSchema: { type: 'object', properties: { keyword: { type: 'string', description: 'A word or short phrase to find (an address, a name, a topic).' } }, required: ['keyword'] },
  },
  client_history: {
    name: 'client_history',
    description: "Pull a client's relationship history: prior deals, last contact date, recent threads, preference signals (what they said they wanted), offer/counter activity, response tracking (lastInbound = last email FROM them, lastOutbound = last one TO them), and a chronological thread timeline. Provide a name or email. Read the snippets and reason — follow up with read_email on anything that needs the full text.",
    inputSchema: { type: 'object', properties: { client: { type: 'string' } }, required: ['client'] },
  },
  draft_email: {
    name: 'draft_email',
    description: 'Draft a professional email/letter (never sends). Provide draft_type, the user instructions, and optionally an address for deal context.',
    inputSchema: { type: 'object', properties: { draft_type: { type: 'string' }, address: { type: 'string' }, instructions: { type: 'string' }, tone: { type: 'string' } }, required: ['draft_type', 'instructions'] },
  },
  contact_identify: {
    name: 'contact_identify',
    description: 'Identify who a phone number belongs to using contacts + Gmail. Provide the phone number.',
    inputSchema: { type: 'object', properties: { phone: { type: 'string' } }, required: ['phone'] },
  },
  contact_find_email: {
    name: 'contact_find_email',
    description: "Find a person's email / a thread with them from contacts + Gmail. Provide a name or email.",
    inputSchema: { type: 'object', properties: { person: { type: 'string' } }, required: ['person'] },
  },
  pipeline_deadline_sweep: {
    name: 'pipeline_deadline_sweep',
    description: 'List upcoming open deadlines across all the user\'s deals within N hours (default 72).',
    inputSchema: { type: 'object', properties: { within_hours: { type: 'number' } } },
  },
  pipeline_closing_week: {
    name: 'pipeline_closing_week',
    description: 'List deals closing within the next 7 days.',
    inputSchema: { type: 'object', properties: {} },
  },
  pipeline_open_contingencies: {
    name: 'pipeline_open_contingencies',
    description: 'List all open contingencies across active deals.',
    inputSchema: { type: 'object', properties: {} },
  },
  pipeline_deal_status: {
    name: 'pipeline_deal_status',
    description: 'Status of a single deal: phase + open deadlines + next deadline. Provide the deal reference (address or nickname).',
    inputSchema: { type: 'object', properties: { deal_ref: { type: 'string' } }, required: ['deal_ref'] },
  },
  pipeline_weekly_check: {
    name: 'pipeline_weekly_check',
    description: 'Weekly sanity check: upcoming deadlines (7d), closings this week, and stalled deals.',
    inputSchema: { type: 'object', properties: {} },
  },
  pipeline_stalled: {
    name: 'pipeline_stalled',
    description: 'List deals with no email activity for over N days (default 7).',
    inputSchema: { type: 'object', properties: { idle_days: { type: 'number' } } },
  },
  schedule_followup: {
    name: 'schedule_followup',
    description: [
      'Queue a proactive follow-up that Maria will send the user LATER, unprompted, at a future time. Use this ONLY for a concrete, grounded future obligation you actually found (e.g. an inspection deadline three days out, a lender doc due friday). Never schedule speculatively.',
      'For a one-time nudge set schedule_kind="once" and fire_at to an absolute ISO 8601 timestamp; for a recurring one set schedule_kind="cron" with a 5-field cron and timezone.',
      'Write instruction as a clear note for the future message: what to flag, with the concrete date/fact. Set needs_ops=true with an ops_kind only if the follow-up needs fresh data re-pulled at that time. Pass a stable dedupe_key (e.g. the deal address + deadline kind) so the same follow-up is not queued twice across runs.',
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        instruction: { type: 'string', description: 'What to flag at fire time, with the concrete fact/date.' },
        schedule_kind: { type: 'string', enum: ['once', 'cron'] },
        fire_at: { type: 'string', description: 'Absolute ISO 8601 timestamp for a one-time follow-up.' },
        cron: { type: 'string', description: '5-field cron expression for a recurring follow-up.' },
        timezone: { type: 'string', description: 'IANA timezone (default America/Chicago).' },
        needs_ops: { type: 'boolean', description: 'true if the follow-up needs fresh data re-pulled at fire time.' },
        ops_kind: { type: 'string', description: 'Hint for what data to pull when needs_ops is true.' },
        title: { type: 'string', description: 'Short label for the follow-up.' },
        dedupe_key: { type: 'string', description: 'Stable key to avoid scheduling the same follow-up twice.' },
      },
      required: ['instruction', 'schedule_kind'],
    },
  },
};

// Primary tools per task kind. This is EMPHASIS, not a wall: every Gmail-touching kind also
// carries gmail_docs + read_email (finding an email is useless if you can't read it), and
// `general` — the "whatever obscure, comprehensive request" catch-all — gets the full
// read-only union so one investigation can combine Gmail + DealMachine + web + the deal DB.
const KIND_TOOLS: Record<TaskKind, string[]> = {
  dealmachine: ['dealmachine_docs', 'dealmachine_request', 'lookup_property', 'schedule_followup'],
  contract_intel: ['search_deal_emails', 'read_email', 'gmail_docs', 'read_attachment', 'extract_contract_facts', 'get_deal_facts', 'schedule_followup'],
  pipeline_view: ['list_all_deals', 'pipeline_deadline_sweep', 'pipeline_closing_week', 'pipeline_open_contingencies', 'pipeline_deal_status', 'pipeline_weekly_check', 'pipeline_stalled', 'schedule_followup'],
  party_map: ['assemble_party_map', 'search_deal_emails', 'read_email', 'gmail_docs'],
  contact_enrich: ['contact_identify', 'contact_find_email', 'search_deal_emails', 'read_email', 'gmail_docs', 'dealmachine_docs', 'dealmachine_request'],
  email_draft: ['draft_email', 'search_deal_emails', 'read_email', 'get_deal_facts'],
  client_history: ['client_history', 'search_deal_emails', 'read_email', 'gmail_docs', 'recall_history'],
  // MM-only kind: a media_read task never enters the Ops loop (it runs runMmTask). The entry exists
  // only because Record<TaskKind, …> is total.
  media_read: [],
  general: Object.keys(ALL_OPS_TOOLS), // full union — see note above
};

export function toolsForKind(kind: TaskKind): LlmToolDef[] {
  return (KIND_TOOLS[kind] ?? KIND_TOOLS.general).map(n => ALL_OPS_TOOLS[n]);
}

/** The kind's primary tools, for the task prompt ("lead with these, reach wider if needed"). */
export function primaryToolNamesForKind(kind: TaskKind): string[] {
  if (kind === 'general') return [];
  return KIND_TOOLS[kind] ?? [];
}

// Web search (Anthropic server tool) is enabled only for the open-reasoning / market-data kinds; the
// model self-gates whether it actually searches. Gmail/DB-grounded kinds never search (privacy + cost).
const WEB_SEARCH_ENABLED = process.env.OPS_WEB_SEARCH_ENABLED !== 'false';
export const OPS_WEB_SEARCH_MAX_USES = Number(process.env.OPS_WEB_SEARCH_MAX_USES || 3);
const KIND_WEB_SEARCH: Partial<Record<TaskKind, boolean>> = {
  dealmachine: true,
  general: true,
};

export function webSearchForKind(kind: TaskKind): boolean {
  return WEB_SEARCH_ENABLED && !!KIND_WEB_SEARCH[kind];
}

// Grounding enforcement is a property of the KIND, independent of the web-search toggle. Corpus-
// grounded kinds (Gmail/DB) MUST have every hard fact appear in tool output. Open-reasoning/web
// kinds ('general', 'dealmachine') don't enforce by default — their facts can legitimately come
// from web results not captured in the tool corpus — UNLESS the task sets forceGrounding (the
// routing gate does, to keep a pushed-in data question honest). Deliberately NOT tied to
// OPS_WEB_SEARCH_ENABLED, so disabling web search never starts suppressing valid reasoning answers.
const KIND_ENFORCES_GROUNDING: Partial<Record<TaskKind, boolean>> = {
  contract_intel: true, pipeline_view: true, party_map: true,
  contact_enrich: true, client_history: true, email_draft: true,
};
export function enforceGroundingForKind(kind: TaskKind): boolean {
  return !!KIND_ENFORCES_GROUNDING[kind];
}

/** Coerce a model-supplied object arg (some providers stringify nested JSON). */
function asObject(v: unknown): Record<string, unknown> | undefined {
  if (v == null) return undefined;
  if (typeof v === 'string') {
    const t = v.trim();
    if (!t) return undefined;
    try { const parsed = JSON.parse(t); return parsed && typeof parsed === 'object' ? parsed as Record<string, unknown> : undefined; }
    catch { return undefined; }
  }
  return typeof v === 'object' ? v as Record<string, unknown> : undefined;
}

export interface ToolOutcome {
  result: string;
  needsAuth?: boolean;
}

/** Plain-English explanation of a DealMachine status so the model (and the user it relays to)
 *  get a legible reason instead of a cryptic code like "lookup not_configured". */
function explainDealMachineStatus(status: string, detail?: string): string {
  const tail = detail ? ` (${detail})` : '';
  switch (status) {
    case 'not_configured': return `DealMachine isn't configured — no API key set, so property/owner lookups are unavailable right now${tail}.`;
    case 'unauthorized': return `DealMachine rejected the API key (401) — it's missing, invalid, or expired${tail}.`;
    case 'forbidden': return `DealMachine access forbidden (403) — that product/endpoint likely isn't enabled on this plan${tail}.`;
    case 'rate_limited': return `DealMachine rate limit / daily cap reached — try again later${tail}.`;
    case 'blocked': return `that DealMachine action is turned off (write/spend blocked)${tail}.`;
    case 'not_found': return `DealMachine found no record for that input${tail}.`;
    default: return `DealMachine request failed${tail}.`;
  }
}

/** Find an existing deal for an address, or create a lightweight one so facts/parties can attach.
 *  Delegates to the shared resolveOrCreateDeal so the indexer and the tools anchor to one row. */
async function ensureDeal(task: OpsTask, address: string): Promise<string> {
  return resolveOrCreateDeal(task.agentHandle, task.chatId, address);
}

export async function runOpsTool(name: string, input: Record<string, unknown>, task: OpsTask): Promise<ToolOutcome> {
  try {
    switch (name) {
      case 'lookup_property': {
        const res = await lookupPropertyByAddress(String(input.address));
        if (res.status === 'ok' || res.status === 'unconfirmed_fields') {
          // Surface the canonical matched address so the answer can lead with it — the user's
          // input may be partial/misspelled, and confirming the exact property is non-negotiable.
          const matched = res.property!.matchedAddress;
          const confirmLine = matched
            ? `matched address on record: ${matched}\n(lead the answer with this so the user can confirm it's the right property)\n`
            : `no canonical address came back — the match is unconfirmed. Lead the answer by restating the address you looked up and ask the user to confirm it (full form: Street, City, State ZIP).\n`;
          return { result: confirmLine + formatPropertyForIMessage(res.property!).join('\n') + (res.warnings.length ? `\n(warnings: ${res.warnings.join('; ')})` : '') };
        }
        return { result: explainDealMachineStatus(res.status, res.warnings.join('; ') || undefined) };
      }
      case 'dealmachine_docs': {
        return { result: getDealMachineDocs(input.section ? String(input.section) : undefined) };
      }
      case 'dealmachine_request': {
        const r = await dealmachineRequest({
          method: String(input.method ?? 'GET'),
          path: String(input.path ?? ''),
          query: asObject(input.query),
          body: asObject(input.body),
        });
        if (r.status !== 'ok' && r.status !== 'not_found') {
          return { result: `${explainDealMachineStatus(r.status, r.error)}\n${summarizeRequestResult(r)}` };
        }
        return { result: summarizeRequestResult(r) };
      }
      case 'gmail_docs': {
        return { result: getGmailDocs(input.section ? String(input.section) : undefined) };
      }
      case 'search_deal_emails': {
        const newerThanDays = input.newer_than_days ? Math.min(Math.max(Number(input.newer_than_days), 1), 730) : undefined;
        const maxResults = input.max_results ? Math.min(Math.max(Number(input.max_results), 1), 25) : undefined;
        const emails = await findDealEmails(task.agentHandle, {
          address: input.address ? String(input.address) : undefined,
          query: input.query ? String(input.query) : undefined,
          clientName: input.client ? String(input.client) : undefined,
          newerThanDays,
          maxResults,
        });
        if (!emails.length) return { result: 'no matching emails found' };
        // Include a body preview per hit: the answer usually lives in the text, and the model
        // needs enough of it to pick which message to read_email in full.
        return { result: emails.map(e => {
          const preview = e.bodyText.replace(/\s+/g, ' ').trim().slice(0, 400);
          return `- id=${e.id} | thread=${e.threadId} | ${e.date} | from: ${e.from} | subj: ${e.subject}` +
            (preview ? `\n  body: ${preview}${e.bodyText.length > 400 ? ' …[read_email for the rest]' : ''}` : '') +
            (e.attachments.length ? `\n  attachments: ${e.attachments.map(a => `${a.filename} (id=${a.attachmentId}, ${a.mimeType}, ${a.sizeBytes}b)`).join('; ')}` : '');
        }).join('\n') };
      }
      case 'read_email': {
        const threadId = input.thread_id ? String(input.thread_id) : '';
        if (threadId) {
          const msgs = await fetchThread(task.agentHandle, threadId);
          if (!msgs.length) return { result: 'no messages found in that thread' };
          return { result: msgs.map(m =>
            `--- ${m.date} | from: ${m.from} | subj: ${m.subject}\n${m.bodyText.trim() || '(no body text)'}` +
            (m.attachments.length ? `\nattachments: ${m.attachments.map(a => `${a.filename} (id=${a.attachmentId})`).join('; ')}` : '')
          ).join('\n\n') };
        }
        const messageId = input.message_id ? String(input.message_id) : '';
        if (!messageId) return { result: 'read_email needs a message_id or thread_id' };
        const msg = await fetchMessageById(task.agentHandle, messageId);
        if (!msg) return { result: 'no message found with that id' };
        return { result:
          `From: ${msg.from}\nTo: ${msg.to.join(', ')}\nDate: ${msg.date}\nSubject: ${msg.subject}\nThread: ${msg.threadId}\n\n${msg.bodyText.trim() || '(no body text)'}` +
          (msg.attachments.length ? `\n\nattachments: ${msg.attachments.map(a => `${a.filename} (id=${a.attachmentId}, ${a.mimeType}, ${a.sizeBytes}b)`).join('; ')}` : '') };
      }
      case 'read_attachment': {
        const r = await readEmailAttachment({
          handle: task.agentHandle,
          messageId: String(input.message_id),
          attachmentId: String(input.attachment_id),
          question: String(input.question ?? ''),
          filename: input.filename ? String(input.filename) : undefined,
          mimeType: input.mime_type ? String(input.mime_type) : undefined,
          sizeBytes: input.size_bytes ? Number(input.size_bytes) : undefined,
          chatId: task.chatId,
          taskId: task.id,
        });
        if (r.status !== 'ok' || !r.answer) return { result: `attachment read ${r.status}${r.warning ? `: ${r.warning}` : ''}` };
        return { result: r.answer };
      }
      case 'extract_contract_facts': {
        const dealId = await ensureDeal(task, String(input.address));
        const res = await extractContractFacts({
          handle: task.agentHandle,
          messageId: String(input.message_id),
          attachmentId: String(input.attachment_id),
          mimeType: input.mime_type ? String(input.mime_type) : undefined,
          sizeBytes: input.size_bytes ? Number(input.size_bytes) : undefined,
          dealId,
        });
        if (res.status !== 'ok') return { result: `extraction ${res.status}${res.warning ? `: ${res.warning}` : ''}` };
        return { result: JSON.stringify(res.facts) };
      }
      case 'get_deal_facts': {
        const r = await resolveDeal(task.agentHandle, String(input.address));
        if (r.status !== 'found' || !r.deal) return { result: r.status === 'ambiguous' ? `multiple deals match; ask which: ${r.candidates!.map(c => c.addressLine1).join(' / ')}` : 'no deal found for that address' };
        const facts = await getContractFactsForDeal(r.deal.id);
        return { result: facts.length ? JSON.stringify(facts.map(f => f.facts)) : 'no extracted facts yet for this deal' };
      }
      case 'assemble_party_map': {
        const r = await resolveDeal(task.agentHandle, String(input.address));
        const dealId = r.status === 'found' && r.deal ? r.deal.id : await ensureDeal(task, String(input.address));
        const map = await assemblePartyMap(task.agentHandle, dealId);
        if (map.status !== 'ok' || !map.parties.length) return { result: 'no parties found for that deal yet' };
        return { result: map.parties.map(p => `${p.role}: ${p.name ?? '(unknown)'} ${p.email ?? ''}`.trim()).join('\n') };
      }
      case 'recall_history': {
        const hits = await searchMessages(task.chatId, String(input.keyword ?? ''));
        if (!hits.length) return { result: 'nothing in the recent chat history matches that — it may be older than the retention window, so the honest move is to ask the user to restate it' };
        return { result: hits.map(m => {
          const when = m.at ? new Date(m.at).toISOString().slice(0, 16).replace('T', ' ') : '';
          const who = m.role === 'assistant' ? 'Maria' : 'user';
          return `[${when}] ${who}: ${m.content.slice(0, 300)}`;
        }).join('\n') };
      }
      case 'client_history': {
        const h = await clientHistory(task.agentHandle, String(input.client));
        if (h.status === 'none') return { result: 'no history found for that client' };
        return { result: JSON.stringify(h) };
      }
      case 'draft_email': {
        const d = await draftEmail(task.agentHandle, {
          draftType: String(input.draft_type) as DraftType,
          address: input.address ? String(input.address) : undefined,
          instructions: String(input.instructions),
          tone: input.tone as 'standard' | 'firm' | 'warm' | undefined,
        });
        if (d.status !== 'ok') return { result: 'draft failed' };
        return { result: `Subject: ${d.subject}\n\n${d.body}\n\n(context used: ${d.contextUsed.join(', ') || 'none'})` };
      }
      case 'contact_identify': {
        const r = await identifyInbound(task.agentHandle, String(input.phone));
        const bits = [r.name ?? 'unknown', r.email ?? '', r.company ? `company: ${r.company}` : '', r.role ? `role: ${r.role}` : ''].filter(Boolean).join(' | ');
        return { result: `${r.status}: ${bits} (${r.note})`.trim() };
      }
      case 'contact_find_email': {
        const r = await findEmailForPerson(task.agentHandle, String(input.person));
        return { result: r.found ? `email: ${r.email}${r.subject ? ` | last subj: ${r.subject}` : ''}${r.source ? ` | via ${r.source}` : ''}` : 'no email found' };
      }
      case 'list_all_deals': {
        const deals = await listDeals(task.agentHandle, { activeOnly: input.active_only === true });
        if (!deals.length) return { result: 'no deals on record yet' };
        return { result: deals.map(d =>
          `${d.address} | side: ${d.side ?? 'unknown'} | status: ${d.status}${d.closingDate ? ` | closing ${d.closingDate.slice(0, 10)}` : ''}`
        ).join('\n') };
      }
      case 'pipeline_deadline_sweep': {
        const items = await deadlineSweep(task.agentHandle, input.within_hours ? Number(input.within_hours) : 72);
        return { result: items.length ? items.map(d => `${d.dealAddress}: ${d.kind} due ${d.dueAt.slice(0, 10)}${d.label ? ` (${d.label})` : ''}`).join('\n') : 'no deadlines in that window' };
      }
      case 'pipeline_closing_week': {
        const deals = await closingThisWeek(task.agentHandle);
        return { result: deals.length ? deals.map(d => `${d.addressLine1}: closing ${d.closingDate}`).join('\n') : 'no closings this week' };
      }
      case 'pipeline_open_contingencies': {
        const items = await openContingencies(task.agentHandle);
        return { result: items.length ? items.map(i => `${i.deal.addressLine1}: ${i.deadline.kind} due ${i.deadline.dueAt.slice(0, 10)}`).join('\n') : 'no open contingencies' };
      }
      case 'pipeline_deal_status': {
        const s = await dealStatus(task.agentHandle, String(input.deal_ref));
        if (s.status === 'none') return { result: 'no deal matches that reference' };
        if (s.status === 'ambiguous') return { result: `multiple deals match: ${s.candidates!.map(c => c.addressLine1).join(' / ')}` };
        const dls = (s.openDeadlines ?? []).map(d => `${d.kind} due ${d.dueAt.slice(0, 10)}`).join(', ') || 'none';
        return { result: `${s.deal!.addressLine1} | status ${s.deal!.status} | open deadlines: ${dls}` };
      }
      case 'pipeline_weekly_check': {
        const c = await weeklySanityCheck(task.agentHandle);
        return { result: `upcoming(7d): ${c.upcoming.map(d => `${d.dealAddress} ${d.kind} ${d.dueAt.slice(0, 10)}`).join('; ') || 'none'}\nclosings: ${c.closings.map(d => `${d.addressLine1} ${d.closingDate}`).join('; ') || 'none'}\nstalled: ${c.stalled.map(d => d.addressLine1).join('; ') || 'none'}` };
      }
      case 'pipeline_stalled': {
        const deals = await stalledDeals(task.agentHandle, input.idle_days ? Number(input.idle_days) : 7);
        return { result: deals.length ? deals.map(d => d.addressLine1).join('\n') : 'nothing stalled' };
      }
      case 'schedule_followup': {
        const instruction = String(input.instruction ?? '').trim();
        if (!instruction) return { result: 'schedule_followup needs an instruction' };
        const timezone = input.timezone ? String(input.timezone) : 'America/Chicago';
        const common = {
          agentHandle: task.agentHandle,
          chatId: task.chatId,
          source: 'ops' as const,
          title: input.title ? String(input.title) : null,
          instruction,
          needsOps: input.needs_ops === true,
          opsKind: input.ops_kind ? String(input.ops_kind) : null,
          respectQuietHours: true, // system-initiated nudge, not a user-chosen time
          timezone,
        };
        let created;
        if (input.schedule_kind === 'cron') {
          const cron = String(input.cron ?? '');
          if (!cron || !isValidCron(cron, timezone)) return { result: 'invalid cron expression; not scheduled' };
          // Model-supplied dedupe_key preferred (stable across runs, e.g. address+deadline kind);
          // derived fallback so an omitted key still can't double-queue the same follow-up.
          const dedupeKey = input.dedupe_key ? String(input.dedupe_key) : deriveDedupeKey('ops', instruction, cron);
          created = await createAutomation({ ...common, scheduleKind: 'cron', cron, dedupeKey });
        } else {
          const ts = Date.parse(String(input.fire_at ?? ''));
          if (Number.isNaN(ts) || ts <= Date.now()) return { result: 'fire_at must be a future ISO timestamp; not scheduled' };
          const fireAtIso = new Date(ts).toISOString();
          const dedupeKey = input.dedupe_key ? String(input.dedupe_key) : deriveDedupeKey('ops', instruction, fireAtIso);
          created = await createAutomation({ ...common, scheduleKind: 'once', nextRunAt: fireAtIso, dedupeKey });
        }
        return { result: created ? 'follow-up scheduled' : 'could not schedule the follow-up (storage error)' };
      }
      default:
        return { result: `unknown tool ${name}` };
    }
  } catch (err) {
    if (err instanceof GmailReauthRequired) return { result: 'GMAIL_NOT_CONNECTED', needsAuth: true };
    console.error(`[ops] tool ${name} failed`, err);
    return { result: `tool ${name} error: ${(err as Error)?.message ?? 'unknown'}` };
  }
}
