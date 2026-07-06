import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectAttachmentKind } from './attachments.js';

// The classifier is what decides whether an attachment reaches a model at all, and via which
// lane. Content magic must win over Gmail's reported mime (which routinely lies — PDFs arrive
// as application/octet-stream), and unopenable formats must fail honestly, never silently.

test('PDF by magic bytes, regardless of reported mime', () => {
  const pdf = Buffer.from('%PDF-1.7\n…');
  assert.equal(detectAttachmentKind(pdf, 'application/octet-stream', 'report.pdf').kind, 'pdf');
  assert.equal(detectAttachmentKind(pdf, undefined, undefined).kind, 'pdf');
  // junk prefix before the header still counts
  assert.equal(detectAttachmentKind(Buffer.from('﻿x\n%PDF-1.4'), 'application/octet-stream').kind, 'pdf');
});

test('declared PDF without magic is still attempted as pdf', () => {
  assert.equal(detectAttachmentKind(Buffer.from('mangled body'), 'application/pdf').kind, 'pdf');
});

test('images by magic: png/jpeg/gif/webp', () => {
  const png = detectAttachmentKind(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'application/octet-stream', 'photo.png');
  assert.deepEqual(png, { kind: 'image', mediaType: 'image/png' });
  const jpg = detectAttachmentKind(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]));
  assert.deepEqual(jpg, { kind: 'image', mediaType: 'image/jpeg' });
  const gif = detectAttachmentKind(Buffer.from('GIF89a......'));
  assert.deepEqual(gif, { kind: 'image', mediaType: 'image/gif' });
  const webp = detectAttachmentKind(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP')]));
  assert.deepEqual(webp, { kind: 'image', mediaType: 'image/webp' });
});

test('audio by magic and by mime', () => {
  assert.deepEqual(detectAttachmentKind(Buffer.from('ID3\x04rest-of-mp3')), { kind: 'audio', mimeType: 'audio/mpeg' });
  assert.deepEqual(detectAttachmentKind(Buffer.from('OggS......')), { kind: 'audio', mimeType: 'audio/ogg' });
  const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVE')]);
  assert.deepEqual(detectAttachmentKind(wav), { kind: 'audio', mimeType: 'audio/wav' });
  // ISO container with an audio brand
  const m4a = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypM4A '), Buffer.alloc(4)]);
  assert.deepEqual(detectAttachmentKind(m4a), { kind: 'audio', mimeType: 'audio/mp4' });
});

test('video: ISO container defaults to video, webm by EBML magic', () => {
  const mp4 = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.alloc(4)]);
  assert.deepEqual(detectAttachmentKind(mp4, 'application/octet-stream', 'walkthrough.mp4'), { kind: 'video', mimeType: 'video/mp4' });
  const webm = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(8)]);
  assert.deepEqual(detectAttachmentKind(webm), { kind: 'video', mimeType: 'video/webm' });
});

test('text files by mime, extension, and content heuristic', () => {
  const csv = Buffer.from('address,price\n900 Pine,415000\n');
  assert.equal(detectAttachmentKind(csv, 'text/csv').kind, 'text');
  assert.equal(detectAttachmentKind(csv, 'application/octet-stream', 'comps.csv').kind, 'text');
  // no mime, no extension — readable content alone qualifies
  assert.equal(detectAttachmentKind(csv).kind, 'text');
  assert.equal(detectAttachmentKind(Buffer.from('{"a":1}'), 'application/json').kind, 'text');
});

test('office files are recognized for text conversion — by extension and by mime alone', () => {
  const docx = detectAttachmentKind(Buffer.from('PK\x03\x04rest-of-zip'), 'application/octet-stream', 'contract.docx');
  assert.deepEqual(docx, { kind: 'office', format: 'Word document (.docx)' });
  const xlsx = detectAttachmentKind(Buffer.from('PK\x03\x04rest'), undefined, 'comps.xlsx');
  assert.deepEqual(xlsx, { kind: 'office', format: 'Excel spreadsheet (.xlsx)' });
  // no useful extension — the declared office mime is enough
  const byMime = detectAttachmentKind(Buffer.from('PK\x03\x04rest'), 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 'deck');
  assert.deepEqual(byMime, { kind: 'office', format: 'PowerPoint deck (.pptx)' });
});

test('plain zip archives and legacy OLE Office files are refused honestly', () => {
  const zip = detectAttachmentKind(Buffer.from('PK\x03\x04rest'), 'application/zip', 'photos.zip');
  assert.equal(zip.kind, 'unsupported');
  assert.match((zip as { reason: string }).reason, /zip archive/);
  const doc = detectAttachmentKind(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), 'application/msword', 'old.doc');
  assert.equal(doc.kind, 'unsupported');
  assert.match((doc as { reason: string }).reason, /legacy Office/);
});

test('binary junk is unsupported, not silently misread as text', () => {
  const junk = Buffer.from([0x00, 0x01, 0x02, 0xfe, 0xff, 0x00, 0x10, 0x80]);
  assert.equal(detectAttachmentKind(junk, 'application/octet-stream', 'blob.bin').kind, 'unsupported');
});
