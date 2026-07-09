import { test } from 'node:test';
import assert from 'node:assert/strict';
import { coerceConsultKind, CONSULT_OPS_TOOL } from './tools.js';
import { isMmTask, type OpsTask } from '../types.js';

test('coerceConsultKind keeps valid consult kinds and rejects the rest', () => {
  assert.equal(coerceConsultKind('dealmachine'), 'dealmachine');
  assert.equal(coerceConsultKind('contract_intel'), 'contract_intel');
  assert.equal(coerceConsultKind('general'), 'general');
  // Not on the consult list → coerced to 'general' (never poisons the sub-task with a bogus kind).
  assert.equal(coerceConsultKind('email_draft'), 'general'); // MM reads media, it doesn't draft mail
  assert.equal(coerceConsultKind('media_read'), 'general');  // that's MM itself, never a consult
  assert.equal(coerceConsultKind('nonsense'), 'general');
  assert.equal(coerceConsultKind(''), 'general');
});

test("CONSULT_OPS_TOOL's kind enum excludes media_read and email_draft", () => {
  const schema = CONSULT_OPS_TOOL.inputSchema as { properties: { kind: { enum: string[] } } };
  const kinds = schema.properties.kind.enum;
  assert.ok(!kinds.includes('media_read'));
  assert.ok(!kinds.includes('email_draft'));
  assert.ok(kinds.includes('general'));
  assert.ok(kinds.includes('contract_intel'));
});

test('isMmTask narrows only media_read tasks', () => {
  const base: OpsTask = { id: 't', chatId: 'c', agentHandle: 'h', kind: 'general', request: 'x', createdAt: 0 };
  assert.equal(isMmTask(base), false);
  assert.equal(isMmTask({ ...base, kind: 'dealmachine' }), false);
  assert.equal(isMmTask({ ...base, kind: 'media_read' }), true);
});
