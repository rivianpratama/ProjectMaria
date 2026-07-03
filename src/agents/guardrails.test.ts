import test from 'node:test';
import assert from 'node:assert/strict';
import { redactInternalTools, stripOpsScaffolding } from './guardrails.js';

// The exact leak from production: a user asked "what is my latest email" and the composer-failure
// fallback relayed Ops' raw ANSWER:/SOURCE:/FLAGS: block, split into bubbles. stripOpsScaffolding is
// the deterministic tripwire in the single send path that keeps that scaffolding off the phone.

test('drops SOURCE:/FLAGS: machinery lines entirely', () => {
  assert.equal(stripOpsScaffolding('SOURCE: Gmail (riviantherealtor@gmail.com inbox)'), '');
  assert.equal(stripOpsScaffolding('FLAGS: Worth a look'), '');
  assert.equal(stripOpsScaffolding('  source: public records  '), ''); // case + whitespace tolerant
});

test('strips label prefixes but keeps the value', () => {
  assert.equal(stripOpsScaffolding('ANSWER: Inspection deadline is July 8, 2026.'), 'Inspection deadline is July 8, 2026.');
  assert.equal(stripOpsScaffolding("Subject: \"Security alert\""), '"Security alert"');
  assert.equal(stripOpsScaffolding('Sender: Google <no-reply@accounts.google.com>'), 'Google <no-reply@accounts.google.com>');
  assert.equal(stripOpsScaffolding('Summary: an app was granted access'), 'an app was granted access');
  assert.equal(stripOpsScaffolding('NO RESULT: searched Gmail, found nothing'), 'searched Gmail, found nothing');
});

test('handles the full multi-line raw Ops block (the production leak)', () => {
  const raw = [
    'ANSWER: Most recent email in Riv\'s inbox (Jul 2, 2026, 6:27 PM):',
    'Subject: "Security alert"',
    'Sender: Google <no-reply@accounts.google.com>',
    'Summary: Google says a third-party app was granted access.',
    'SOURCE: Gmail (riviantherealtor@gmail.com inbox)',
    'FLAGS: Worth a look',
  ].join('\n');
  const out = stripOpsScaffolding(raw);
  // No structural labels survive.
  assert.doesNotMatch(out, /^\s*(ANSWER|SOURCE|FLAGS|SUMMARY|SUBJECT|SENDER|NO RESULT)\s*:/im);
  // The values do survive.
  assert.match(out, /Most recent email in Riv's inbox/);
  assert.match(out, /"Security alert"/);
  assert.match(out, /Google says a third-party app was granted access/);
  // SOURCE/FLAGS lines are gone completely.
  assert.doesNotMatch(out, /Gmail \(riviantherealtor/);
  assert.doesNotMatch(out, /Worth a look/);
});

test('leaves normal Maria chat text untouched (no false positives)', () => {
  const normal = "ok, option period ends march 14\n---\nyou've still got your contingency rights til then";
  assert.equal(stripOpsScaffolding(normal), normal);
  // A colon mid-sentence is not a line-leading label and must not trip it.
  const midColon = 'the timing is the real issue: the option closes friday';
  assert.equal(stripOpsScaffolding(midColon), midColon);
});

test('idempotent and null-safe', () => {
  const once = stripOpsScaffolding('ANSWER: closing is june 30\nSOURCE: public records');
  assert.equal(stripOpsScaffolding(once), once);
  assert.equal(stripOpsScaffolding(''), '');
  assert.equal(stripOpsScaffolding(null), '');
  assert.equal(stripOpsScaffolding(undefined), '');
});

// The "Ops" seam: the back-line agent's name must never reach the user — to them there is only
// Maria. The rules degrade the common leak shapes to first-person instead of garbled text.

test('redacts "ops" leaks into first-person Maria', () => {
  assert.equal(redactInternalTools('ops is pulling that up'), "i'm pulling that up");
  assert.equal(redactInternalTools('my ops engine is on it'), "i'm on it");
  assert.equal(redactInternalTools('the ops engine found the owner'), 'i found the owner');
  assert.equal(redactInternalTools('handed that off to ops, one sec'), 'handed that, one sec');
  assert.equal(redactInternalTools('sent it to my ops team already'), 'sent it already');
  assert.equal(redactInternalTools('checking with my ops side now'), 'checking with me now');
  assert.equal(redactInternalTools('Ops came back with the deadline'), 'i came back with the deadline');
});

test('never false-positives on real words containing "ops"', () => {
  const coops = 'a few co-ops on that block allow subletting';
  assert.equal(redactInternalTools(coops), coops);
  const oops = 'oops, typo, i meant june 30';
  assert.equal(redactInternalTools(oops), oops);
  const stops = 'the bus stops right at the corner lot';
  assert.equal(redactInternalTools(stops), stops);
  const workshops = 'they run first-time buyer workshops monthly';
  assert.equal(redactInternalTools(workshops), workshops);
});

test('composes with redactInternalTools the way sendBubbles applies them', () => {
  // sendBubbles runs stripOpsScaffolding(redactInternalTools(x)) per bubble.
  const raw = 'SOURCE: DealMachine (public property data)';
  assert.equal(stripOpsScaffolding(redactInternalTools(raw)), ''); // brand scrubbed, then whole line dropped
  const answer = 'ANSWER: owner of record per DealMachine is the Delgado trust';
  assert.equal(stripOpsScaffolding(redactInternalTools(answer)), 'owner of record per public records is the Delgado trust');
});
