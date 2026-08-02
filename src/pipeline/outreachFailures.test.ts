// Exercises listFailedAutomations (backs the outreach_failures tool) and pins the read/write
// asymmetry it fixes: listAutomations structurally hides failed rows. In-memory backend.
process.env.DATA_BACKEND = 'memory';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listAutomations, listFailedAutomations } from '../db/repositories/automations.js';
import { mem } from '../db/memory.js';
import type { Automation, AutomationStatus, AutomationSource } from '../db/types.js';

const H = '+15550002222';

function auto(over: Partial<Automation> & { id: string; status: AutomationStatus }): Automation {
  return {
    agentHandle: H, chatId: 'c1', source: 'ops' as AutomationSource, title: null,
    instruction: 'nudge about the deadline', needsOps: false, opsKind: null, dealId: null,
    deadlineId: null, scheduleKind: 'once', nextRunAt: '2026-08-10T00:00:00Z', cron: null,
    timezone: 'America/Chicago', respectQuietHours: false, lastRunAt: null, runCount: 0,
    attempts: 0, lastError: null, claimedAt: null, dedupeKey: null, ...over,
  };
}

test('listFailedAutomations surfaces failed + still-retrying rows, hiding healthy and reflexion', async () => {
  mem.automations.clear();
  mem.automations.set('a1', auto({ id: 'a1', status: 'failed', lastError: 'smtp 550 rejected' }));
  mem.automations.set('a2', auto({ id: 'a2', status: 'active', attempts: 2, lastError: 'timeout' })); // mid-retry
  mem.automations.set('a3', auto({ id: 'a3', status: 'active', attempts: 0 }));                        // healthy → excluded
  mem.automations.set('a4', auto({ id: 'a4', status: 'failed', source: 'reflexion' }));                // internal → excluded

  const failed = await listFailedAutomations(H);
  assert.deepEqual(failed.map(f => f.id).sort(), ['a1', 'a2'],
    'only failed + retrying user-facing rows; healthy and reflexion are out');
});

test('listAutomations (the queue read) still hides failed rows — the gap outreach_failures fills', async () => {
  mem.automations.clear();
  mem.automations.set('a1', auto({ id: 'a1', status: 'active' }));
  mem.automations.set('a2', auto({ id: 'a2', status: 'paused' }));
  mem.automations.set('a3', auto({ id: 'a3', status: 'failed', lastError: 'boom' }));

  const queue = await listAutomations(H);
  assert.deepEqual(queue.map(a => a.id).sort(), ['a1', 'a2'],
    'a silently-failed send is invisible to the queue read — exactly why the reliability tool is needed');
});
