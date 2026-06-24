// Domain types for the Supabase data layer. Repositories map snake_case DB
// columns <-> these camelCase shapes at the boundary.

export interface StoredMessage {
  role: 'user' | 'assistant';
  content: string;
  handle?: string; // sender handle (group chats)
}

export interface UserProfile {
  handle: string;
  name: string | null;
  facts: string[];
  firstSeen: number; // epoch seconds (preserved for backwards-compat)
  lastSeen: number;  // epoch seconds
}

export type DealStatus = 'prospect' | 'active' | 'under_contract' | 'pending' | 'closed' | 'dead';
export type DealSide = 'buy' | 'list' | 'dual';

export type ContactRole =
  | 'buyer' | 'seller' | 'buyer_agent' | 'listing_agent' | 'lender' | 'title'
  | 'escrow' | 'inspector' | 'appraiser' | 'attorney' | 'hoa' | 'other';

export type DeadlineKind =
  | 'inspection' | 'financing' | 'appraisal' | 'earnest_money' | 'closing'
  | 'possession' | 'rent_back' | 'contingency_removal' | 'addendum'
  | 'hoa_docs' | 'title_review' | 'option' | 'other';

export type ReminderStatus = 'pending' | 'sent' | 'dismissed' | 'failed';
export type WorkflowKind = 'onboarding' | 'gmail_oauth' | 'deal_intake' | 'other';
export type WorkflowStatus = 'pending' | 'in_progress' | 'blocked' | 'done' | 'cancelled';

export interface Deal {
  id: string;
  agentHandle: string;
  chatId: string | null;
  addressLine1: string;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  addressNorm: string;
  nickname: string | null;
  side: DealSide | null;
  status: DealStatus;
  listPrice: number | null;
  contractPrice: number | null;
  earnestAmount: number | null;
  closingDate: string | null; // ISO date
  lastGmailActivityAt: string | null;
  propertyId: string | null;
  contractFacts: Record<string, unknown>;
  notes: string | null;
}

export interface NewDeal {
  agentHandle: string;
  chatId?: string | null;
  addressLine1: string;
  city?: string | null;
  state?: string | null;
  postalCode?: string | null;
  addressNorm: string;
  nickname?: string | null;
  side?: DealSide | null;
  status?: DealStatus;
}

export interface Property {
  id: string;
  dealmachineId: string | null;
  addressNorm: string | null;
  beds: number | null;
  baths: number | null;
  sqft: number | null;
  lotSqft: number | null;
  yearBuilt: number | null;
  specs: Record<string, unknown>;
  fetchedAt: string | null;
}

export interface Contact {
  id: string;
  agentHandle: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  phoneNorm: string | null;
  company: string | null;
  role: ContactRole | null;
  firstSeen: string;
  lastSeen: string;
}

export interface NewContact {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  company?: string | null;
  role?: ContactRole | null;
}

export interface Deadline {
  id: string;
  dealId: string;
  kind: DeadlineKind;
  dueAt: string; // ISO
  isAllDay: boolean;
  label: string | null;
  completed: boolean;
  source: string | null;
  sourceRef: string | null;
}

export interface NewDeadline {
  kind: DeadlineKind;
  dueAt: string;
  isAllDay?: boolean;
  label?: string | null;
  source?: string | null;
  sourceRef?: string | null;
}

export interface DeadlineWithDeal extends Deadline {
  dealAddress: string;
  dealNickname: string | null;
  agentHandle: string;
  chatId: string | null;
}

export interface Reminder {
  id: string;
  dealId: string | null;
  deadlineId: string | null;
  agentHandle: string;
  chatId: string | null;
  fireAt: string; // ISO
  windowHours: number;
  status: ReminderStatus;
  message: string | null;
  alertedAt: string | null;
  attempts: number;
  dedupeKey: string | null;
}

export interface NewReminder {
  dealId?: string | null;
  deadlineId?: string | null;
  agentHandle: string;
  chatId?: string | null;
  fireAt: string;
  windowHours?: number;
  message?: string | null;
  dedupeKey?: string | null;
}

export interface GmailToken {
  handle: string;
  refreshTokenEnc: Buffer;
  accessTokenEnc: Buffer | null;
  accessTokenExpiry: string | null;
  scope: string;
  googleEmail: string | null;
  revoked: boolean;
}

export interface GmailTokenInput {
  refreshTokenEnc: Buffer;
  accessTokenEnc?: Buffer | null;
  accessTokenExpiry?: string | null;
  scope: string;
  googleEmail?: string | null;
}

export interface OAuthState {
  state: string;
  handle: string;
  chatId: string;
  deferredTask: Record<string, unknown> | null;
  expiresAt: string;
  consumedAt: string | null;
}

export interface Workflow {
  id: string;
  agentHandle: string;
  chatId: string | null;
  kind: WorkflowKind;
  status: WorkflowStatus;
  dealId: string | null;
  state: Record<string, unknown>;
}
