import type { LlmToolDef } from '../../llm/types.js';

export const REACTION_TOOL: LlmToolDef = {
  name: 'send_reaction',
  description: "React to the user's message with a tapback or any emoji. Text responses are preferred; reactions are supplementary.",
  inputSchema: {
    type: 'object',
    properties: {
      type: { type: 'string', enum: ['love', 'like', 'dislike', 'laugh', 'emphasize', 'question', 'custom'] },
      emoji: { type: 'string', description: 'Required when type is "custom".' },
    },
    required: ['type'],
  },
};

export const EFFECT_TOOL: LlmToolDef = {
  name: 'send_effect',
  description: 'Add an iMessage effect to your text. ONLY when explicitly asked. You must also write text.',
  inputSchema: {
    type: 'object',
    properties: {
      effect_type: { type: 'string', enum: ['screen', 'bubble'] },
      effect: { type: 'string', enum: ['confetti', 'fireworks', 'lasers', 'sparkles', 'celebration', 'hearts', 'love', 'balloons', 'happy_birthday', 'echo', 'spotlight', 'slam', 'loud', 'gentle', 'invisible_ink'] },
    },
    required: ['effect_type', 'effect'],
  },
};

export const REMEMBER_USER_TOOL: LlmToolDef = {
  name: 'remember_user',
  description: "Save NEW info about the agent (their name, brokerage, preferences). Only for genuinely new info. You MUST also write a text response.",
  inputSchema: {
    type: 'object',
    properties: {
      handle: { type: 'string', description: 'Whose info this is; omit to use the current sender.' },
      name: { type: 'string' },
      fact: { type: 'string' },
    },
  },
};

export const DELEGATE_TO_OPS_TOOL: LlmToolDef = {
  name: 'delegate_to_ops',
  description: [
    'Hand a task to the Ops engine for deep work. Use this whenever the answer needs Gmail, DealMachine, or cross-deal data.',
    'You will NOT get the answer this turn — so you MUST also write a short, warm holding text now (e.g. "on it, pulling that up 👍").',
    'Do NOT use for quick math, terminology/definitions, simple photo reads, onboarding, or chit-chat — answer those yourself.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        enum: ['property_lookup', 'contract_intel', 'pipeline_view', 'party_map', 'contact_enrich', 'email_draft', 'client_history', 'vision_escalation'],
        description: 'property_lookup=DealMachine specs; contract_intel=contract/PDF facts from Gmail; pipeline_view=deadlines/status across deals; party_map=who is on a deal; contact_enrich=identify a number/person; email_draft=write a message; client_history=past deals/contact; vision_escalation=hard/safety photo read.',
      },
      request: { type: 'string', description: "The agent's underlying ask, distilled." },
      address: { type: 'string', description: 'Property address if one was mentioned.' },
      deal_ref: { type: 'string', description: 'Deal nickname/reference if mentioned (e.g. "the Johnson deal").' },
    },
    required: ['kind', 'request'],
  },
};

export const REQUEST_GMAIL_ACCESS_TOOL: LlmToolDef = {
  name: 'request_gmail_access',
  description: "Start Gmail connection. Use during onboarding, or whenever a request needs their email and Gmail is not yet connected. Generates a tappable consent link. You MUST also write a short text telling them to tap it. Do NOT use if already connected.",
  inputSchema: {
    type: 'object',
    properties: { reason: { type: 'string', description: 'Why access is needed, shown to the user.' } },
  },
};

export const RENAME_CHAT_TOOL: LlmToolDef = {
  name: 'rename_group_chat',
  description: 'Rename the group chat. Only when explicitly asked. Also send a text response.',
  inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
};

export const REMOVE_MEMBER_TOOL: LlmToolDef = {
  name: 'remove_member',
  description: 'Remove a member from the group chat. Only when explicitly asked. Also send a text response.',
  inputSchema: { type: 'object', properties: { handle: { type: 'string' } }, required: ['handle'] },
};
