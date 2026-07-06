import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pdfGateReason, looksLikePdf } from './contracts.js';

// The PDF gate is what stood between Ops and real Gmail PDFs: Gmail often reports a PDF as
// application/octet-stream, and the old exact-match gate refused those before any fetch.

test('pdfGateReason admits application/pdf, x-pdf, and octet-stream (Gmail lies about PDFs)', () => {
  assert.equal(pdfGateReason('application/pdf'), null);
  assert.equal(pdfGateReason('application/x-pdf'), null);
  assert.equal(pdfGateReason('application/octet-stream'), null);
  assert.equal(pdfGateReason('APPLICATION/PDF'), null); // case-insensitive
  assert.equal(pdfGateReason('application/pdf; name="contract.pdf"'), null); // parameterized mime
  assert.equal(pdfGateReason(undefined), null); // unreported mime -> fetch and sniff
});

test('pdfGateReason refuses clearly-non-PDF types', () => {
  assert.equal(pdfGateReason('image/jpeg')?.status, 'not_pdf');
  assert.equal(pdfGateReason('text/html')?.status, 'not_pdf');
});

test('pdfGateReason refuses oversized attachments up front', () => {
  assert.equal(pdfGateReason('application/pdf', 31 * 1024 * 1024)?.status, 'too_large');
  assert.equal(pdfGateReason('application/pdf', 1024), null);
});

test('looksLikePdf sniffs the %PDF header, including after a junk prefix', () => {
  assert.equal(looksLikePdf(Buffer.from('%PDF-1.7\n...')), true);
  assert.equal(looksLikePdf(Buffer.from('﻿junk\n%PDF-1.4\n...')), true);
  assert.equal(looksLikePdf(Buffer.from('GIF89a not a pdf')), false);
  assert.equal(looksLikePdf(Buffer.from('')), false);
  // header buried past the 1KB sniff window does not count
  assert.equal(looksLikePdf(Buffer.concat([Buffer.alloc(2048, 0x20), Buffer.from('%PDF-1.4')])), false);
});
