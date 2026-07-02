// Offline tests — no accounts, no network. Run:
//   $env:TZ='UTC'; npx tsx --test scripts/mock-mailer/mailer.test.ts
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { validateCorpus, allScenarios, allBeats } from './scenarios/index.js';
import { buildRegistry } from './threads.js';
import { parseAnchor, resolveDate, humanDate, daysBetween } from './dates.js';
import { substitute } from './tokens.js';
import { renderAttachment } from './pdf/templates.js';

test('corpus passes static validation', () => {
  const v = validateCorpus();
  assert.equal(v.ok, true, `errors:\n${v.errors.join('\n')}`);
  assert.ok(v.stats.beats > 50, 'expected a dense corpus');
  assert.ok(v.stats.withAttachments >= 10, 'expected contract attachments');
});

test('every beat id is unique and replyTo targets exist', () => {
  const beats = allBeats();
  const ids = new Set(beats.map((b) => b.id));
  assert.equal(ids.size, beats.length, 'duplicate beat ids');
  for (const b of beats) {
    if (b.replyTo) assert.ok(ids.has(b.replyTo), `replyTo ${b.replyTo} missing for ${b.id}`);
  }
});

test('threading: a reply references its parent Message-ID', () => {
  const beats = allBeats();
  const reg = buildRegistry(beats, 'testrun');
  const reply = beats.find((b) => b.replyTo);
  assert.ok(reply, 'expected at least one reply in the corpus');
  const h = reg.replyHeaders(reply!.replyTo!);
  assert.equal(h.inReplyTo, reg.messageIdOf(reply!.replyTo!));
  assert.ok(h.references.includes(reg.messageIdOf(reply!.replyTo!)), 'References must include the parent id');
});

test('References accumulates the whole ancestry chain', () => {
  // Build a 3-deep synthetic chain and confirm References lists all ancestors in order.
  const beats = [
    { id: 'a', dayOffset: -3, fromPersona: 'alex', toPersonas: ['dana'], subject: 'x', intent: '' },
    { id: 'b', dayOffset: -2, fromPersona: 'dana', toPersonas: ['alex'], subject: 'x', replyTo: 'a', intent: '' },
    { id: 'c', dayOffset: -1, fromPersona: 'alex', toPersonas: ['dana'], subject: 'x', replyTo: 'b', intent: '' },
  ];
  const reg = buildRegistry(beats as never, 'testrun');
  const h = reg.replyHeaders('c');
  const refs = h.references.split(' ');
  assert.deepEqual(refs, [reg.messageIdOf('a'), reg.messageIdOf('b'), reg.messageIdOf('c')]);
});

test('date math resolves offsets against the anchor', () => {
  const anchor = parseAnchor('2026-07-02');
  assert.equal(humanDate(resolveDate(anchor, 0)), 'July 2, 2026');
  assert.equal(humanDate(resolveDate(anchor, 2)), 'July 4, 2026');
  assert.equal(humanDate(resolveDate(anchor, -7)), 'June 25, 2026');
  assert.equal(daysBetween(resolveDate(anchor, 0), resolveDate(anchor, 5)), 5);
});

test('token substitution replaces date tokens against the anchor', () => {
  const anchor = parseAnchor('2026-07-02');
  assert.equal(substitute('inspection expires {{date:+2}}', anchor), 'inspection expires July 4, 2026');
  assert.equal(substitute('due {{date:-1}}', anchor), 'due July 1, 2026');
  assert.equal(substitute('close by {{slash:+30}}', anchor), 'close by 08/01/2026');
  assert.match(substitute('on {{long:+0}}', anchor), /^on \w+day, July 2, 2026$/);
});

test('reply beats are never dated before their parent', () => {
  const beats = allBeats();
  const byId = new Map(beats.map((b) => [b.id, b]));
  for (const b of beats) {
    if (b.replyTo) {
      const parent = byId.get(b.replyTo)!;
      assert.ok(b.dayOffset >= parent.dayOffset, `${b.id} predates parent ${b.replyTo}`);
    }
  }
});

test('attachment generators produce valid files', async () => {
  const pdf = await renderAttachment({ filename: 'x.pdf', template: 'purchase-agreement', data: { address: 'A', price: '1', earnest: '2' } });
  assert.equal(pdf.contentType, 'application/pdf');
  assert.ok(pdf.content.slice(0, 5).toString('latin1') === '%PDF-', 'PDF header');
  assert.ok(pdf.content.includes(Buffer.from('%%EOF')), 'PDF EOF');

  const jpg = await renderAttachment({ filename: 'x.jpg', template: 'image-jpg', data: {} });
  assert.equal(jpg.contentType, 'image/jpeg');
  assert.equal(jpg.content[0], 0xff);
  assert.equal(jpg.content[1], 0xd8);

  const docx = await renderAttachment({ filename: 'x.docx', template: 'docx-stub', data: {} });
  assert.match(docx.contentType, /wordprocessingml/);

  const scan = await renderAttachment({ filename: 'x.pdf', template: 'scanned-pdf', data: {} });
  assert.ok(scan.content.slice(0, 5).toString('latin1') === '%PDF-', 'scanned PDF is a PDF');
});

test('at least one deal exercises each key edge case', () => {
  const slugs = allScenarios.map((s) => s.slug);
  for (const need of ['123-main', '45-elm', '789-birch', '900-pine', 'noise']) {
    assert.ok(slugs.includes(need), `missing scenario ${need}`);
  }
  // AS-IS, termination, and a non-PDF attachment all present somewhere.
  const beats = allBeats();
  assert.ok(beats.some((b) => b.attachments?.some((a) => a.template === 'as-is-addendum')), 'AS-IS addendum');
  assert.ok(beats.some((b) => b.attachments?.some((a) => a.template === 'termination-notice')), 'termination notice');
  assert.ok(beats.some((b) => b.attachments?.some((a) => a.template === 'docx-stub' || a.template === 'image-jpg')), 'non-PDF attachment');
});
