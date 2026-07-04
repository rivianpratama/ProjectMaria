import { randomUUID } from 'node:crypto';
import { getSupabase, logDbError } from '../client.js';
import { mem } from '../memory.js';
import type { Deadline, NewDeadline, DeadlineWithDeal } from '../types.js';

function rowToDeadline(r: any): Deadline {
  return {
    id: r.id,
    dealId: r.deal_id,
    kind: r.kind,
    dueAt: r.due_at,
    isAllDay: r.is_all_day ?? true,
    label: r.label ?? null,
    completed: r.completed ?? false,
    source: r.source ?? null,
    sourceRef: r.source_ref ?? null,
  };
}

export interface UpsertDeadlineResult {
  deadline: Deadline;
  /** The row's prior due date if it already existed — lets callers detect a MOVED deadline
   *  (an amended contract) and reschedule its reminder. Null on the first insert. */
  previousDueAt: string | null;
}

/**
 * Upsert a deal's deadline keyed on (deal_id, kind) — a deal's inspection/financing/closing/etc.
 * is singular, so the same logical deadline keeps a STABLE id across re-promotions. That stability
 * is load-bearing: promoteDeadlines derives the 48h-reminder dedupe key from `deadline.id`, so a
 * fresh id every call (the old plain-INSERT behavior) minted a NEW reminder for the same deadline
 * each time a second contract document re-stated it — the duplicate-reminder burst. The
 * uq_deadlines_deal_kind unique index (migration 0007) is the race backstop; the read-then-write
 * below works with or without it (and self-heals a lost insert race).
 * `completed` is intentionally never touched on update: re-indexing an old email must not resurrect
 * a deadline the user already marked done.
 */
export async function upsertDeadline(dealId: string, d: NewDeadline): Promise<UpsertDeadlineResult> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const patch = {
        due_at: d.dueAt, is_all_day: d.isAllDay ?? true, label: d.label ?? null,
        source: d.source ?? null, source_ref: d.sourceRef ?? null,
      };
      const { data: existing } = await supabase.from('deadlines').select('id, due_at')
        .eq('deal_id', dealId).eq('kind', d.kind).maybeSingle();
      if (existing) {
        const { data, error } = await supabase.from('deadlines').update(patch).eq('id', existing.id).select().single();
        if (error) throw error;
        return { deadline: rowToDeadline(data), previousDueAt: existing.due_at };
      }
      const ins = await supabase.from('deadlines').insert({ deal_id: dealId, kind: d.kind, ...patch }).select().single();
      if (!ins.error) return { deadline: rowToDeadline(ins.data), previousDueAt: null };
      // Lost the insert race (a concurrent promotion created the row first, tripping the unique
      // index): re-read the now-present row and update it instead of duplicating.
      const { data: raced } = await supabase.from('deadlines').select('id, due_at')
        .eq('deal_id', dealId).eq('kind', d.kind).maybeSingle();
      if (raced) {
        const { data, error } = await supabase.from('deadlines').update(patch).eq('id', raced.id).select().single();
        if (error) throw error;
        return { deadline: rowToDeadline(data), previousDueAt: raced.due_at };
      }
      throw ins.error;
    } catch (error) {
      logDbError('upsertDeadline', error);
    }
  }
  // In-memory (no Supabase / tests / dev): mirror the (deal_id, kind) idempotency so memory mode
  // doesn't keep minting duplicate deadlines (and therefore duplicate reminders).
  const existing = [...mem.deadlines.values()].find(x => x.dealId === dealId && x.kind === d.kind);
  if (existing) {
    const updated: Deadline = {
      ...existing, dueAt: d.dueAt, isAllDay: d.isAllDay ?? existing.isAllDay,
      label: d.label ?? existing.label, source: d.source ?? existing.source, sourceRef: d.sourceRef ?? existing.sourceRef,
    };
    mem.deadlines.set(existing.id, updated);
    return { deadline: updated, previousDueAt: existing.dueAt };
  }
  const deadline: Deadline = {
    id: randomUUID(), dealId, kind: d.kind, dueAt: d.dueAt,
    isAllDay: d.isAllDay ?? true, label: d.label ?? null, completed: false,
    source: d.source ?? null, sourceRef: d.sourceRef ?? null,
  };
  mem.deadlines.set(deadline.id, deadline);
  return { deadline, previousDueAt: null };
}

export async function getDeadlinesForDeal(dealId: string): Promise<Deadline[]> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase.from('deadlines').select('*')
        .eq('deal_id', dealId).order('due_at', { ascending: true });
      if (error) throw error;
      return (data ?? []).map(rowToDeadline);
    } catch (error) {
      logDbError('getDeadlinesForDeal', error);
    }
  }
  return [...mem.deadlines.values()].filter(d => d.dealId === dealId).sort((a, b) => a.dueAt.localeCompare(b.dueAt));
}

/** Cross-deal sweep: open deadlines for an agent within the next `withinHours`. */
export async function sweepUpcomingDeadlines(agentHandle: string, withinHours: number): Promise<DeadlineWithDeal[]> {
  const horizon = new Date(Date.now() + withinHours * 3600_000).toISOString();
  const now = new Date().toISOString();
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase.from('deadlines')
        .select('*, deals!inner(address_line1, nickname, agent_handle, chat_id)')
        .eq('completed', false)
        .eq('deals.agent_handle', agentHandle)
        .gte('due_at', now)
        .lte('due_at', horizon)
        .order('due_at', { ascending: true });
      if (error) throw error;
      return (data ?? []).map((r: any) => ({
        ...rowToDeadline(r),
        dealAddress: r.deals.address_line1,
        dealNickname: r.deals.nickname ?? null,
        agentHandle: r.deals.agent_handle,
        chatId: r.deals.chat_id ?? null,
      }));
    } catch (error) {
      logDbError('sweepUpcomingDeadlines', error);
    }
  }
  // memory
  const out: DeadlineWithDeal[] = [];
  for (const d of mem.deadlines.values()) {
    if (d.completed) continue;
    if (d.dueAt < now || d.dueAt > horizon) continue;
    const deal = mem.deals.get(d.dealId);
    if (!deal || deal.agentHandle !== agentHandle) continue;
    out.push({ ...d, dealAddress: deal.addressLine1, dealNickname: deal.nickname, agentHandle: deal.agentHandle, chatId: deal.chatId });
  }
  return out.sort((a, b) => a.dueAt.localeCompare(b.dueAt));
}

export async function completeDeadline(id: string): Promise<void> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { error } = await supabase.from('deadlines')
        .update({ completed: true, completed_at: new Date().toISOString() }).eq('id', id);
      if (error) throw error;
      return;
    } catch (error) {
      logDbError('completeDeadline', error);
    }
  }
  const d = mem.deadlines.get(id);
  if (d) mem.deadlines.set(id, { ...d, completed: true });
}
