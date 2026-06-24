import { randomUUID } from 'node:crypto';
import { getSupabase, logDbError } from '../client.js';
import { mem } from '../memory.js';
import type { Reminder, NewReminder } from '../types.js';

function rowToReminder(r: any): Reminder {
  return {
    id: r.id,
    dealId: r.deal_id ?? null,
    deadlineId: r.deadline_id ?? null,
    agentHandle: r.agent_handle,
    chatId: r.chat_id ?? null,
    fireAt: r.fire_at,
    windowHours: r.window_hours ?? 48,
    status: r.status,
    message: r.message ?? null,
    alertedAt: r.alerted_at ?? null,
    attempts: r.attempts ?? 0,
    dedupeKey: r.dedupe_key ?? null,
  };
}

/** Create a reminder unless one with the same dedupeKey already exists. */
export async function ensureReminder(r: NewReminder): Promise<Reminder | null> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      if (r.dedupeKey) {
        const { data: existing } = await supabase.from('reminders').select('*')
          .eq('dedupe_key', r.dedupeKey).maybeSingle();
        if (existing) return rowToReminder(existing);
      }
      const { data, error } = await supabase.from('reminders').insert({
        deal_id: r.dealId ?? null, deadline_id: r.deadlineId ?? null,
        agent_handle: r.agentHandle, chat_id: r.chatId ?? null,
        fire_at: r.fireAt, window_hours: r.windowHours ?? 48,
        message: r.message ?? null, dedupe_key: r.dedupeKey ?? null,
      }).select().single();
      if (error) throw error;
      return rowToReminder(data);
    } catch (error) {
      logDbError('ensureReminder', error);
    }
  }
  if (r.dedupeKey) {
    const dup = [...mem.reminders.values()].find(x => x.dedupeKey === r.dedupeKey);
    if (dup) return dup;
  }
  const reminder: Reminder = {
    id: randomUUID(), dealId: r.dealId ?? null, deadlineId: r.deadlineId ?? null,
    agentHandle: r.agentHandle, chatId: r.chatId ?? null, fireAt: r.fireAt,
    windowHours: r.windowHours ?? 48, status: 'pending', message: r.message ?? null,
    alertedAt: null, attempts: 0, dedupeKey: r.dedupeKey ?? null,
  };
  mem.reminders.set(reminder.id, reminder);
  return reminder;
}

/**
 * Atomically claim due reminders (status pending, fire_at <= now). On Supabase
 * this uses the claim_due_reminders RPC (FOR UPDATE SKIP LOCKED). The claimed
 * rows are flipped to 'sent' optimistically; the sweeper sets alerted_at on a
 * successful send and marks failed ones back to pending for retry.
 */
export async function claimDueReminders(limit: number): Promise<Reminder[]> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase.rpc('claim_due_reminders', { p_limit: limit });
      if (error) throw error;
      return (data ?? []).map(rowToReminder);
    } catch (error) {
      logDbError('claimDueReminders', error);
    }
  }
  const now = Date.now();
  const due = [...mem.reminders.values()]
    .filter(r => r.status === 'pending' && !r.alertedAt && Date.parse(r.fireAt) <= now)
    .sort((a, b) => a.fireAt.localeCompare(b.fireAt))
    .slice(0, limit);
  for (const r of due) mem.reminders.set(r.id, { ...r, status: 'sent', attempts: r.attempts + 1 });
  return due.map(r => ({ ...r, status: 'sent', attempts: r.attempts + 1 }));
}

export async function markReminderAlerted(id: string): Promise<void> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { error } = await supabase.from('reminders')
        .update({ status: 'sent', alerted_at: new Date().toISOString() }).eq('id', id);
      if (error) throw error;
      return;
    } catch (error) {
      logDbError('markReminderAlerted', error);
    }
  }
  const r = mem.reminders.get(id);
  if (r) mem.reminders.set(id, { ...r, status: 'sent', alertedAt: new Date().toISOString() });
}

export async function markReminderFailed(id: string, errMsg: string): Promise<void> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      // Return to pending so the next sweep retries.
      const { error } = await supabase.from('reminders')
        .update({ status: 'pending', last_error: errMsg.slice(0, 500) }).eq('id', id);
      if (error) throw error;
      return;
    } catch (error) {
      logDbError('markReminderFailed', error);
    }
  }
  const r = mem.reminders.get(id);
  if (r) mem.reminders.set(id, { ...r, status: 'pending' });
}
