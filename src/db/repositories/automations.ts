import { randomUUID } from 'node:crypto';
import { getSupabase, logDbError } from '../client.js';
import { mem } from '../memory.js';
import { nextRunAt as cronNextRunAt } from '../../pipeline/cron.js';
import type { Automation, NewAutomation } from '../types.js';

const LEASE_MS = 10 * 60 * 1000; // matches claim_due_automations' stuck-claim recovery window

function rowToAutomation(r: any): Automation {
  return {
    id: r.id,
    agentHandle: r.agent_handle,
    chatId: r.chat_id,
    source: r.source ?? 'convo',
    title: r.title ?? null,
    instruction: r.instruction,
    needsOps: r.needs_ops ?? false,
    opsKind: r.ops_kind ?? null,
    dealId: r.deal_id ?? null,
    deadlineId: r.deadline_id ?? null,
    scheduleKind: r.schedule_kind,
    nextRunAt: r.next_run_at,
    cron: r.cron ?? null,
    timezone: r.timezone ?? 'America/Chicago',
    respectQuietHours: r.respect_quiet_hours ?? false,
    status: r.status,
    lastRunAt: r.last_run_at ?? null,
    runCount: r.run_count ?? 0,
    attempts: r.attempts ?? 0,
    lastError: r.last_error ?? null,
    claimedAt: r.claimed_at ?? null,
    dedupeKey: r.dedupe_key ?? null,
  };
}

/**
 * Resolve the first fire time. For 'once' the caller supplies an absolute ISO
 * instant; for 'cron' we compute it from the cron expression + timezone so the
 * model never has to guess the first occurrence.
 */
function resolveFirstRun(a: NewAutomation, timezone: string): string {
  if (a.scheduleKind === 'cron') {
    if (!a.cron) throw new Error('cron automation requires a cron expression');
    return cronNextRunAt(a.cron, timezone, new Date());
  }
  if (!a.nextRunAt) throw new Error('one-time automation requires nextRunAt');
  return a.nextRunAt;
}

/** Create an automation unless one with the same dedupeKey already exists. */
export async function createAutomation(a: NewAutomation): Promise<Automation | null> {
  const timezone = a.timezone ?? 'America/Chicago';
  const firstRun = resolveFirstRun(a, timezone);
  const supabase = getSupabase();
  if (supabase) {
    // Supabase is the source of truth the runner reads. If a write fails we return
    // null (an honest failure the caller can surface) rather than falling through to
    // an in-memory row the runner would never claim.
    try {
      if (a.dedupeKey) {
        // Scope dedupe by agent — keys can collide across agents (e.g. two agents
        // with a deal at the same address producing "412-maple|closing").
        const { data: existing } = await supabase.from('automations').select('*')
          .eq('agent_handle', a.agentHandle).eq('dedupe_key', a.dedupeKey).maybeSingle();
        if (existing) return rowToAutomation(existing);
      }
      const { data, error } = await supabase.from('automations').insert({
        agent_handle: a.agentHandle,
        chat_id: a.chatId,
        source: a.source ?? 'convo',
        title: a.title ?? null,
        instruction: a.instruction,
        needs_ops: a.needsOps ?? false,
        ops_kind: a.opsKind ?? null,
        deal_id: a.dealId ?? null,
        deadline_id: a.deadlineId ?? null,
        schedule_kind: a.scheduleKind,
        next_run_at: firstRun,
        cron: a.cron ?? null,
        timezone,
        respect_quiet_hours: a.respectQuietHours ?? false,
        dedupe_key: a.dedupeKey ?? null,
      }).select().single();
      if (error) throw error;
      return rowToAutomation(data);
    } catch (error) {
      logDbError('createAutomation', error);
      return null;
    }
  }
  // In-memory mode (no Supabase configured).
  if (a.dedupeKey) {
    const dup = [...mem.automations.values()].find(x => x.dedupeKey === a.dedupeKey && x.agentHandle === a.agentHandle);
    if (dup) return dup;
  }
  const automation: Automation = {
    id: randomUUID(),
    agentHandle: a.agentHandle,
    chatId: a.chatId,
    source: a.source ?? 'convo',
    title: a.title ?? null,
    instruction: a.instruction,
    needsOps: a.needsOps ?? false,
    opsKind: a.opsKind ?? null,
    dealId: a.dealId ?? null,
    deadlineId: a.deadlineId ?? null,
    scheduleKind: a.scheduleKind,
    nextRunAt: firstRun,
    cron: a.cron ?? null,
    timezone,
    respectQuietHours: a.respectQuietHours ?? false,
    status: 'active',
    lastRunAt: null,
    runCount: 0,
    attempts: 0,
    lastError: null,
    claimedAt: null,
    dedupeKey: a.dedupeKey ?? null,
  };
  mem.automations.set(automation.id, automation);
  return automation;
}

/**
 * Atomically claim due automations (status active, next_run_at <= now, not under
 * an active lease). On Supabase this uses the claim_due_automations RPC
 * (FOR UPDATE SKIP LOCKED) which sets claimed_at = now(). Status is unchanged —
 * the runner reschedules (cron) or completes (once) after the send.
 */
export async function claimDueAutomations(limit: number): Promise<Automation[]> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase.rpc('claim_due_automations', { p_limit: limit });
      if (error) throw error;
      return (data ?? []).map(rowToAutomation);
    } catch (error) {
      logDbError('claimDueAutomations', error);
    }
  }
  const now = Date.now();
  const due = [...mem.automations.values()]
    .filter(a => a.status === 'active'
      && Date.parse(a.nextRunAt) <= now
      && (!a.claimedAt || Date.parse(a.claimedAt) < now - LEASE_MS))
    .sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt))
    .slice(0, limit);
  const claimedAt = new Date(now).toISOString();
  // Mirror claim_due_automations: retire one-time rows atomically at claim so they
  // fire at most once; recurring rows just take the lease and advance after the send.
  const claim = (a: Automation): Automation => a.scheduleKind === 'once'
    ? { ...a, claimedAt, status: 'done', lastRunAt: claimedAt, runCount: a.runCount + 1 }
    : { ...a, claimedAt };
  return due.map(a => {
    const claimed = claim(a);
    mem.automations.set(a.id, claimed);
    return claimed;
  });
}

/** Cron job fired successfully: advance to the next occurrence and release the lease. */
export async function rescheduleAutomation(a: Automation, next: string): Promise<void> {
  const patch = {
    next_run_at: next,
    last_run_at: new Date().toISOString(),
    run_count: a.runCount + 1,
    attempts: 0,
    last_error: null,
    claimed_at: null,
  };
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { error } = await supabase.from('automations').update(patch).eq('id', a.id);
      if (error) throw error;
      return;
    } catch (error) {
      logDbError('rescheduleAutomation', error);
    }
  }
  const cur = mem.automations.get(a.id);
  if (cur) mem.automations.set(a.id, {
    ...cur, nextRunAt: next, lastRunAt: patch.last_run_at, runCount: cur.runCount + 1,
    attempts: 0, lastError: null, claimedAt: null,
  });
}

/** One-time job fired successfully: mark done and release the lease. */
export async function completeAutomation(a: Automation): Promise<void> {
  // With migration 0006 the claim already retired this row ('done'); skip the redundant
  // write. Without 0006 (or in-memory before this code), the claim left it 'active' and
  // this is what retires it. Either way, a one-time row ends up done exactly once.
  if (a.status === 'done') return;
  const patch = {
    status: 'done' as const,
    last_run_at: new Date().toISOString(),
    run_count: a.runCount + 1,
    claimed_at: null,
  };
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { error } = await supabase.from('automations').update(patch).eq('id', a.id);
      if (error) throw error;
      return;
    } catch (error) {
      logDbError('completeAutomation', error);
    }
  }
  const cur = mem.automations.get(a.id);
  if (cur) mem.automations.set(a.id, {
    ...cur, status: 'done', lastRunAt: patch.last_run_at, runCount: cur.runCount + 1, claimedAt: null,
  });
}

/**
 * Record a failed run. With nextRetryAt the row is re-armed (status stays active);
 * without it (a one-time job out of attempts) the row is parked as 'failed'. Pass
 * resetAttempts=true when re-arming a recurring job at its NEXT occurrence so a bad
 * day doesn't carry its failure count into tomorrow. Either way the lease is released.
 */
export async function failAutomation(a: Automation, errMsg: string, nextRetryAt?: string, resetAttempts = false): Promise<void> {
  const attempts = resetAttempts ? 0 : a.attempts + 1;
  const base = { attempts, last_error: errMsg.slice(0, 500), claimed_at: null };
  const patch = nextRetryAt
    ? { ...base, next_run_at: nextRetryAt }
    : { ...base, status: 'failed' as const };
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { error } = await supabase.from('automations').update(patch).eq('id', a.id);
      if (error) throw error;
      return;
    } catch (error) {
      logDbError('failAutomation', error);
    }
  }
  const cur = mem.automations.get(a.id);
  if (cur) mem.automations.set(a.id, {
    ...cur, attempts, lastError: errMsg.slice(0, 500), claimedAt: null,
    ...(nextRetryAt ? { nextRunAt: nextRetryAt } : { status: 'failed' as const }),
  });
}

/**
 * Defer a claimed row to a later time and release the lease, WITHOUT counting it as
 * a run or a failure. Used for quiet-hours: a row claimed during 9pm-8am is pushed to
 * the next 8am so it isn't held under a stale lease for the whole window.
 */
export async function deferAutomation(a: Automation, next: string): Promise<void> {
  const patch = { next_run_at: next, claimed_at: null };
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { error } = await supabase.from('automations').update(patch).eq('id', a.id);
      if (error) throw error;
      return;
    } catch (error) {
      logDbError('deferAutomation', error);
    }
  }
  const cur = mem.automations.get(a.id);
  if (cur) mem.automations.set(a.id, { ...cur, nextRunAt: next, claimedAt: null });
}

/** Active + paused automations for one agent, soonest first (for list/cancel UX). */
export async function listAutomations(handle: string): Promise<Automation[]> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase.from('automations').select('*')
        .eq('agent_handle', handle).in('status', ['active', 'paused'])
        .order('next_run_at', { ascending: true });
      if (error) throw error;
      return (data ?? []).map(rowToAutomation);
    } catch (error) {
      logDbError('listAutomations', error);
    }
  }
  return [...mem.automations.values()]
    .filter(a => a.agentHandle === handle && (a.status === 'active' || a.status === 'paused'))
    .sort((a, b) => a.nextRunAt.localeCompare(b.nextRunAt));
}

/** Cancel one automation, guarded by agent_handle so users can't cancel others'. */
export async function cancelAutomation(id: string, handle: string): Promise<boolean> {
  const supabase = getSupabase();
  if (supabase) {
    try {
      const { data, error } = await supabase.from('automations')
        .update({ status: 'cancelled', claimed_at: null })
        .eq('id', id).eq('agent_handle', handle).select('id');
      if (error) throw error;
      return (data?.length ?? 0) > 0;
    } catch (error) {
      logDbError('cancelAutomation', error);
    }
  }
  const cur = mem.automations.get(id);
  if (cur && cur.agentHandle === handle) {
    mem.automations.set(id, { ...cur, status: 'cancelled', claimedAt: null });
    return true;
  }
  return false;
}
