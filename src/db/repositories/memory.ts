import { getSupabase, logDbError } from '../client.js';
import { mem } from '../memory.js';

export interface AgentMemory {
  handle: string;
  dossierMd: string;
  prefs: Record<string, unknown>;
}

export async function getMemory(handle: string): Promise<AgentMemory | null> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase
        .from('agent_memory')
        .select('handle, dossier_md, prefs')
        .eq('handle', handle)
        .maybeSingle();
      if (error) throw error;
      if (!data) return null;
      return { handle: data.handle, dossierMd: data.dossier_md ?? '', prefs: data.prefs ?? {} };
    } catch (error) {
      logDbError('getMemory', error);
    }
  }
  return mem.agentMemory.get(handle) ?? null;
}

export async function saveDossier(handle: string, dossierMd: string): Promise<void> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { error } = await supabase
        .from('agent_memory')
        .upsert({ handle, dossier_md: dossierMd }, { onConflict: 'handle' });
      if (error) throw error;
      return;
    } catch (error) {
      logDbError('saveDossier', error);
    }
  }
  const existing = mem.agentMemory.get(handle);
  mem.agentMemory.set(handle, { handle, dossierMd, prefs: existing?.prefs ?? {} });
}

export async function getPreference<T = unknown>(handle: string, key: string): Promise<T | undefined> {
  const m = await getMemory(handle);
  return m?.prefs[key] as T | undefined;
}

/** Record the agent's primary chat so background jobs (sweeper/poller) can reach them. */
export async function ensureChatId(handle: string, chatId: string): Promise<void> {
  const m = await getMemory(handle);
  if (m?.prefs?.chat_id === chatId) return;
  await setPreference(handle, 'chat_id', chatId);
}

export async function setPreference(handle: string, key: string, value: unknown): Promise<void> {
  const existing = (await getMemory(handle)) ?? { handle, dossierMd: '', prefs: {} };
  const prefs = { ...existing.prefs, [key]: value };
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { error } = await supabase
        .from('agent_memory')
        .upsert({ handle, dossier_md: existing.dossierMd, prefs }, { onConflict: 'handle' });
      if (error) throw error;
      return;
    } catch (error) {
      logDbError('setPreference', error);
    }
  }
  mem.agentMemory.set(handle, { handle, dossierMd: existing.dossierMd, prefs });
}
