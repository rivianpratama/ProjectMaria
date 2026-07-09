import type { LlmToolDef } from '../../llm/types.js';
import type { TaskKind } from '../types.js';

// MM's ONE tool: hand a research sub-task to Ops and get back a grounded ANSWER/SOURCE/FLAGS summary.
// Ops runs its full read-only toolset (Gmail/deal file/public property records/web) under a bounded
// deadline INSIDE MM's loop — MM reads the file, Ops fetches the facts the file points at, MM folds
// them into one summary. Deliberately excludes 'media_read' (that's MM itself) and 'email_draft'
// (MM reads media, it doesn't compose outbound mail).
const CONSULT_OPS_KINDS: readonly TaskKind[] = [
  'dealmachine', 'contract_intel', 'pipeline_view', 'party_map', 'contact_enrich', 'client_history', 'general',
];

/** Coerce a model-written kind against the valid consult set; anything else falls to 'general'
 *  (the full read-only toolset) rather than poisoning the sub-task with a bogus TaskKind. */
export function coerceConsultKind(raw: string): TaskKind {
  return (CONSULT_OPS_KINDS as readonly string[]).includes(raw) ? (raw as TaskKind) : 'general';
}

export const CONSULT_OPS_TOOL: LlmToolDef = {
  name: 'consult_ops',
  description:
    "Run ONE bounded research task against the user's real data — their Gmail / deal file, public " +
    'property records, their contacts, the web — and get back a grounded ANSWER/SOURCE/FLAGS summary. ' +
    'Use it when the FILE references something you need real facts for: a contract photo whose deal ' +
    "you should pull the saved facts on; a property photo with an address you should pull the record " +
    "for. Treat the returned summary as ground truth and carry its caveats. One or two consults at " +
    'most — you are reading a file, not running an investigation.',
  inputSchema: {
    type: 'object',
    properties: {
      kind: {
        type: 'string',
        enum: [...CONSULT_OPS_KINDS],
        description:
          'dealmachine=property specs/owner/lot/sale-history + owner contact info from public property data; ' +
          'contract_intel=contract/PDF facts from THEIR Gmail; pipeline_view=deadlines/status across deals; ' +
          'party_map=who is on one of THEIR deals; contact_enrich=identify a number/person from their own ' +
          'contacts/Gmail; client_history=past deals/contact from their records; general=anything else or ' +
          'a mix of sources (their meta-instruction drives the full toolset).',
      },
      request: { type: 'string', description: 'The underlying question to research, distilled from the file + the front-line brief.' },
      meta_prompt: { type: 'string', description: 'Brief the researcher like a sharp colleague: what to find, the context you read off the file (which deal, which address), what a good answer looks like.' },
      address: { type: 'string', description: 'A street address read off the file, if any.' },
      deal_ref: { type: 'string', description: "A deal/property name the file points at, if any." },
    },
    required: ['kind', 'request'],
  },
};
