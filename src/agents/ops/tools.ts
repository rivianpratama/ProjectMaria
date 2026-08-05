// Ops agent tool definitions + dispatcher. Each handler returns a compact string
// the Opus model reads back. Gmail tools that hit a missing/expired token throw
// GmailReauthRequired, which the runTask loop converts into a needs_auth result.
import type { LlmToolDef } from '../../llm/types.js';
import type { OpsTask, TaskKind } from '../types.js';
import { lookupPropertyByAddress, formatPropertyForIMessage, dealmachineRequest, summarizeRequestResult, getDealMachineDocs } from '../../services/dealmachine.js';
import {
  searchEmails, fetchMessageById, fetchThread, getGmailDocs,
  type EmailSearchSpec, type EmailSearchResult, type DealEmail,
} from '../../services/gmail.js';
import { searchEmailIndex, emailIndexStats, type IndexedEmail } from '../../db/repositories/emails.js';
import { getMemory } from '../../db/repositories/memory.js';
import { DEFAULT_TZ, dateTimeInZone } from '../../pipeline/zonedTime.js';
import { searchMessages } from '../../db/repositories/conversations.js';
import { extractContractFacts } from '../../services/contracts.js';
import { readEmailAttachment, readChatAttachment } from '../../services/attachments.js';
import type { IncomingMedia, ExtractedMedia } from '../../webhook/types.js';
import { assemblePartyMap } from '../../services/parties.js';
import { clientHistory } from '../../services/clientHistory.js';
import { draftEmail, DraftType } from '../../services/drafting.js';
import { identifyInbound, findEmailForPerson } from '../../contacts/enrich.js';
import { GmailReauthRequired } from '../../oauth/google.js';
import { resolveDeal, resolveOrCreateDeal, resolveDealForWrite } from '../../pipeline/resolveDeal.js';
import { createAutomation, deriveDedupeKey, listAutomations, listFailedAutomations } from '../../db/repositories/automations.js';
import { isValidCron } from '../../pipeline/cron.js';
import { getContractFactsForDeal } from '../../db/repositories/contractFacts.js';
import {
  deadlineSweep, closingThisWeek, openContingencies, dealStatus, stalledDeals, weeklySanityCheck, listDeals,
  financialSummary, dealDateLedger, type FinancialSummary, type DealLedgerView,
} from '../../pipeline/queries.js';
import { describeDateVsToday, describeAgeDays, overdueDays } from '../../pipeline/dateAge.js';
import { updateDealStatus, statusAuditLine } from '../../db/repositories/deals.js';
import { reportError } from '../../diagnostics/errorLog.js';
import type { DealStatus, Automation } from '../../db/types.js';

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
    description: [
      "Search the user's Gmail (live). ALL filters AND together — put ALTERNATIVE phrasings in `queries` (up to 5 raw Gmail formulations, run in parallel, results merged and labeled per variant).",
      "Every result echoes the exact queries run with per-query hit counts, so read that header to see what actually executed. On zero hits the tool auto-broadens (drops the client clause, widens dates, loosens the address, includes spam/trash) and reports the trail — a 0 after that means those shapes truly found nothing, not that Gmail wasn't asked.",
      "Dates: pass after/before as YYYY-MM-DD (they compile timezone-correctly — NEVER hand-write after:/before: operators), or newer_than_days (0 = all time). With no date signal a default 365d window applies and is reported.",
      "Pagination: when the result says more results exist, keep calling with page_token until it says otherwise BEFORE reporting completion or absence.",
      "Raw Gmail syntax stays available in query/queries (from:, to:, subject:, \"exact phrase\", OR, -exclude, has:attachment, filename:; see gmail_docs). Results are newest-first with id, thread id, a body preview (read_email for the rest), and attachment ids (open with read_attachment).",
      "Sibling: search_inbox_local matches SUBSTRINGS over the synced local mailbox — better for partial words, fragments, and misspellings.",
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        address: { type: 'string', description: 'Street address to anchor on (St/Street-style variants handled).' },
        query: { type: 'string', description: 'Raw Gmail search clause (ANDed with the other filters).' },
        queries: { type: 'array', items: { type: 'string' }, description: 'Up to 5 ALTERNATIVE raw formulations, run in parallel and merged. Use for different keyword guesses.' },
        client: { type: 'string', description: 'Person: a name (quoted match) or an email (matches from: OR to:).' },
        from: { type: 'string', description: 'Sender (name fragment, address, or domain).' },
        to: { type: 'string', description: 'Recipient.' },
        subject: { type: 'string', description: 'Subject-line term(s).' },
        phrase: { type: 'string', description: 'Exact phrase that must appear.' },
        terms: { type: 'array', items: { type: 'string' }, description: 'Body keywords — each must appear (AND).' },
        filename: { type: 'string', description: 'Attachment name or extension (e.g. pdf, contract.pdf).' },
        has_attachment: { type: 'boolean' },
        after: { type: 'string', description: 'Only mail on/after this date, YYYY-MM-DD (user timezone — compiled correctly for you).' },
        before: { type: 'string', description: 'Only mail before this date, YYYY-MM-DD.' },
        newer_than_days: { type: 'number', description: 'Relative window in days. 0 = ALL TIME. Default 365 when no date given.' },
        include_spam_trash: { type: 'boolean', description: 'Also search spam/trash (excluded by default).' },
        max_results: { type: 'number', description: 'Matches per page (default 20, max 50).' },
        page_token: { type: 'string', description: 'Continue a previous search from where it left off.' },
      },
    },
  },
  search_inbox_local: {
    name: 'search_inbox_local',
    description: [
      "Search the LOCAL synced index of the user's mailbox (inbox, sent, archive). Unlike Gmail search this matches SUBSTRINGS anywhere — 'Maple' matches 'Maplewood', a half-remembered name still hits — and it is instant with zero quota. Best first stop for partial words, fragments, misspellings, and 'I know an email mentioned X' questions.",
      "All filters AND: text (every word must appear somewhere in subject/from/to/body), from, to, subject, after/before (YYYY-MM-DD), has_attachment. Results are newest-first; ids work with read_email / read_attachment exactly like Gmail search hits.",
      "Every result reports index coverage (message count + date span). If coverage looks thin or predates what you need, fall back to search_deal_emails (live Gmail).",
    ].join(' '),
    inputSchema: {
      type: 'object',
      properties: {
        text: { type: 'string', description: 'Free text; every whitespace-separated word must appear (substring match, any field).' },
        from: { type: 'string' },
        to: { type: 'string' },
        subject: { type: 'string' },
        after: { type: 'string', description: 'YYYY-MM-DD (user timezone).' },
        before: { type: 'string', description: 'YYYY-MM-DD.' },
        has_attachment: { type: 'boolean' },
        limit: { type: 'number', description: 'Max results (default 20, max 50).' },
      },
    },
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
  pipeline_financial_summary: {
    name: 'pipeline_financial_summary',
    description: "One-call MONEY sweep across ALL the user's deals: per-deal earnest money, contract price, and closing date read from extracted contract facts, plus computed TOTAL earnest and TOTAL contract-price lines and an explicit list of deals with no figures on file. USE THIS FIRST for any cross-deal financial question (\"total earnest across my deals\", \"earnest on each deal\", \"combined contract value\") — one call replaces enumerating then reading every deal one by one. Quote the relevant TOTAL line verbatim in your ANSWER; never recompute your own sum (an unquoted total is withheld as ungrounded). active_only defaults to true (active/under-contract/pending only).",
    inputSchema: { type: 'object', properties: { active_only: { type: 'boolean', description: 'Only active/under-contract/pending deals (default true). Pass false to include closed/dead deals.' } } },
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
  deal_date_ledger: {
    name: 'deal_date_ledger',
    description: "One deal's COMPLETE critical-date ledger: every tracked deadline (open AND completed) with days-until, each reconciled against the matching date in the extracted contract documents. Flags a MISMATCH where the tracked reminder date disagrees with the newest contract doc (a moved/amended date the calendar never caught up to), and separately lists contract dates that have NO tracked deadline at all. USE THIS for \"what are all the dates on <deal>\", a deadline audit, or to catch a stale/re-moved date — it sees more than pipeline_deal_status (open deadlines only, no contract cross-check). Read-only; dates only, never a value. Provide the deal reference (address or nickname).",
    inputSchema: { type: 'object', properties: { deal_ref: { type: 'string', description: 'Address or nickname of the deal.' } }, required: ['deal_ref'] },
  },
  list_scheduled_outreach: {
    name: 'list_scheduled_outreach',
    description: "List the proactive follow-ups/reminders Maria currently has SCHEDULED to send the user later (active + paused), soonest first — the read-back of what schedule_followup queued. Use for \"what follow-ups are set\", \"is anything scheduled for <deal>\", \"what are you about to send me\". Optional deal_ref scopes to one deal; within_days limits the horizon. Read-only enumeration — it never fires, edits, pauses, or cancels anything.",
    inputSchema: { type: 'object', properties: { deal_ref: { type: 'string', description: 'Optional: only follow-ups linked to this deal.' }, within_days: { type: 'number', description: 'Optional: only those firing within this many days.' } } },
  },
  outreach_failures: {
    name: 'outreach_failures',
    description: "List proactive follow-ups that FAILED to send or are stuck mid-retry — the reliability check that list_scheduled_outreach (active/paused queue) structurally can't show. Use to answer \"did any reminder not go out\" or to proactively surface a silent send failure. Returns each follow-up, its failure state (gave up vs retrying), last attempt date, and the error. Read-only.",
    inputSchema: { type: 'object', properties: {} },
  },
  update_deal_status: {
    name: 'update_deal_status',
    description: "Change a deal's PIPELINE STATUS (prospect | active | under_contract | pending | closed | dead) — use this ONLY when the user explicitly asked you to set or correct it (the brief will say so, e.g. \"mark 456 Oak closed\", \"that deal fell through\"). NEVER change status on your own judgement while researching. Provide deal_ref (address or nickname) and new_status; include a short reason when the user gave one (it's saved to the deal's notes). If several deals match the reference the tool returns the candidates — relay them and ask which, don't guess.",
    inputSchema: {
      type: 'object',
      properties: {
        deal_ref: { type: 'string', description: 'Address or nickname of the deal to update.' },
        new_status: { type: 'string', enum: ['prospect', 'active', 'under_contract', 'pending', 'closed', 'dead'], description: 'The pipeline status to set.' },
        reason: { type: 'string', description: "The user's stated reason for the change, if any." },
      },
      required: ['deal_ref', 'new_status'],
    },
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
  contract_intel: ['search_deal_emails', 'search_inbox_local', 'read_email', 'gmail_docs', 'read_attachment', 'extract_contract_facts', 'get_deal_facts', 'pipeline_financial_summary', 'schedule_followup'],
  pipeline_view: ['list_all_deals', 'pipeline_financial_summary', 'pipeline_deadline_sweep', 'pipeline_closing_week', 'pipeline_open_contingencies', 'pipeline_deal_status', 'deal_date_ledger', 'pipeline_weekly_check', 'pipeline_stalled', 'list_scheduled_outreach', 'outreach_failures', 'update_deal_status', 'schedule_followup'],
  party_map: ['assemble_party_map', 'search_deal_emails', 'search_inbox_local', 'read_email', 'gmail_docs'],
  contact_enrich: ['contact_identify', 'contact_find_email', 'search_deal_emails', 'search_inbox_local', 'read_email', 'gmail_docs', 'dealmachine_docs', 'dealmachine_request'],
  email_draft: ['draft_email', 'search_deal_emails', 'search_inbox_local', 'read_email', 'get_deal_facts'],
  client_history: ['client_history', 'search_deal_emails', 'search_inbox_local', 'read_email', 'gmail_docs', 'recall_history'],
  // MM-only kind: a media_read task never enters the Ops loop (it runs runMmTask). The entry exists
  // only because Record<TaskKind, …> is total.
  media_read: [],
  // Reflexion-only kind: a memory_update task never enters the Ops loop either (it runs
  // runReflexion, silent). Total-Record placeholder, same as media_read.
  memory_update: [],
  general: Object.keys(ALL_OPS_TOOLS), // full union — see note above
};

/** Canonical flatten order for a task's chat attachments — the <chat_attachments> manifest in the
 *  task prompt and the `attachment` index arg of read_chat_attachment MUST agree, so both go through
 *  this. Order mirrors MM's buildMediaContent: images → video → audio → docs. Exported for tests. */
export function flattenChatMedia(media?: IncomingMedia): Array<{ item: ExtractedMedia; noun: string }> {
  if (!media) return [];
  return [
    ...media.images.map(item => ({ item, noun: 'photo/image' })),
    ...media.video.map(item => ({ item, noun: 'video' })),
    ...media.audio.map(item => ({ item, noun: 'voice memo/audio' })),
    ...media.docs.map(item => ({ item, noun: 'document' })),
  ];
}

// Deliberately NOT in ALL_OPS_TOOLS: `general` takes the full union (Object.keys above), and this
// tool must exist only when the task actually carries chat media — toolsForKind appends it then,
// for EVERY kind, so a contract_intel or dealmachine run grounded in a texted file can open it too.
export const CHAT_ATTACHMENT_TOOL: LlmToolDef = {
  name: 'read_chat_attachment',
  description:
    'OPEN and read a file the user texted in this chat — the <chat_attachments> manifest in your task ' +
    'prompt lists them, numbered. PDFs, photos/images, Office files (converted to text), text files, ' +
    'even audio/video. Pass the attachment number from the manifest and a question saying what to find, ' +
    'or "summarize this document". Use it whenever the answer lives INSIDE the file; when a ' +
    '<media_analysis> block already covers the question, answer from that and re-open the file only for ' +
    'detail beyond it. If the read fails (expired link, too large, did not come through), the tool says ' +
    'so — relay that honestly in your ANSWER and ask the user to resend the file. Chat files only; ' +
    'email attachments still go through read_attachment with a message_id.',
  inputSchema: {
    type: 'object',
    properties: {
      attachment: { type: 'number', description: 'The attachment number from the <chat_attachments> manifest (1-based). Omit when only one file is listed.' },
      question: { type: 'string', description: 'What to find or answer from the file, or "summarize this document".' },
    },
    required: ['question'],
  },
};

export function toolsForKind(kind: TaskKind, opts: { chatMediaCount?: number } = {}): LlmToolDef[] {
  const base = (KIND_TOOLS[kind] ?? KIND_TOOLS.general).map(n => ALL_OPS_TOOLS[n]);
  return (opts.chatMediaCount ?? 0) > 0 ? [...base, CHAT_ATTACHMENT_TOOL] : base;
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

/** Coerce a model-supplied string-array arg (providers sometimes JSON-stringify arrays). */
function asStringArray(v: unknown): string[] | undefined {
  if (v == null) return undefined;
  if (Array.isArray(v)) {
    const out = v.map(x => String(x).trim()).filter(Boolean);
    return out.length ? out : undefined;
  }
  if (typeof v === 'string') {
    const t = v.trim();
    if (!t) return undefined;
    try {
      const parsed = JSON.parse(t);
      if (Array.isArray(parsed)) {
        const out = parsed.map(x => String(x).trim()).filter(Boolean);
        return out.length ? out : undefined;
      }
    } catch { /* not JSON — treat as a single entry */ }
    return [t];
  }
  return undefined;
}

/** Optional-string coercion: empty/nullish → undefined. */
function optStr(v: unknown): string | undefined {
  if (v == null) return undefined;
  const s = String(v).trim();
  return s ? s : undefined;
}

// ── search result rendering (exported for tests) ────────────────────────────

function emailHitLine(e: DealEmail): string {
  const preview = e.bodyText.replace(/\s+/g, ' ').trim().slice(0, 400);
  return `- id=${e.id} | thread=${e.threadId} | ${e.date} | from: ${e.from} | subj: ${e.subject}` +
    (preview ? `\n  body: ${preview}${e.bodyText.length > 400 ? ' …[read_email for the rest]' : ''}` : '') +
    (e.attachments.length ? `\n  attachments: ${e.attachments.map(a => `${a.filename} (id=${a.attachmentId}, ${a.mimeType}, ${a.sizeBytes}b)`).join('; ')}` : '');
}

const trimQ = (q: string) => (q.length > 220 ? `${q.slice(0, 220)}…` : q);

/** Render a live Gmail search outcome: effective queries + counts first, then the hits. */
export function renderGmailSearch(res: EmailSearchResult): string {
  const head: string[] = [];
  for (const v of res.perVariant) head.push(`searched [${v.label}]: ${trimQ(v.q)} → ${v.count} hit(s)`);
  if (res.defaultWindowApplied) {
    head.push(`(default window ${res.defaultWindowApplied} was applied — pass newer_than_days: 0 or after/before to change it)`);
  }
  if (res.usedLadder) {
    head.push(`primary queries found nothing — auto-broadened [${res.usedLadder.label}]: ${trimQ(res.usedLadder.q)} → ${res.usedLadder.count} hit(s); results below are from that broader net, verify they match the ask`);
  } else if (res.ladderTrail.length) {
    head.push(`auto-broadening also found nothing (tried: ${res.ladderTrail.map(l => l.label).join(', ')})`);
  }

  if (!res.emails.length) {
    return [
      'no matching emails found.',
      ...head,
      'next moves: different keywords in `queries` (sender domain, doc type, subject words), search_inbox_local (substring matching over the synced mailbox), newer_than_days: 0 for all time.',
      'IMPORTANT: "not found by these queries" is NOT "does not exist" — try materially different formulations before concluding absence, and list what you searched in the answer.',
    ].join('\n');
  }

  const tail: string[] = [];
  if (res.unhydrated > 0) tail.push(`(+${res.unhydrated} more match(es) listed but not shown — narrow the query, or continue with page_token)`);
  if (res.nextPageToken) tail.push(`MORE RESULTS EXIST — pass page_token: "${res.nextPageToken}" to continue. Do this before reporting completion or absence.`);
  return [...head, `${res.emails.length} result(s), newest first:`, ...res.emails.map(emailHitLine), ...tail].join('\n');
}

/** Render a local-index search outcome, always leading with coverage so staleness is visible. */
export function renderLocalSearch(hits: IndexedEmail[], stats: { count: number; oldestMs: number | null; newestMs: number | null }): string {
  const span = stats.count && stats.oldestMs && stats.newestMs
    ? `${new Date(stats.oldestMs).toISOString().slice(0, 10)} → ${new Date(stats.newestMs).toISOString().slice(0, 10)}`
    : 'empty';
  const coverage = `local index coverage: ${stats.count} message(s), ${span}`;
  if (!stats.count) {
    return `${coverage}\nthe index has not been backfilled yet for this account — use search_deal_emails (live Gmail) instead.`;
  }
  if (!hits.length) {
    return `${coverage}\nno local matches. Substring matching already applied — try fewer/shorter terms, or search_deal_emails (live Gmail) in case the mail predates the index.`;
  }
  const lines = hits.map(e => {
    const preview = (e.bodyText || e.snippet).replace(/\s+/g, ' ').trim().slice(0, 300);
    return `- id=${e.id} | thread=${e.threadId} | ${new Date(e.internalDate).toISOString()} | from: ${e.from} | subj: ${e.subject}` +
      (preview ? `\n  body: ${preview}…[read_email for the rest]` : '') +
      (e.attachments.length ? `\n  attachments: ${e.attachments.map(a => `${a.filename} (id=${a.attachmentId}, ${a.mimeType}, ${a.sizeBytes}b)`).join('; ')}` : '');
  });
  return [coverage, `${hits.length} result(s), newest first:`, ...lines].join('\n');
}

// Whole-dollar money for tool output. Grounding matches $5,000 == 5000, so the exact rendering
// doesn't affect grounding — but a clean "$5,000" reads back well and re-voices cleanly.
const money = (n: number): string => `$${Math.round(n).toLocaleString('en-US')}`;
const MAX_GAP_LIST = 20; // cap the "no earnest on file" address list so 100-deal books don't bloat the corpus

/**
 * Render the cross-deal financial sweep. Every dollar figure is `$`-prefixed and the TOTAL line is
 * spelled out verbatim so the fidelity Layer-1 currency check grounds the model's quoted total
 * (a total the model computes on its own would not appear in any tool corpus). Exported for tests.
 */
export function renderFinancialSummary(s: FinancialSummary, nowMs: number = Date.now(), tz?: string): string {
  const scope = s.activeOnly
    ? 'active/under-contract/pending only — pass active_only:false for all'
    : 'all deals, any status';
  if (!s.lines.length) return `no deals on record${s.activeOnly ? ' with an active status' : ''} yet`;

  const lines: string[] = [`${s.lines.length} deal(s) surveyed (${scope}):`];
  for (const l of s.lines) {
    const bits = [`- ${l.address}`, `status: ${l.status}`];
    if (l.earnest != null) bits.push(`earnest: ${money(l.earnest)}${l.earnestDocKind ? ` (${l.earnestDocKind})` : ''}`);
    else bits.push('no earnest money on file');
    if (l.price != null) bits.push(`price: ${money(l.price)}`);
    if (l.closingDate) {
      const rel = describeDateVsToday(l.closingDate, nowMs, tz);
      bits.push(`closing ${l.closingDate.slice(0, 10)}${rel ? ` (${rel})` : ''}`);
    }
    lines.push(bits.join(' | '));
    if (l.earnestConflicts.length) {
      lines.push(`  CONFLICT: another extracted document shows earnest ${l.earnestConflicts.map(money).join(', ')} — verify which document is operative`);
    }
  }

  lines.push(`TOTAL earnest money on file across ${s.dealsWithEarnest} deal(s): ${money(s.totalEarnest)}`);
  if (s.dealsWithPrice > 0) {
    lines.push(`TOTAL contract price on file across ${s.dealsWithPrice} deal(s): ${money(s.totalPrice)}`);
  }
  if (s.dealsWithoutEarnest > 0) {
    const gaps = s.lines.filter(l => l.earnest == null).map(l => l.address);
    const shown = gaps.slice(0, MAX_GAP_LIST).join(', ');
    const more = gaps.length > MAX_GAP_LIST ? `, +${gaps.length - MAX_GAP_LIST} more` : '';
    lines.push(`No earnest money on file for ${s.dealsWithoutEarnest} deal(s): ${shown}${more}`);
  }
  lines.push('NOTE: figures come from extracted contract documents; deal status reflects the deal record and can lag real events. Quote the relevant TOTAL line(s) above verbatim in your ANSWER and name the deals with nothing on file — never recompute a different sum, it will be withheld as ungrounded.');
  return lines.join('\n');
}

/**
 * Render one deal's critical-date ledger. Every date is emitted from a real deadline/contract row so
 * the fidelity date check grounds it; a MISMATCH is a compare of two stored dates, never a guess.
 * Exported for tests.
 */
export function renderDealLedger(v: DealLedgerView, nowMs: number = Date.now(), tz?: string): string {
  if (v.status === 'none') return 'no deal matches that reference';
  if (v.status === 'ambiguous') return `multiple deals match: ${(v.candidates ?? []).map(c => c.addressLine1).join(' / ')} — ask the user which one`;
  const deal = v.deal!;
  const rows = v.rows ?? [];
  const opClose = deal.closingDate ?? v.operativeClosing ?? null;
  const relClose = describeDateVsToday(opClose, nowMs, tz);
  const head = `${deal.addressLine1} | status ${deal.status}${opClose ? ` | closing ${opClose.slice(0, 10)}${relClose ? ` (${relClose})` : ''}` : ''}`;

  const lines: string[] = [head];
  if (!rows.length) {
    lines.push('no critical dates are tracked for this deal yet');
  } else {
    lines.push(`Critical dates (${rows.length} tracked, earliest first):`);
    for (const r of rows) {
      const rel = describeDateVsToday(r.dueAt, nowMs, tz);
      const done = r.completed ? ' — completed' : '';
      const contract = r.contractDate ? ` [contract doc: ${r.contractDate}]` : '';
      const flag = r.mismatch
        ? ' ⚠ MISMATCH: the tracked reminder date disagrees with the newest contract document — verify which is current; a reminder may be armed on a stale date'
        : '';
      lines.push(`- ${r.kind}: due ${r.dueAt.slice(0, 10)}${rel ? ` (${rel})` : ''}${r.label ? ` — ${r.label}` : ''}${done}${contract}${flag}`);
    }
  }
  if (v.untracked && v.untracked.length) {
    lines.push('Contract dates with NO tracked deadline (stated in the file, nothing is reminding you):');
    for (const u of v.untracked) {
      const rel = describeDateVsToday(u.date, nowMs, tz);
      lines.push(`- ${u.kind}: ${u.date}${rel ? ` (${rel})` : ''} — from a contract document, not on the deadline calendar`);
    }
  }
  lines.push("NOTE: dates are the deal's tracked deadlines reconciled against its extracted contract documents. Quote them verbatim; a MISMATCH or an untracked contract date is a real discrepancy to flag, never a value to compute.");
  return lines.join('\n');
}

/** Render the scheduled proactive-outreach queue (list_scheduled_outreach). Exported for tests. */
export function renderScheduledOutreach(rows: Automation[], nowMs: number = Date.now(), tz?: string): string {
  if (!rows.length) return 'no proactive follow-ups are scheduled right now';
  const lines: string[] = [`${rows.length} scheduled follow-up(s), soonest first:`];
  for (const a of rows) {
    const when = a.scheduleKind === 'cron'
      ? `recurring (cron ${a.cron ?? '?'}, ${a.timezone})`
      : (() => { const rel = describeDateVsToday(a.nextRunAt, nowMs, tz); return `once on ${a.nextRunAt.slice(0, 10)}${rel ? ` (${rel})` : ''}`; })();
    const title = (a.title || a.instruction).slice(0, 90);
    const paused = a.status === 'paused' ? ' [PAUSED]' : '';
    const fired = a.runCount > 0 ? ` | fired ${a.runCount}x` : '';
    lines.push(`- ${title}${paused} | ${when}${fired}`);
  }
  lines.push('NOTE: these are the proactive messages Maria is set to send. Read-only — reporting them does not change, pause, or cancel any of them.');
  return lines.join('\n');
}

/** Render failed/stuck proactive outreach (outreach_failures). Exported for tests. */
export function renderOutreachFailures(rows: Automation[]): string {
  if (!rows.length) return 'no failed or stuck follow-ups — every scheduled outreach is healthy';
  const lines: string[] = [`${rows.length} follow-up(s) that failed to send or are stuck retrying:`];
  for (const a of rows) {
    const title = (a.title || a.instruction).slice(0, 90);
    const state = a.status === 'failed' ? 'GAVE UP (failed)' : `retrying (${a.attempts} failed attempt(s))`;
    const last = a.lastRunAt ? `, last tried ${a.lastRunAt.slice(0, 10)}` : '';
    const err = a.lastError ? ` — ${a.lastError.slice(0, 160)}` : '';
    lines.push(`- ${title} | ${state}${last}${err}`);
  }
  lines.push('NOTE: these proactive sends did NOT reach the user. Surface them so they know; read-only — actually resending or rescheduling is a separate action.');
  return lines.join('\n');
}

/** Resolve the user's IANA timezone for date compilation (falls back to the app default). */
export async function userTz(handle: string): Promise<string> {
  try {
    const m = await getMemory(handle);
    return (m?.prefs?.agent_tz as string | undefined) || DEFAULT_TZ;
  } catch {
    return DEFAULT_TZ;
  }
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
        const nRaw = input.newer_than_days;
        const n = nRaw === undefined || nRaw === null || nRaw === '' ? undefined : Number(nRaw);
        const spec: EmailSearchSpec = {
          address: optStr(input.address),
          query: optStr(input.query),
          queries: asStringArray(input.queries),
          client: optStr(input.client),
          from: optStr(input.from),
          to: optStr(input.to),
          subject: optStr(input.subject),
          phrase: optStr(input.phrase),
          terms: asStringArray(input.terms),
          filename: optStr(input.filename),
          hasAttachment: input.has_attachment === true,
          after: optStr(input.after),
          before: optStr(input.before),
          newerThanDays: n !== undefined && Number.isFinite(n) ? Math.max(0, n) : undefined,
          includeSpamTrash: input.include_spam_trash === true,
          maxResults: input.max_results ? Math.min(Math.max(Number(input.max_results), 1), 50) : undefined,
          pageToken: optStr(input.page_token),
          timezone: await userTz(task.agentHandle),
        };
        const res = await searchEmails(task.agentHandle, spec);
        return { result: renderGmailSearch(res) };
      }
      case 'search_inbox_local': {
        const tz = await userTz(task.agentHandle);
        const after = optStr(input.after);
        const before = optStr(input.before);
        const afterMs = after ? dateTimeInZone(after.replace(/\//g, '-'), { hour: 0 }, tz) : NaN;
        const beforeMs = before ? dateTimeInZone(before.replace(/\//g, '-'), { hour: 0 }, tz) : NaN;
        const [hits, stats] = await Promise.all([
          searchEmailIndex(task.agentHandle, {
            text: optStr(input.text),
            from: optStr(input.from),
            to: optStr(input.to),
            subject: optStr(input.subject),
            afterMs: Number.isNaN(afterMs) ? undefined : afterMs,
            beforeMs: Number.isNaN(beforeMs) ? undefined : beforeMs,
            hasAttachment: input.has_attachment === true,
            limit: input.limit ? Math.min(Math.max(Number(input.limit), 1), 50) : undefined,
          }),
          emailIndexStats(task.agentHandle),
        ]);
        return { result: renderLocalSearch(hits, stats) };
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
      case 'read_chat_attachment': {
        const flat = flattenChatMedia(task.media);
        if (!flat.length) {
          return { result: 'no chat attachments are on this task — the user did not text a file with this request. If the answer depends on one, say so in the ANSWER and ask them to send it.' };
        }
        const idx = Math.trunc(Number(input.attachment ?? 1));
        const chosen = flat[idx - 1];
        if (!chosen) return { result: `no attachment #${idx} — the manifest lists ${flat.length} file(s), numbered from 1` };
        const r = await readChatAttachment({
          media: chosen.item,
          question: String(input.question ?? ''),
          handle: task.agentHandle,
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
          chatId: task.chatId,
          taskId: task.id,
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
          chatId: task.chatId,
          taskId: task.id,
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
        const now = Date.now();
        const tz = await userTz(task.agentHandle);
        return { result: deals.map(d => {
          const bits = [d.address, `side: ${d.side ?? 'unknown'}`, `status: ${d.status}`];
          if (d.closingDate) {
            const rel = describeDateVsToday(d.closingDate, now, tz);
            bits.push(`closing ${d.closingDate.slice(0, 10)}${rel ? ` (${rel})` : ''}`);
          }
          const age = describeAgeDays(d.lastActivity, now);
          if (age) bits.push(`last activity ${age}`);
          return bits.join(' | ');
        }).join('\n') };
      }
      case 'pipeline_financial_summary': {
        const [s, tz] = await Promise.all([
          financialSummary(task.agentHandle, { activeOnly: input.active_only !== false }),
          userTz(task.agentHandle),
        ]);
        return { result: renderFinancialSummary(s, Date.now(), tz) };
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
        if (!items.length) return { result: 'no open contingencies' };
        const now = Date.now();
        return { result: items.map(i => {
          const od = overdueDays(i.deadline.dueAt, now);
          return `${i.deal.addressLine1}: ${i.deadline.kind} due ${i.deadline.dueAt.slice(0, 10)}${od ? ` (OVERDUE by ${od}d)` : ''}`;
        }).join('\n') };
      }
      case 'pipeline_deal_status': {
        const s = await dealStatus(task.agentHandle, String(input.deal_ref));
        if (s.status === 'none') return { result: 'no deal matches that reference' };
        if (s.status === 'ambiguous') return { result: `multiple deals match: ${s.candidates!.map(c => c.addressLine1).join(' / ')}` };
        const now = Date.now();
        const tz = await userTz(task.agentHandle);
        const deal = s.deal!;
        const dls = (s.openDeadlines ?? []).map(d => {
          const od = overdueDays(d.dueAt, now);
          return `${d.kind} due ${d.dueAt.slice(0, 10)}${od ? ` (OVERDUE by ${od}d)` : ''}`;
        }).join(', ') || 'none';
        const rel = describeDateVsToday(deal.closingDate, now, tz);
        const closing = deal.closingDate ? ` | closing ${deal.closingDate.slice(0, 10)}${rel ? ` (${rel})` : ''}` : '';
        const age = describeAgeDays(deal.lastGmailActivityAt, now);
        const activity = age ? ` | last activity ${age}` : '';
        return { result: `${deal.addressLine1} | status ${deal.status}${closing}${activity} | open deadlines: ${dls}` };
      }
      case 'pipeline_weekly_check': {
        const c = await weeklySanityCheck(task.agentHandle);
        return { result: `upcoming(7d): ${c.upcoming.map(d => `${d.dealAddress} ${d.kind} ${d.dueAt.slice(0, 10)}`).join('; ') || 'none'}\nclosings: ${c.closings.map(d => `${d.addressLine1} ${d.closingDate}`).join('; ') || 'none'}\nstalled: ${c.stalled.map(d => d.addressLine1).join('; ') || 'none'}` };
      }
      case 'pipeline_stalled': {
        const idleDays = input.idle_days ? Number(input.idle_days) : 7;
        const deals = await stalledDeals(task.agentHandle, idleDays);
        if (!deals.length) return { result: `nothing stalled (no active deal idle over ${idleDays}d)` };
        const now = Date.now();
        const tz = await userTz(task.agentHandle);
        const rows = deals.map(d => {
          const age = describeAgeDays(d.lastGmailActivityAt, now) ?? 'no email activity on record';
          const rel = describeDateVsToday(d.closingDate, now, tz);
          const closing = d.closingDate ? ` | closing ${d.closingDate.slice(0, 10)}${rel ? ` (${rel})` : ''}` : '';
          return `${d.addressLine1} | status ${d.status} | last activity ${age}${closing}`;
        });
        return { result: `${rows.join('\n')}\n(threshold: idle > ${idleDays}d)` };
      }
      case 'deal_date_ledger': {
        const [v, tz] = await Promise.all([
          dealDateLedger(task.agentHandle, String(input.deal_ref ?? '')),
          userTz(task.agentHandle),
        ]);
        return { result: renderDealLedger(v, Date.now(), tz) };
      }
      case 'list_scheduled_outreach': {
        // reflexion rows are the silent internal curator — never surfaced to the user.
        let rows = (await listAutomations(task.agentHandle)).filter(a => a.source !== 'reflexion');
        if (input.deal_ref) {
          const r = await resolveDeal(task.agentHandle, String(input.deal_ref));
          rows = r.status === 'found' && r.deal ? rows.filter(a => a.dealId === r.deal!.id) : [];
        }
        if (input.within_days != null && input.within_days !== '') {
          const horizon = Date.now() + Math.max(0, Number(input.within_days)) * 86_400_000;
          rows = rows.filter(a => Date.parse(a.nextRunAt) <= horizon);
        }
        const tz = await userTz(task.agentHandle);
        return { result: renderScheduledOutreach(rows, Date.now(), tz) };
      }
      case 'outreach_failures': {
        const rows = await listFailedAutomations(task.agentHandle);
        return { result: renderOutreachFailures(rows) };
      }
      case 'update_deal_status': {
        const ref = String(input.deal_ref ?? '').trim();
        const newStatus = String(input.new_status ?? '').trim() as DealStatus;
        const VALID: DealStatus[] = ['prospect', 'active', 'under_contract', 'pending', 'closed', 'dead'];
        if (!ref) return { result: 'update_deal_status needs a deal_ref (address or nickname)' };
        if (!VALID.includes(newStatus)) return { result: `"${input.new_status}" is not a valid status — use one of: ${VALID.join(', ')}` };
        // STRICT write-path resolve (agent-scoped): the fuzzy read resolver would flip the WRONG deal
        // when the named address is absent but an existing one shares a token ("999 Oak" → "456 Oak",
        // "the Maple St place" → the only "Elm St" deal). resolveDealForWrite requires a real name-token
        // + street-number match; ambiguity returns the candidates rather than guessing.
        const r = await resolveDealForWrite(task.agentHandle, ref);
        if (r.status === 'ambiguous') return { result: `multiple deals match "${ref}"; ask the user which one before changing status: ${r.candidates!.map(c => c.addressLine1).join(' / ')}` };
        if (r.status !== 'found' || !r.deal) return { result: `no deal found for "${ref}"` };
        const deal = r.deal;
        if (deal.status === newStatus) return { result: `${deal.addressLine1} is already ${newStatus} — no change made.` };
        const reason = String(input.reason ?? '').trim();
        // Locked, audited status write: serialized per deal so a concurrent Reflexion flip can't clobber
        // the notes, and the audit line records the prior status + who/why for reversibility.
        const prev = await updateDealStatus(deal.id, newStatus, p => statusAuditLine(p, newStatus, 'user', reason));
        if (prev == null) return { result: `${deal.addressLine1} could not be updated (it may have just been removed).` };
        return { result: `${deal.addressLine1} status updated: ${prev} → ${newStatus}.` };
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
    // The error string goes back to the MODEL, which usually routes around it — so a route that is
    // failing every call is invisible from the outside. Reported per failure; the sink folds repeats
    // of the same tool+message into one counted row, so a wedged integration costs ~1 row/minute.
    reportError({
      source: 'ops', category: 'tool_failure', severity: 'warn', err,
      detail: { tool: name }, chatId: task.chatId, handle: task.agentHandle, taskId: task.id,
    });
    return { result: `tool ${name} error: ${(err as Error)?.message ?? 'unknown'}` };
  }
}
