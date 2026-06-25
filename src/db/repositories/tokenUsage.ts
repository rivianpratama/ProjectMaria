import { getSupabase, logDbError } from '../client.js';
import type { LlmUsage } from '../../llm/types.js';

export interface TokenUsageRow {
  handle?: string;
  chatId?: string;
  taskId?: string;
  role: string;
  label?: string;
  provider: string;
  model: string;
  usage: LlmUsage;
}

/**
 * Record one LLM call's token usage. Fire-and-forget analytics: never throws,
 * and no-ops when Supabase isn't configured (nothing reads this on the in-memory
 * path, so there's no fallback store to keep).
 */
export async function recordTokenUsage(row: TokenUsageRow): Promise<void> {
  const supabase = getSupabase();
  if (!supabase) return;
  try {
    const { error } = await supabase.from('token_usage').insert({
      handle: row.handle ?? null,
      chat_id: row.chatId ?? null,
      task_id: row.taskId ?? null,
      role: row.role,
      label: row.label ?? null,
      provider: row.provider,
      model: row.model,
      input_tokens: row.usage.inputTokens,
      output_tokens: row.usage.outputTokens,
      cache_creation_input_tokens: row.usage.cacheCreationInputTokens,
      cache_read_input_tokens: row.usage.cacheReadInputTokens,
      // total_tokens is a generated column — don't insert it.
    });
    if (error) throw error;
  } catch (error) {
    logDbError('recordTokenUsage', error);
  }
}
