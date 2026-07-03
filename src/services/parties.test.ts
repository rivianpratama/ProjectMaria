import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roleFromText } from './parties.js';

test('role is inferred from the sender line (domain/name/NMLS), not generic keywords', () => {
  assert.equal(roleFromText('"Marcus Webb (Bright Lending)" <marcus@brightlending.example>'), 'lender');
  assert.equal(roleFromText('Lone Star Title & Escrow <escrow@lonestartitle.example>'), 'title');
  assert.equal(roleFromText('Precision Home Inspections <ray@precision.example>'), 'inspector');
  assert.equal(roleFromText('Hardin & Cole, PLLC <legal@hardincole.example>'), 'attorney');
  assert.equal(roleFromText('Delgado Appraisal Services <m@delgado.example>'), 'appraiser');
});

test('an ordinary agent/buyer sender gets no role guess', () => {
  assert.equal(roleFromText('"Alex Rivera" <alex@example.com>'), null);
  assert.equal(roleFromText('"Priya Johnson" <priya@example.com>'), null);
});
