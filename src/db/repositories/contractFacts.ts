import { randomUUID } from 'node:crypto';
import { getSupabase, logDbError } from '../client.js';
import { mem } from '../memory.js';

export interface ContractFactsRecord {
  id: string;
  dealId: string;
  sourceMessageId?: string;
  sourceAttachmentId?: string;
  facts: Record<string, unknown>;
  extractedAt: number;
}

export async function saveContractFacts(
  dealId: string,
  facts: Record<string, unknown>,
  source?: { messageId?: string; attachmentId?: string },
): Promise<void> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { error } = await supabase.from('contract_facts').upsert({
        deal_id: dealId,
        source_message_id: source?.messageId ?? null,
        source_attachment_id: source?.attachmentId ?? null,
        facts,
      }, { onConflict: 'deal_id,source_message_id,source_attachment_id' });
      if (error) throw error;
      return;
    } catch (error) {
      logDbError('saveContractFacts', error);
    }
  }
  const id = randomUUID();
  mem.contractFacts.set(id, {
    id, dealId, sourceMessageId: source?.messageId, sourceAttachmentId: source?.attachmentId,
    facts, extractedAt: Date.now(),
  });
}

/** True if facts were already extracted+stored for this exact (message, attachment) source — the
 *  dedup guard so ingestion never re-pays an Opus extraction for mail it already indexed. */
export async function contractFactsExistForSource(messageId: string, attachmentId: string): Promise<boolean> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase.from('contract_facts')
        .select('id').eq('source_message_id', messageId).eq('source_attachment_id', attachmentId).limit(1);
      if (error) throw error;
      return (data ?? []).length > 0;
    } catch (error) {
      logDbError('contractFactsExistForSource', error);
    }
  }
  return [...mem.contractFacts.values()].some(f => f.sourceMessageId === messageId && f.sourceAttachmentId === attachmentId);
}

export async function getContractFactsForDeal(dealId: string): Promise<ContractFactsRecord[]> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase.from('contract_facts').select('*').eq('deal_id', dealId);
      if (error) throw error;
      return (data ?? []).map((r: any) => ({
        id: r.id, dealId: r.deal_id, sourceMessageId: r.source_message_id ?? undefined,
        sourceAttachmentId: r.source_attachment_id ?? undefined, facts: r.facts ?? {},
        extractedAt: Date.parse(r.extracted_at),
      }));
    } catch (error) {
      logDbError('getContractFactsForDeal', error);
    }
  }
  return [...mem.contractFacts.values()].filter(f => f.dealId === dealId);
}
