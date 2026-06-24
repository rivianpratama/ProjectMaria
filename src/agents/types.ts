// Orchestration contract shared by the Convo (front-line) and Ops (back-line) agents.

export type TaskKind =
  | 'dealmachine'        // DealMachine property/people/owner/comps/contact intel (Gmail-free)
  | 'contract_intel'     // S1 Gmail/PDF contract facts
  | 'pipeline_view'      // S5 cross-deal deadlines / status / stalled
  | 'party_map'          // S6 parties on a deal
  | 'contact_enrich'     // S3 identify a contact
  | 'email_draft'        // S7 draft a message
  | 'client_history'     // S8 prior deals / last contact / timeline
  | 'vision_escalation'  // S4 hard photo read escalated to Opus
  | 'general';           // arbitrary substantive reasoning, driven by a meta-prompt (no tools)

export interface OpsTask {
  id: string;
  chatId: string;
  agentHandle: string;
  kind: TaskKind;
  request: string;          // the user's underlying ask, verbatim or distilled
  metaPrompt?: string;      // Convo-authored instruction for Ops (what's needed + relevant context)
  addressHint?: string;
  dealHint?: string;
  imageUrls?: string[];
  replyToMessageId?: string; // inbound message that triggered this task; the follow-up threads back to it
  createdAt: number;
}

export type OpsStatus = 'ok' | 'not_found' | 'needs_auth' | 'rate_limited' | 'error';

export interface OpsResult {
  taskId: string;
  kind: TaskKind;
  status: OpsStatus;
  summary: string;          // accurate plain text; Convo re-voices this
  data?: Record<string, unknown>;
  authUrl?: string;         // set when status === 'needs_auth'
}
