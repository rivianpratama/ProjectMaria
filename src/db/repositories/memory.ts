import { randomUUID } from 'node:crypto';
import { getSupabase, logDbError } from '../client.js';
import { mem } from '../memory.js';

export interface AgentMemory {
  handle: string;
  dossierMd: string;
  prefs: Record<string, unknown>;
}

/**
 * A free-form, conversationally-learned user preference ("directive") that shapes how
 * Maria behaves across all user-facing agents. Stored in agent_memory.prefs.directives
 * (JSONB) — see buildPreferenceBlock/sanitizeDirectives in src/memory/preferences.ts for
 * how these are rendered into a prompt and guarded. Directives govern voice/behavior only;
 * they can never override safety, fidelity, scope, or identity (charter §5.2).
 */
export interface Directive {
  id: string;
  text: string;
  createdAt: number;
}

const MAX_DIRECTIVES = 40; // a sane cap so the injected block can't grow unbounded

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

/** Wipe the agent's learned dossier (e.g. on /forget me, or to clear a poisoned scope section).
 *  Preserves operational prefs like chat_id so background jobs can still reach them. */
export async function clearDossier(handle: string): Promise<void> {
  const existing = await getMemory(handle);
  const chatId = existing?.prefs?.chat_id;
  const prefs = chatId ? { chat_id: chatId } : {};
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { error } = await supabase
        .from('agent_memory')
        .upsert({ handle, dossier_md: '', prefs }, { onConflict: 'handle' });
      if (error) throw error;
      return;
    } catch (error) {
      logDbError('clearDossier', error);
    }
  }
  mem.agentMemory.set(handle, { handle, dossierMd: '', prefs });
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

/** Merge several preference keys in ONE read-modify-write (one round-trip, smaller race window). */
export async function setPreferences(handle: string, updates: Record<string, unknown>): Promise<void> {
  const existing = (await getMemory(handle)) ?? { handle, dossierMd: '', prefs: {} };
  const prefs = { ...existing.prefs, ...updates };
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { error } = await supabase
        .from('agent_memory')
        .upsert({ handle, dossier_md: existing.dossierMd, prefs }, { onConflict: 'handle' });
      if (error) throw error;
      return;
    } catch (error) {
      logDbError('setPreferences', error);
    }
  }
  mem.agentMemory.set(handle, { handle, dossierMd: existing.dossierMd, prefs });
}

// --- Directives (free-form learned preferences) ---------------------------------
// Thin wrappers over setPreference that maintain prefs.directives as an ordered list.
// Validation/sanitization of directive TEXT lives in src/memory/preferences.ts; these
// functions only persist what they're given.

export async function listDirectives(handle: string): Promise<Directive[]> {
  const m = await getMemory(handle);
  const raw = m?.prefs?.directives;
  if (!Array.isArray(raw)) return [];
  return raw.filter((d): d is Directive =>
    !!d && typeof (d as Directive).id === 'string' && typeof (d as Directive).text === 'string');
}

/** Append a directive. Returns the created row, or null if it duplicates existing text. */
export async function addDirective(handle: string, text: string): Promise<Directive | null> {
  const clean = text.trim();
  if (!clean) return null;
  const existing = await listDirectives(handle);
  if (existing.some(d => d.text.trim().toLowerCase() === clean.toLowerCase())) return null;
  const directive: Directive = { id: randomUUID(), text: clean, createdAt: Date.now() };
  const next = [...existing, directive].slice(-MAX_DIRECTIVES);
  await setPreference(handle, 'directives', next);
  return directive;
}

/** Replace the text of an existing directive by id. Returns false if not found. */
export async function updateDirective(handle: string, id: string, text: string): Promise<boolean> {
  const clean = text.trim();
  if (!clean) return false;
  const existing = await listDirectives(handle);
  const idx = existing.findIndex(d => d.id === id);
  if (idx === -1) return false;
  existing[idx] = { ...existing[idx], text: clean };
  await setPreference(handle, 'directives', existing);
  return true;
}

/** Remove a directive by id. Returns false if not found. */
export async function removeDirective(handle: string, id: string): Promise<boolean> {
  const existing = await listDirectives(handle);
  const next = existing.filter(d => d.id !== id);
  if (next.length === existing.length) return false;
  await setPreference(handle, 'directives', next);
  return true;
}
