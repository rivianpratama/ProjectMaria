// Ops agent tool definitions + dispatcher. Each handler returns a compact string
// the Opus model reads back. Gmail tools that hit a missing/expired token throw
// GmailReauthRequired, which the runTask loop converts into a needs_auth result.
import type { LlmToolDef } from '../../llm/types.js';
import type { OpsTask, TaskKind } from '../types.js';
import { lookupPropertyByAddress, formatPropertyForIMessage, dealmachineRequest, summarizeRequestResult, getDealMachineDocs } from '../../services/dealmachine.js';
import { findDealEmails } from '../../services/gmail.js';
import { extractContractFacts } from '../../services/contracts.js';
import { assemblePartyMap } from '../../services/parties.js';
import { clientHistory } from '../../services/clientHistory.js';
import { draftEmail, DraftType } from '../../services/drafting.js';
import { identifyInbound, findEmailForPerson } from '../../contacts/enrich.js';
import { GmailReauthRequired } from '../../oauth/google.js';
import { resolveDeal } from '../../pipeline/resolveDeal.js';
import { createAutomation } from '../../db/repositories/automations.js';
import { isValidCron } from '../../pipeline/cron.js';
import { createDeal, searchDealsByAddress, normalizeAddress } from '../../db/repositories/deals.js';
import { getContractFactsForDeal } from '../../db/repositories/contractFacts.js';
import {
  deadlineSweep, closingThisWeek, openContingencies, dealStatus, stalledDeals, weeklySanityCheck,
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
  search_deal_emails: {
    name: 'search_deal_emails',
    description: "Search the agent's Gmail for deal correspondence. Provide an address and/or keywords (contract, addendum, counter, inspection, lender, title, appraisal). Returns matching emails with ids and attachment ids.",
    inputSchema: { type: 'object', properties: { address: { type: 'string' }, query: { type: 'string' }, client: { type: 'string' } } },
  },
  extract_contract_facts: {
    name: 'extract_contract_facts',
    description: 'Extract structured contract facts (deadlines, price, earnest money, contingencies, inclusions, AS-IS, etc.) from a PDF attachment found via search_deal_emails. Requires message_id and attachment_id; pass the address so the facts attach to the right deal.',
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
  client_history: {
    name: 'client_history',
    description: "Summarize a client's history: prior deals, last contact date, recent threads. Provide a name or email.",
    inputSchema: { type: 'object', properties: { client: { type: 'string' } }, required: ['client'] },
  },
  draft_email: {
    name: 'draft_email',
    description: 'Draft a professional email/letter (never sends). Provide draft_type, the agent instructions, and optionally an address for deal context.',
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
    description: 'List upcoming open deadlines across all the agent\'s deals within N hours (default 72).',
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
      'Queue a proactive follow-up that Maria will send the agent LATER, unprompted, at a future time. Use this ONLY for a concrete, grounded future obligation you actually found (e.g. an inspection deadline three days out, a lender doc due friday). Never schedule speculatively.',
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

const KIND_TOOLS: Record<TaskKind, string[]> = {
  dealmachine: ['dealmachine_docs', 'dealmachine_request', 'lookup_property', 'schedule_followup'],
  contract_intel: ['search_deal_emails', 'extract_contract_facts', 'get_deal_facts', 'schedule_followup'],
  pipeline_view: ['pipeline_deadline_sweep', 'pipeline_closing_week', 'pipeline_open_contingencies', 'pipeline_deal_status', 'pipeline_weekly_check', 'pipeline_stalled', 'schedule_followup'],
  party_map: ['assemble_party_map', 'search_deal_emails'],
  contact_enrich: ['contact_identify', 'contact_find_email'],
  email_draft: ['draft_email', 'search_deal_emails', 'get_deal_facts'],
  client_history: ['client_history', 'search_deal_emails'],
  vision_escalation: [],
  general: ['schedule_followup'], // open reasoning from the Convo meta-prompt, plus follow-up scheduling
};

export function toolsForKind(kind: TaskKind): LlmToolDef[] {
  return (KIND_TOOLS[kind] ?? KIND_TOOLS.general).map(n => ALL_OPS_TOOLS[n]);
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

/** Find an existing deal for an address, or create a lightweight one so facts/parties can attach. */
async function ensureDeal(task: OpsTask, address: string): Promise<string> {
  const matches = await searchDealsByAddress(task.agentHandle, address);
  if (matches.length) return matches[0].id;
  const deal = await createDeal({
    agentHandle: task.agentHandle,
    chatId: task.chatId,
    addressLine1: address,
    addressNorm: normalizeAddress(address),
  });
  return deal.id;
}

export async function runOpsTool(name: string, input: Record<string, unknown>, task: OpsTask): Promise<ToolOutcome> {
  try {
    switch (name) {
      case 'lookup_property': {
        const res = await lookupPropertyByAddress(String(input.address));
        if (res.status === 'ok' || res.status === 'unconfirmed_fields') {
          return { result: formatPropertyForIMessage(res.property!).join('\n') + (res.warnings.length ? `\n(warnings: ${res.warnings.join('; ')})` : '') };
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
      case 'search_deal_emails': {
        const emails = await findDealEmails(task.agentHandle, {
          address: input.address ? String(input.address) : undefined,
          query: input.query ? String(input.query) : undefined,
          clientName: input.client ? String(input.client) : undefined,
        });
        if (!emails.length) return { result: 'no matching emails found' };
        return { result: emails.map(e =>
          `- id=${e.id} | ${e.date} | from: ${e.from} | subj: ${e.subject}` +
          (e.attachments.length ? `\n  attachments: ${e.attachments.map(a => `${a.filename} (id=${a.attachmentId}, ${a.mimeType}, ${a.sizeBytes}b)`).join('; ')}` : '')
        ).join('\n') };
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
        return { result: `${r.status}: ${r.name ?? 'unknown'} ${r.email ?? ''} (${r.note})`.trim() };
      }
      case 'contact_find_email': {
        const r = await findEmailForPerson(task.agentHandle, String(input.person));
        return { result: r.found ? `email: ${r.email}${r.subject ? ` | last subj: ${r.subject}` : ''}` : 'no email found' };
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
          dedupeKey: input.dedupe_key ? String(input.dedupe_key) : null,
        };
        let created;
        if (input.schedule_kind === 'cron') {
          const cron = String(input.cron ?? '');
          if (!cron || !isValidCron(cron, timezone)) return { result: 'invalid cron expression; not scheduled' };
          created = await createAutomation({ ...common, scheduleKind: 'cron', cron });
        } else {
          const ts = Date.parse(String(input.fire_at ?? ''));
          if (Number.isNaN(ts) || ts <= Date.now()) return { result: 'fire_at must be a future ISO timestamp; not scheduled' };
          created = await createAutomation({ ...common, scheduleKind: 'once', nextRunAt: new Date(ts).toISOString() });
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
