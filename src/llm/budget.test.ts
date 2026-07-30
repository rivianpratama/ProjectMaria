import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  estimateInputTokens, checkCallBudgets, checkDailyBudget, resetDailySpendCache,
  TaskBudget, BudgetExceededError, LLM_MAX_INPUT_TOKENS_EST,
} from './budget.js';
import type { LlmRequest } from './types.js';

test('estimateInputTokens counts system + string messages + text blocks at chars/4', () => {
  const req: LlmRequest = {
    role: 'ops',
    system: 'a'.repeat(400),
    messages: [
      { role: 'user', content: 'b'.repeat(400) },
      { role: 'user', content: [{ type: 'text', text: 'c'.repeat(400) }] },
    ],
  };
  assert.equal(estimateInputTokens(req), 300);
});

test('estimateInputTokens exempts media/document base64 (bounded by byte caps, not this estimate)', () => {
  const req: LlmRequest = {
    role: 'ops',
    messages: [{
      role: 'user',
      content: [
        { type: 'document', mediaType: 'application/pdf', data: 'Q'.repeat(1_000_000) },
        { type: 'text', text: 'read this' },
      ],
    }],
  };
  assert.ok(estimateInputTokens(req) < 10, 'base64 payload must not count toward the text estimate');
});

test('checkCallBudgets throws a nonFallbackable BudgetExceededError above the per-call ceiling', async () => {
  const req: LlmRequest = {
    role: 'ops',
    messages: [{ role: 'user', content: 'x'.repeat((LLM_MAX_INPUT_TOKENS_EST + 1) * 4) }],
  };
  await assert.rejects(checkCallBudgets(req), (err: Error & { nonFallbackable?: boolean }) => {
    assert.ok(err instanceof BudgetExceededError);
    assert.equal(err.nonFallbackable, true);
    assert.match(err.message, /per-call ceiling/);
    return true;
  });
});

test('checkCallBudgets passes an ordinary request (daily caps default off)', async () => {
  await checkCallBudgets({ role: 'ops', messages: [{ role: 'user', content: 'find the deal' }] });
});

test('TaskBudget accumulates billed usage incl. cache tokens and trips at the cap', () => {
  const budget = new TaskBudget(1_000);
  assert.equal(budget.exceeded(), false);
  budget.add({ inputTokens: 300, outputTokens: 100, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 });
  budget.add(undefined); // a provider that returned no usage must not crash or count
  assert.equal(budget.exceeded(), false);
  budget.add({ inputTokens: 100, outputTokens: 0, cacheReadInputTokens: 450, cacheCreationInputTokens: 50 });
  assert.equal(budget.spentTokens(), 1_000);
  assert.equal(budget.exceeded(), true);
});

test('checkDailyBudget is a no-op when both daily caps are off', async () => {
  resetDailySpendCache();
  let fetched = 0;
  await checkDailyBudget('ops', { fetchStats: async () => { fetched++; return []; } });
  assert.equal(fetched, 0, 'must not even read the ledger when disabled');
});
