// Communication drafting (inventory bucket 7). Returns draft TEXT only — never sends.
// Tone is ~30% more formal than the chat persona; the draft is one block.
import { callLLM } from '../llm/callLLM.js';
import { resolveDeal } from '../pipeline/resolveDeal.js';
import { getContractFactsForDeal } from '../db/repositories/contractFacts.js';
import { getPartiesForDeal } from '../db/repositories/contacts.js';

export type DraftType =
  | 'repair_response' | 'counter_cover' | 'client_update' | 'agent_follow_up'
  | 'lender_chase' | 'offer_cover_letter' | 'client_explanation' | 'termination_notice';

const TYPE_GUIDANCE: Record<DraftType, string> = {
  repair_response: 'Respond to a buyer repair request. Concede/decline the specific items in the instructions. Professional, non-defensive.',
  counter_cover: 'Short cover note accompanying a counter-offer. Keep the buyer warm while holding the new price/terms.',
  client_update: 'A client-facing status update. Clear, reassuring, plain language. Summarize where the deal stands and next steps.',
  agent_follow_up: 'A polite but firm follow-up to an unresponsive agent on the other side.',
  lender_chase: 'A firm but professional nudge to a lender about an overdue item (e.g. commitment letter).',
  offer_cover_letter: 'A buyer-advocate cover letter to the seller/listing agent humanizing the buyer and the offer.',
  client_explanation: 'A plain-English explanation of a contract concept for a client to read. Consumer-level language.',
  termination_notice: 'A formal notice of termination invoking the relevant contingency. Reference earnest-money preservation. Add: have your broker/attorney review.',
};

export interface DraftResult {
  status: 'ok' | 'error';
  subject: string;
  body: string;
  contextUsed: string[];
}

export async function draftEmail(handle: string, args: {
  draftType: DraftType;
  address?: string;
  instructions: string;
  tone?: 'standard' | 'firm' | 'warm';
  // Bills the draft against the delegating task's budget and makes the ledger row attributable
  // (untraced ops-role rows were the July 24 forensics blind spot).
  chatId?: string;
  taskId?: string;
}): Promise<DraftResult> {
  const contextUsed: string[] = [];
  let contextBlock = '';

  if (args.address) {
    const res = await resolveDeal(handle, args.address);
    if (res.status === 'found' && res.deal) {
      contextUsed.push(`deal ${res.deal.addressLine1}`);
      const [facts, parties] = await Promise.all([
        getContractFactsForDeal(res.deal.id),
        getPartiesForDeal(res.deal.id),
      ]);
      if (facts.length) { contextBlock += `\nContract facts: ${JSON.stringify(facts[0].facts).slice(0, 1500)}`; contextUsed.push('contract facts'); }
      if (parties.length) { contextBlock += `\nParties: ${parties.map(p => `${p.partyRole}: ${p.name ?? p.email}`).join(', ')}`; contextUsed.push('party map'); }
    }
  }

  const system = `You are drafting professional real-estate correspondence for a licensed agent.
Tone: professional, about 30% more formal than a casual text — proper capitalization, full sentences, no abbreviations, signature-ready. ${args.tone ? `Lean ${args.tone}.` : ''}
${TYPE_GUIDANCE[args.draftType]}
Return the draft as: first line "Subject: <subject>", then a blank line, then the body. Do not add commentary before or after.`;

  try {
    const res = await callLLM({
      role: 'ops',
      system,
      messages: [{ role: 'user', content: `Instructions from the user: ${args.instructions}${contextBlock ? `\n\nDeal context:${contextBlock}` : ''}` }],
      trace: { handle, chatId: args.chatId, taskId: args.taskId, label: 'ops:draft_email' },
    });
    const text = res.text ?? '';
    const subjMatch = text.match(/^Subject:\s*(.+)$/im);
    const subject = subjMatch ? subjMatch[1].trim() : '(no subject)';
    const body = text.replace(/^Subject:\s*.+$/im, '').trim();
    return { status: 'ok', subject, body, contextUsed };
  } catch (err) {
    console.error('[drafting] failed', err);
    return { status: 'error', subject: '', body: '', contextUsed };
  }
}
