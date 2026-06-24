import { getSupabase, logDbError } from '../client.js';
import { mem } from '../memory.js';
import type { StoredMessage } from '../types.js';

export type { StoredMessage } from '../types.js';

// Conversation history retention. Bumped from the original 1h to 24h so that
// deal-relevant facts have a wider window to be extracted into the relational
// tables before the chat context is pruned.
const RETENTION_MS = 24 * 60 * 60 * 1000;
const MAX_MESSAGES = 20;

export async function getConversation(chatId: string): Promise<StoredMessage[]> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const cutoff = new Date(Date.now() - RETENTION_MS).toISOString();
      const { data, error } = await supabase
        .from('messages')
        .select('role, content, handle')
        .eq('chat_id', chatId)
        .gt('created_at', cutoff)
        .order('created_at', { ascending: false })
        .limit(MAX_MESSAGES);
      if (error) throw error;
      return (data ?? [])
        .reverse()
        .map(r => ({ role: r.role, content: r.content, ...(r.handle ? { handle: r.handle } : {}) }));
    } catch (error) {
      logDbError('getConversation', error);
    }
  }
  return memGet(chatId);
}

export async function addMessage(
  chatId: string,
  role: 'user' | 'assistant',
  content: string,
  handle?: string,
): Promise<void> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const now = new Date().toISOString();
      const expires = new Date(Date.now() + RETENTION_MS).toISOString();
      const { error: chatErr } = await supabase
        .from('chats')
        .upsert({ chat_id: chatId, last_active: now, expires_at: expires }, { onConflict: 'chat_id' });
      if (chatErr) throw chatErr;
      const { error: msgErr } = await supabase
        .from('messages')
        .insert({ chat_id: chatId, role, content, handle: handle ?? null });
      if (msgErr) throw msgErr;
      return;
    } catch (error) {
      logDbError('addMessage', error);
    }
  }
  memAdd(chatId, role, content, handle);
}

export async function clearConversation(chatId: string): Promise<void> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      // ON DELETE CASCADE removes the messages.
      const { error } = await supabase.from('chats').delete().eq('chat_id', chatId);
      if (error) throw error;
      return;
    } catch (error) {
      logDbError('clearConversation', error);
    }
  }
  mem.messages.delete(chatId);
}

export async function clearAllConversations(): Promise<void> {
  mem.messages.clear();
  console.log('[conversation] clearAllConversations: in-memory store cleared (DynamoDB TTL no longer applies)');
}

// --- in-memory implementations -------------------------------------------
function memGet(chatId: string): StoredMessage[] {
  const cutoff = Date.now() - RETENTION_MS;
  const all = (mem.messages.get(chatId) ?? []).filter(m => m.at > cutoff);
  return all.slice(-MAX_MESSAGES).map(m => m.content);
}

function memAdd(chatId: string, role: 'user' | 'assistant', content: string, handle?: string): void {
  const list = mem.messages.get(chatId) ?? [];
  const msg: StoredMessage = { role, content };
  if (handle) msg.handle = handle;
  list.push({ content: msg, at: Date.now() });
  mem.messages.set(chatId, list.slice(-MAX_MESSAGES));
}
