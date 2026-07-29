import { getSupabase, logDbError } from '../client.js';
import { mem } from '../memory.js';

// How long a sent bubble stays resolvable for a reply (matches the migration's 7-day expiry;
// also bounds the in-memory fallback).
const TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** Remember a bubble Maria just sent, keyed by its Linq message_id. Fire-and-forget; never throws. */
export async function recordSentBubble(chatId: string, messageId: string, content: string): Promise<void> {
  if (!messageId || !content) return;
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { error } = await supabase
        .from('sent_messages')
        .upsert({ message_id: messageId, chat_id: chatId, content }, { onConflict: 'message_id' });
      if (error) throw error;
      return;
    } catch (error) {
      logDbError('recordSentBubble', error);
    }
  }
  mem.sentMessages.set(messageId, { chatId, content, at: Date.now() });
}

/**
 * Resolve an inbound reply_to.message_id back to the bubble text Maria sent, or null if
 * unknown/expired. Scoped to the chat the reply arrived in: a message_id from another chat
 * (id collision, forged webhook body) must never inject that chat's text into this prompt.
 */
export async function lookupSentBubble(messageId: string, chatId: string): Promise<string | null> {
  if (!messageId || !chatId) return null;
  const supabase = getSupabase();
  if (supabase) {
    try {
      const cutoff = new Date(Date.now() - TTL_MS).toISOString();
      const { data, error } = await supabase
        .from('sent_messages')
        .select('content')
        .eq('message_id', messageId)
        .eq('chat_id', chatId)
        .gt('created_at', cutoff)
        .maybeSingle();
      if (error) throw error;
      return data?.content ?? null;
    } catch (error) {
      logDbError('lookupSentBubble', error);
    }
  }
  const hit = mem.sentMessages.get(messageId);
  if (hit && hit.chatId === chatId && Date.now() - hit.at <= TTL_MS) return hit.content;
  return null;
}
