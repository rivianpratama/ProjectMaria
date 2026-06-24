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

export async function upsertDeadline(dealId: string, d: NewDeadline): Promise<Deadline> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase.from('deadlines').insert({
        deal_id: dealId, kind: d.kind, due_at: d.dueAt,
        is_all_day: d.isAllDay ?? true, label: d.label ?? null,
        source: d.source ?? null, source_ref: d.sourceRef ?? null,
      }).select().single();
      if (error) throw error;
      return rowToDeadline(data);
    } catch (error) {
      logDbError('upsertDeadline', error);
    }
  }
  const deadline: Deadline = {
    id: randomUUID(), dealId, kind: d.kind, dueAt: d.dueAt,
    isAllDay: d.isAllDay ?? true, label: d.label ?? null, completed: false,
    source: d.source ?? null, sourceRef: d.sourceRef ?? null,
  };
  mem.deadlines.set(deadline.id, deadline);
  return deadline;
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
