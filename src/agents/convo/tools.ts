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
    'Hand a task to the Ops engine (a deliberate, powerful model with web search) for deep work. Use whenever the answer needs DealMachine property/people data, the agent\'s Gmail, cross-deal data, current market data, or investor analytics (ARV, cap rate, rental yield, wholesale math, CMAs),',
    'OR when a request is substantive enough that careful reasoning would help (use kind "general" for investor/market/business reasoning and anything else with no specific tool).',
    'You will NOT get the answer this turn, so you MUST also write a short, warm holding text now. Make it SPECIFIC to what you are about to look up and word it differently each time, like a person would, e.g. "pulling the comps on 412 Maple now", "lemme check your inbox for that contract", "running those cap-rate numbers, one sec", "looking into who owns it 👍". Do NOT reuse the same canned phrase every time.',
    'Do NOT use for quick math, terminology/definitions, simple photo reads, onboarding, or casual chit-chat. Answer those yourself, like a person would.',
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        enum: ['dealmachine', 'contract_intel', 'pipeline_view', 'party_map', 'contact_enrich', 'email_draft', 'client_history', 'vision_escalation', 'general'],
        description: 'dealmachine=property specs/owner/value/comps + people/owner contact info from public property data via DealMachine (Gmail-free), and property-data-driven investor numbers; contract_intel=contract/PDF facts from THEIR Gmail; pipeline_view=deadlines/status across deals; party_map=who is on one of THEIR deals (from their email); contact_enrich=identify a number/person from the agent\'s OWN contacts/Gmail; email_draft=write a message; client_history=past deals/contact from their records; vision_escalation=hard/safety photo read; general=investor analytics / market / business reasoning or any substantive request with no specific tool (Ops reasons + web-searches from your meta_prompt).',
      },
      request: { type: 'string', description: "The agent's underlying ask, distilled." },
      meta_prompt: {
        type: 'string',
        description: "Write a clear instruction to Ops, in your own words, as if briefing a sharp colleague: what the agent actually needs, any relevant context you know about them or the deal, and what a great answer looks like. This is how Ops handles anything, so be specific and human, not a template.",
      },
      address: { type: 'string', description: 'Property address if one was mentioned.' },
      deal_ref: { type: 'string', description: 'Deal nickname/reference if mentioned (e.g. "the Johnson deal").' },
    },
    required: ['kind', 'request'],
  },
};

export const SET_PREFERENCE_TOOL: LlmToolDef = {
  name: 'set_preference',
  description: "Record a durable preference or onboarding fact about the agent. Use for things like declining Gmail (key 'gmail_declined', value true), their commission split, brokerage, market area, preferred lender/title, or communication style. Persisted and remembered across conversations. You usually also write a normal text reply.",
  inputSchema: {
    type: 'object',
    properties: {
      key: { type: 'string', description: "e.g. gmail_declined, commission_split, brokerage, market_area, preferred_lender, preferred_title, comms_style" },
      value: { description: 'The value (string, number, or boolean).' },
    },
    required: ['key', 'value'],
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
