process.env.TZ = 'UTC';

import test from 'node:test';
import assert from 'node:assert/strict';
import { estimateOpsEta, extendForEscalation, etaStatus, CROSS_DEAL_RE } from './etaEstimate.js';

test('quick kinds (contact_enrich, email_draft) return about a minute', () => {
  assert.equal(estimateOpsEta({ kind: 'contact_enrich', request: 'who is this number' }).phrase, 'about a minute');
  assert.equal(estimateOpsEta({ kind: 'email_draft', request: 'draft a follow-up' }).phrase, 'about a minute');
  assert.equal(estimateOpsEta({ kind: 'contact_enrich', request: 'who is this number' }).bucketMs, 60_000);
});

test('standard kinds (contract_intel, party_map, client_history, general) return a couple of minutes', () => {
  assert.equal(estimateOpsEta({ kind: 'contract_intel', request: 'check the contract' }).phrase, 'a couple of minutes');
  assert.equal(estimateOpsEta({ kind: 'party_map', request: 'who is on this deal' }).phrase, 'a couple of minutes');
  assert.equal(estimateOpsEta({ kind: 'client_history', request: 'prior deals' }).phrase, 'a couple of minutes');
  assert.equal(estimateOpsEta({ kind: 'general', request: 'whats the market like' }).phrase, 'a couple of minutes');
});

test('deep kinds (pipeline_view) return a few minutes', () => {
  assert.equal(estimateOpsEta({ kind: 'pipeline_view', request: 'deadlines this week' }).phrase, 'a few minutes');
  assert.equal(estimateOpsEta({ kind: 'pipeline_view', request: 'deadlines this week' }).bucketMs, 210_000);
});

test('cross-deal sweep promotes to a few minutes', () => {
  assert.equal(estimateOpsEta({ kind: 'general', request: 'show me all my deals' }).phrase, 'a few minutes');
  assert.equal(estimateOpsEta({ kind: 'general', request: 'what is the total earnest across every deal' }).phrase, 'a few minutes');
  assert.equal(estimateOpsEta({ kind: 'general', request: 'whats my portfolio looking like' }).phrase, 'a few minutes');
});

test('forceGrounding on general promotes to a few minutes', () => {
  assert.equal(estimateOpsEta({ kind: 'general', request: 'whats the market like', forceGrounding: true }).phrase, 'a few minutes');
});

test('CROSS_DEAL_RE matches expected patterns', () => {
  assert.ok(CROSS_DEAL_RE.test('all my deals'));
  assert.ok(CROSS_DEAL_RE.test('across my listings'));
  assert.ok(CROSS_DEAL_RE.test('every deal'));
  assert.ok(CROSS_DEAL_RE.test('which deals are closing'));
  assert.ok(CROSS_DEAL_RE.test('my portfolio'));
  assert.ok(!CROSS_DEAL_RE.test('check the contract on 412 maple'));
});

test('extendForEscalation adds time and returns the escalation phrase', () => {
  const base = estimateOpsEta({ kind: 'general', request: 'something' });
  const ext = extendForEscalation(base);
  assert.equal(ext.phrase, 'a few more minutes');
  assert.equal(ext.bucketMs, base.bucketMs + 240_000);
});

test('extendForEscalation works with no prior estimate', () => {
  const ext = extendForEscalation();
  assert.equal(ext.phrase, 'a few more minutes');
  assert.equal(ext.bucketMs, 120_000 + 240_000);
});

test('etaStatus early state with remaining phrase', () => {
  const est = { bucketMs: 120_000, phrase: 'a couple of minutes' };
  const s = etaStatus(est, 30_000);
  assert.equal(s.state, 'early');
  assert.ok(s.remainingPhrase);
});

test('etaStatus closing state (60-100% of bucket)', () => {
  const est = { bucketMs: 120_000, phrase: 'a couple of minutes' };
  const s = etaStatus(est, 90_000);
  assert.equal(s.state, 'closing');
  assert.equal(s.remainingPhrase, undefined);
});

test('etaStatus overrun state (past bucket)', () => {
  const est = { bucketMs: 120_000, phrase: 'a couple of minutes' };
  const s = etaStatus(est, 150_000);
  assert.equal(s.state, 'overrun');
  assert.equal(s.remainingPhrase, undefined);
});

test('etaStatus remaining floor is under a minute', () => {
  const est = { bucketMs: 120_000, phrase: 'a couple of minutes' };
  const s = etaStatus(est, 70_000);
  assert.equal(s.state, 'early');
  assert.equal(s.remainingPhrase, 'under a minute');
});
