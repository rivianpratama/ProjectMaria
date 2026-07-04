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
  // Which attempt this is for the same underlying ask. 1 = first look; 2+ = a re-run after the
  // agent answered a steering question. Drives the composer's two-strike miss behavior (first
  // miss = invisible re-aim; second miss = soft "couldn't find it" + an adjacent offer).
  attempt?: number;
  // Convo's confidence_level (0–100) on the TURN that launched this task — how sure it was of what
  // the user meant when it delegated. In-flight only, never persisted (the score fluctuates turn by
  // turn, so no memory tier could hold it truthfully). The composer reads it to decide whether to
  // weave a light "i read that as X — say the word if you meant another" caveat into the answer.
  originConfidence?: number;
  // The exact holding line Convo just sent the agent ("pulling that up, one sec"). The composer
  // continues straight from it so the follow-up reads as one seamless thread, not a fresh reply.
  holdingText?: string;
  // Canonical stored timestamp (epoch ms) of that holding line, from addMessage's return value.
  // Single-clock with the conversation it's compared against — the composer uses it to find
  // messages the user sent WHILE Ops ran, so the late reply can nod to them.
  holdingAt?: number;
  // Force the grounding backstop ON regardless of kind (the routing gate sets this so a data
  // question it pushes into the open-reasoning 'general' kind still can't ship an ungrounded fact).
  forceGrounding?: boolean;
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

/**
 * Persisted between turns (on the agent's prefs) when a look came back thin and Maria asked a
 * steering question instead of admitting it. The agent's next message is treated as the answer
 * to that question, so Convo re-delegates a refined task with attempt+1. TTL-bounded; cleared
 * once the follow-up lands or the second look resolves it.
 */
export interface PendingClarification {
  request: string;          // the original underlying ask that came back thin
  kind: TaskKind;
  metaPrompt?: string;
  attempt: number;          // the attempt number that just missed (1 = the first look)
  at: number;               // when this was stored (ms epoch), for the TTL
}
