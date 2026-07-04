// Regression: the same logical deadline, re-promoted, must NOT spawn duplicate 48h reminders.
//
// The bug: upsertDeadline did a plain INSERT, minting a fresh deadline id each call. The Autonome
// reminder's dedupe key is `${deadline.id}|48h`, so a fresh id defeated the dedupe and every
// contract document that re-stated the same deadline created ANOTHER identical reminder — all
// firing in one runner tick (the "same reminder 4x at once" burst). These tests pin the fix:
// upsertDeadline is idempotent on (deal_id, kind), so the id — and thus the reminder — is singular.
// Runs against the in-memory backend (no SUPABASE_URL in tests).
const { test } = require('node:test');
const assert = require('node:assert');

const { upsertDeadline, getDeadlinesForDeal } = require('./deadlines.js');
const { createAutomation, claimDueAutomations, listAutomations, rearmDeadlineReminder, retireDeadlineReminder } = require('./automations.js');

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

test('upsertDeadline is idempotent on (deal_id, kind) — stable id, reports the prior date', async () => {
  const dealId = 'deal-upsert-idempotent';
  const due = new Date(Date.now() + 100 * DAY).toISOString();

  const first = await upsertDeadline(dealId, { kind: 'inspection', dueAt: due, label: 'inspection contingency', source: 'contract' });
  assert.strictEqual(first.previousDueAt, null, 'first insert has no prior date');

  const second = await upsertDeadline(dealId, { kind: 'inspection', dueAt: due, label: 'inspection contingency', source: 'contract' });
  assert.strictEqual(second.deadline.id, first.deadline.id, 're-promoting the same (deal, kind) keeps a STABLE id');
  assert.strictEqual(second.previousDueAt, due, 'the prior due date is reported back for change detection');

  // A different kind on the same deal is a distinct deadline.
  const other = await upsertDeadline(dealId, { kind: 'closing', dueAt: due, label: 'closing', source: 'contract' });
  assert.notStrictEqual(other.deadline.id, first.deadline.id, 'a different kind is a different row');

  const rows = await getDeadlinesForDeal(dealId);
  assert.strictEqual(rows.length, 2, 'exactly one inspection + one closing row — no duplicate deadline rows');
});

test('re-promoting the same deadline collapses to ONE 48h reminder (the burst fix)', async () => {
  const dealId = 'deal-burst';
  const handle = 'agent-burst-test';
  const due = new Date(Date.now() + 100 * DAY).toISOString();

  // Mirror promoteDeadlines: upsert the deadline, then create its 48h reminder keyed on the id.
  const promote = async () => {
    const { deadline } = await upsertDeadline(dealId, { kind: 'inspection', dueAt: due, label: 'inspection contingency', source: 'contract' });
    const fireAt = new Date(Date.parse(due) - 48 * HOUR).toISOString();
    return createAutomation({
      agentHandle: handle, chatId: 'chat-burst', source: 'ops',
      instruction: `inspection contingency on 123 Main St is in 48h`,
      needsOps: false, opsKind: null,
      scheduleKind: 'once', nextRunAt: fireAt,
      timezone: 'UTC', respectQuietHours: true,
      dealId, deadlineId: deadline.id, dedupeKey: `${deadline.id}|48h`,
    });
  };

  const a = await promote();
  const b = await promote(); // a second contract doc re-states the same deadline
  const c = await promote(); // ...and a third
  assert.ok(a && b && c);
  assert.strictEqual(b.id, a.id, 'second promotion dedupes to the same reminder row');
  assert.strictEqual(c.id, a.id, 'third promotion too');

  const active = (await listAutomations(handle)).filter((x) => x.chatId === 'chat-burst');
  assert.strictEqual(active.length, 1, 'the same deadline yields exactly ONE reminder, not one per document');
});

test('a moved deadline date re-arms the reminder (no stale/missed reminder)', async () => {
  const dealId = 'deal-move';
  const handle = 'agent-move-test';

  // Original date — arm a reminder that is already due, then claim it (retires the one-time row to
  // 'done', as the atomic claim does), simulating the reminder having already fired.
  const due1 = new Date(Date.now() - 1_000).toISOString();
  const { deadline } = await upsertDeadline(dealId, { kind: 'inspection', dueAt: due1, label: 'inspection contingency', source: 'contract' });
  const key = `${deadline.id}|48h`;
  await createAutomation({
    agentHandle: handle, chatId: 'chat-move', source: 'ops',
    instruction: 'inspection contingency on 456 Oak Ave is in 48h (2026-07-05)',
    needsOps: false, opsKind: null,
    scheduleKind: 'once', nextRunAt: due1,
    timezone: 'UTC', respectQuietHours: false, dealId, deadlineId: deadline.id, dedupeKey: key,
  });
  const claimed = (await claimDueAutomations(50)).find((x) => x.dedupeKey === key);
  assert.ok(claimed && claimed.status === 'done', 'reminder fired once and retired to done');

  // Amended contract moves the inspection out 30 days. upsertDeadline keeps the id but reports the
  // change; promoteDeadlines then re-arms the reminder at the new fire time with a refreshed line.
  const due2 = new Date(Date.now() + 30 * DAY).toISOString();
  const moved = await upsertDeadline(dealId, { kind: 'inspection', dueAt: due2, label: 'inspection contingency', source: 'contract' });
  assert.strictEqual(moved.deadline.id, deadline.id, 'still the same deadline row');
  assert.notStrictEqual(Date.parse(moved.previousDueAt), Date.parse(due2), 'the date actually changed');

  const fireAt2 = new Date(Date.parse(due2) - 48 * HOUR).toISOString();
  const newLine = 'inspection contingency on 456 Oak Ave is in 48h (2026-08-04)';
  await rearmDeadlineReminder(handle, key, fireAt2, newLine);

  const rearmed = (await listAutomations(handle)).find((x) => x.dedupeKey === key);
  assert.ok(rearmed, 'the reminder is active again for the corrected date');
  assert.strictEqual(rearmed.nextRunAt, fireAt2, 'pointed at the new fire time');
  assert.strictEqual(rearmed.instruction, newLine, 'and voices the corrected date');
});

test('a date pulled EARLIER (new 48h mark already past) retires the stale pending reminder', async () => {
  const dealId = 'deal-pulled-earlier';
  const handle = 'agent-pulled-earlier-test';

  // Original date far out — reminder armed and still pending.
  const due1 = new Date(Date.now() + 100 * DAY).toISOString();
  const { deadline } = await upsertDeadline(dealId, { kind: 'inspection', dueAt: due1, label: 'inspection contingency', source: 'contract' });
  const key = `${deadline.id}|48h`;
  await createAutomation({
    agentHandle: handle, chatId: 'chat-early', source: 'ops',
    instruction: 'inspection contingency on 789 Pine Rd is in 48h (stale date)',
    needsOps: false, opsKind: null,
    scheduleKind: 'once', nextRunAt: new Date(Date.parse(due1) - 48 * HOUR).toISOString(),
    timezone: 'UTC', respectQuietHours: false, dealId, deadlineId: deadline.id, dedupeKey: key,
  });
  assert.ok((await listAutomations(handle)).find((x) => x.dedupeKey === key), 'stale reminder is pending');

  // Amendment pulls the inspection to tomorrow — the new 48h mark is already in the past, so the
  // pending reminder (armed for the OLD time, voicing the OLD date) must be retired, not left to
  // fire wrong information later.
  const due2 = new Date(Date.now() + 1 * DAY).toISOString();
  const moved = await upsertDeadline(dealId, { kind: 'inspection', dueAt: due2, label: 'inspection contingency', source: 'contract' });
  assert.strictEqual(moved.deadline.id, deadline.id, 'same deadline row');
  await retireDeadlineReminder(handle, key); // what promoteDeadlines' else-branch does

  assert.strictEqual(
    (await listAutomations(handle)).find((x) => x.dedupeKey === key), undefined,
    'the stale reminder is retired — it can never fire with the wrong date',
  );
});
