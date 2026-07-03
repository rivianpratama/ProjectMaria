import { test } from 'node:test';
import assert from 'node:assert/strict';
import { firstAddress, looksLikeContractPdf, looksAutomated, indexMode } from './indexEmail.js';
import type { AttachmentRef } from '../services/gmail.js';

const pdf = (filename: string): AttachmentRef => ({ attachmentId: 'a', messageId: 'm', filename, mimeType: 'application/pdf', sizeBytes: 1000 });

test('firstAddress finds a street address in subject or body', () => {
  assert.equal(firstAddress('Executed — 123 Main Street, Apple Town'), '123 Main Street');
  assert.equal(firstAddress('re your offer on 456 Oak Avenue today'), '456 Oak Avenue');
  assert.equal(firstAddress('no address here'), null);
});

test('looksLikeContractPdf matches contract-ish PDFs only', () => {
  assert.equal(looksLikeContractPdf(pdf('Purchase_Agreement_123_Main.pdf'), 'x'), true);
  assert.equal(looksLikeContractPdf(pdf('Counter_312_Maple.pdf'), 'x'), true);
  assert.equal(looksLikeContractPdf(pdf('Inspection_Report_900_Pine.pdf'), 'x'), true);
  assert.equal(looksLikeContractPdf(pdf('vacation_photo.pdf'), 'random subject'), false);
  // matches on subject even if filename is generic
  assert.equal(looksLikeContractPdf(pdf('scan001.pdf'), 'Signed purchase agreement'), true);
  // non-PDF never matches
  assert.equal(looksLikeContractPdf({ ...pdf('a.jpg'), mimeType: 'image/jpeg' }, 'contract'), false);
});

test('looksAutomated flags bulk/alert senders (the decoy guard)', () => {
  assert.equal(looksAutomated('"Zillow Listing Alerts" <no-reply@zillow.com>'), true);
  assert.equal(looksAutomated('ACTRIS MLS <notifications@mls.example>'), true);
  assert.equal(looksAutomated('"Dana Whitfield" <dana@apexrealty.example>'), false);
});

test('indexMode honors EMAIL_INDEX_MODE', () => {
  const prev = process.env.EMAIL_INDEX_MODE;
  try {
    process.env.EMAIL_INDEX_MODE = 'off'; assert.equal(indexMode(), 'off');
    process.env.EMAIL_INDEX_MODE = 'inline'; assert.equal(indexMode(), 'inline');
    process.env.EMAIL_INDEX_MODE = ''; assert.equal(indexMode(), 'deferred');
  } finally { process.env.EMAIL_INDEX_MODE = prev; }
});
