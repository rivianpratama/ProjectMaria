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

/** Shared row → record mapper so single- and bulk-read paths stay identical. */
function rowToContractFacts(r: any): ContractFactsRecord {
  return {
    id: r.id, dealId: r.deal_id, sourceMessageId: r.source_message_id ?? undefined,
    sourceAttachmentId: r.source_attachment_id ?? undefined, facts: r.facts ?? {},
    extractedAt: Date.parse(r.extracted_at),
  };
}

export async function getContractFactsForDeal(dealId: string): Promise<ContractFactsRecord[]> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase.from('contract_facts').select('*').eq('deal_id', dealId);
      if (error) throw error;
      return (data ?? []).map(rowToContractFacts);
    } catch (error) {
      logDbError('getContractFactsForDeal', error);
    }
  }
  return [...mem.contractFacts.values()].filter(f => f.dealId === dealId);
}

/**
 * Bulk read for a cross-deal sweep (pipeline_financial_summary): every deal's facts in one query,
 * newest-extraction-first so callers can pick the operative value per field without a second sort.
 * A deal with multiple extracted documents keeps all its rows — the caller reduces them.
 */
export async function getContractFactsForDeals(dealIds: string[]): Promise<ContractFactsRecord[]> {
  if (!dealIds.length) return []; // an empty `.in()` list is a malformed PostgREST filter
  const supabase = getSupabase();
  if (supabase) {
    try {
      // supabase-js caps a single request at 1000 rows, so page fully — a large book (many deals ×
      // several extracted documents each) would otherwise silently drop the globally-oldest rows,
      // and those are the purchase agreements that carry earnest, undercounting the sweep total.
      const out: ContractFactsRecord[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase.from('contract_facts').select('*')
          .in('deal_id', dealIds).order('extracted_at', { ascending: false }).range(from, from + 999);
        if (error) throw error;
        out.push(...(data ?? []).map(rowToContractFacts));
        if (!data || data.length < 1000) return out;
      }
    } catch (error) {
      logDbError('getContractFactsForDeals', error);
    }
  }
  const ids = new Set(dealIds);
  return [...mem.contractFacts.values()]
    .filter(f => ids.has(f.dealId))
    .sort((a, b) => b.extractedAt - a.extractedAt);
}
