import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBubblesJson, bubblesToLegacyText, normalizeLlmText, parseReply, MAX_BUBBLES } from './bubbleJson.js';
import { splitIntoBubbles } from './bubbles.js';
import { resolveOutboundBubbles } from '../state/replyThreading.js';

// ── clean envelopes ──────────────────────────────────────────────────────────────────────────

test('a clean envelope parses to bubbles and bridges to legacy --- text', () => {
  const raw = '{"bubbles":[{"text":"option period ends friday"},{"text":"you have until EOD to walk"}]}';
  const bubbles = parseBubblesJson(raw);
  assert.deepEqual(bubbles, [
    { text: 'option period ends friday' },
    { text: 'you have until EOD to walk' },
  ]);
  assert.equal(normalizeLlmText(raw), 'option period ends friday\n---\nyou have until EOD to walk');
});

test('the re field renders back to a [[re:N]] prefix', () => {
  const raw = '{"bubbles":[{"text":"owner is the delgado trust","re":2},{"text":"want the full record?"}]}';
  assert.equal(normalizeLlmText(raw), '[[re:2]]owner is the delgado trust\n---\nwant the full record?');
});

test('invalid re values are dropped, the bubble still sends unthreaded', () => {
  for (const badRe of ['0', '"x"', '3.5', '100', 'null']) {
    const raw = `{"bubbles":[{"text":"hi","re":${badRe}}]}`;
    assert.equal(normalizeLlmText(raw), 'hi', `re=${badRe} should be dropped`);
  }
  // a string index that IS valid is coerced
  assert.equal(normalizeLlmText('{"bubbles":[{"text":"hi","re":"2"}]}'), '[[re:2]]hi');
});

// ── the four parse tiers ─────────────────────────────────────────────────────────────────────

test('tier 1: ```json fenced envelope parses', () => {
  const raw = '```json\n{"bubbles":[{"text":"clear to close"}]}\n```';
  assert.equal(normalizeLlmText(raw), 'clear to close');
});

test('tier 2: prose-wrapped JSON is extracted', () => {
  const raw = 'Sure! {"bubbles":[{"text":"done"}]} hope that helps';
  assert.equal(normalizeLlmText(raw), 'done');
});

test('tier 3: lightly broken JSON (trailing comma, single quotes) is repaired', () => {
  const raw = "{'bubbles':[{'text':'rate came in at 6.5',},]}";
  assert.equal(normalizeLlmText(raw), 'rate came in at 6.5');
});

test('tier 4: a truncated envelope (max_tokens cut mid-string) is rescued', () => {
  // No closing quote/brackets — jsonrepair on the full string closes them.
  const raw = '{"bubbles":[{"text":"option period ends fri';
  const out = normalizeLlmText(raw);
  assert.ok(out && out.startsWith('option period ends fri'), `got: ${JSON.stringify(out)}`);
});

test('truncated multi-bubble: the completed bubbles survive', () => {
  const raw = '{"bubbles":[{"text":"first thought"},{"text":"second tho';
  const out = normalizeLlmText(raw);
  assert.ok(out && out.includes('first thought'), `got: ${JSON.stringify(out)}`);
});

// ── the legacy fallback (never drop a turn) ──────────────────────────────────────────────────

test('plain --- prose (a not-yet-flipped persona) passes through UNCHANGED', () => {
  const raw = "option period ends march 14\n---\nyou've still got contingency rights";
  assert.equal(parseBubblesJson(raw), null);
  assert.equal(normalizeLlmText(raw), raw);
});

test('plain prose with an incidental brace is not mistaken for an envelope', () => {
  const raw = 'the seller wants to close by friday {no pressure though}';
  assert.equal(parseBubblesJson(raw), null);
  assert.equal(normalizeLlmText(raw), raw);
});

test('null / empty input yields null', () => {
  assert.equal(normalizeLlmText(null), null);
  assert.equal(normalizeLlmText(undefined), null);
  assert.equal(normalizeLlmText(''), null);
  assert.equal(normalizeLlmText('   '), null);
});

// ── the empty envelope (tool-only turn) ──────────────────────────────────────────────────────

test('an empty envelope is a valid tool-only turn → null (not a fallback)', () => {
  assert.deepEqual(parseBubblesJson('{"bubbles":[]}'), []);
  assert.equal(normalizeLlmText('{"bubbles":[]}'), null);
  assert.equal(bubblesToLegacyText([]), null);
});

test('an envelope whose items are all unusable also collapses to a tool-only turn', () => {
  // valid JSON, valid shape, but no usable text — safer to treat as empty than to show JSON to a user
  assert.equal(normalizeLlmText('{"bubbles":[{"note":"oops"}]}'), null);
  assert.equal(normalizeLlmText('{"bubbles":["   "]}'), null);
});

// ── lenient shapes ───────────────────────────────────────────────────────────────────────────

test('a bare top-level array is accepted', () => {
  assert.equal(normalizeLlmText('[{"text":"a"},{"text":"b"}]'), 'a\n---\nb');
});

test('bare-string bubble items are accepted', () => {
  assert.equal(normalizeLlmText('{"bubbles":["a","b"]}'), 'a\n---\nb');
});

test('a wrong-shaped bubbles value is rejected (not an envelope)', () => {
  assert.equal(parseBubblesJson('{"bubbles":"hi"}'), null);
  assert.equal(parseBubblesJson('{"reply":"hi"}'), null);
});

// ── sanitization / caps ──────────────────────────────────────────────────────────────────────

test('empty and whitespace bubbles are dropped, text is trimmed', () => {
  assert.equal(normalizeLlmText('{"bubbles":[{"text":"  a  "},{"text":""},{"text":"b"}]}'), 'a\n---\nb');
});

test('an over-cap reply is capped at MAX_BUBBLES', () => {
  const many = Array.from({ length: MAX_BUBBLES + 5 }, (_, i) => ({ text: `b${i}` }));
  const bubbles = parseBubblesJson(JSON.stringify({ bubbles: many }));
  assert.equal(bubbles?.length, MAX_BUBBLES);
});

// ── round-trip: bridge output survives the real send pipeline ────────────────────────────────

test('bridge output re-splits through splitIntoBubbles to the same bubbles', () => {
  const raw = '{"bubbles":[{"text":"option period ends march 14"},{"text":"want the contract language?"}]}';
  const legacy = normalizeLlmText(raw)!;
  assert.deepEqual(splitIntoBubbles(legacy), [
    'option period ends march 14',
    'want the contract language?',
  ]);
});

test('bridge re prefixes resolve to native reply targets downstream', () => {
  const raw = '{"bubbles":[{"text":"owner is the trust","re":2},{"text":"want more?"}]}';
  const legacy = normalizeLlmText(raw)!;
  const segments = splitIntoBubbles(legacy);
  const { bubbles, targets } = resolveOutboundBubbles(segments, ['id-one', 'id-two'], { isBurst: true });
  assert.deepEqual(bubbles, ['owner is the trust', 'want more?']);
  assert.deepEqual(targets, [{ message_id: 'id-two' }, undefined]);
});

// ── confidence_level (the AICommenter convinced_level field) ─────────────────────────────────

test('parseReply extracts bubbles AND confidence_level', () => {
  const r = parseReply('{"bubbles":[{"text":"clear to close"}],"confidence_level":90}');
  assert.equal(r.legacyText, 'clear to close');
  assert.equal(r.confidenceLevel, 90);
});

test('confidence_level FIRST (above bubbles, the Convo contract order) parses identically', () => {
  const r = parseReply('{"confidence_level":25,"bubbles":[{"text":"which deal do you mean?"}]}');
  assert.equal(r.confidenceLevel, 25);
  assert.equal(r.legacyText, 'which deal do you mean?');
  // and an empty tool-only envelope with leading confidence still yields null text + the number
  const t = parseReply('{"confidence_level":85,"bubbles":[]}');
  assert.equal(t.legacyText, null);
  assert.equal(t.confidenceLevel, 85);
});

test('confidence_level 0 is kept (not treated as absent)', () => {
  assert.equal(parseReply('{"bubbles":[{"text":"no idea honestly"}],"confidence_level":0}').confidenceLevel, 0);
});

test('confidence_level is rounded and clamped to 0..100', () => {
  assert.equal(parseReply('{"bubbles":[{"text":"a"}],"confidence_level":150}').confidenceLevel, 100);
  assert.equal(parseReply('{"bubbles":[{"text":"a"}],"confidence_level":-5}').confidenceLevel, 0);
  assert.equal(parseReply('{"bubbles":[{"text":"a"}],"confidence_level":72.6}').confidenceLevel, 73);
  assert.equal(parseReply('{"bubbles":[{"text":"a"}],"confidence_level":"80"}').confidenceLevel, 80);
});

test('a missing or non-numeric confidence_level is undefined but the bubbles still parse', () => {
  assert.equal(parseReply('{"bubbles":[{"text":"a"}]}').confidenceLevel, undefined);
  const bad = parseReply('{"bubbles":[{"text":"a"}],"confidence_level":"high"}');
  assert.equal(bad.confidenceLevel, undefined);
  assert.equal(bad.legacyText, 'a');
});

test('confidence_level does not leak into the bubble text or the bridged output', () => {
  assert.equal(normalizeLlmText('{"bubbles":[{"text":"done"}],"confidence_level":88}'), 'done');
});

test('parseReply on non-JSON prose yields no confidence, raw text passthrough', () => {
  const r = parseReply('just a normal reply');
  assert.equal(r.legacyText, 'just a normal reply');
  assert.equal(r.confidenceLevel, undefined);
});

// ── bracketed-prose false positives (the critical bugs Fable caught) ──────────────────────────

test('a legacy [[re:N]]-tagged --- reply (not-yet-flipped persona) passes through UNCHANGED', () => {
  // THE rollout-safety case: this is live traffic today. Must NOT be swallowed into a tool-only turn.
  const raw = '[[re:2]]owner is the delgado trust\n---\nwant the full record?';
  assert.equal(parseBubblesJson(raw), null);
  assert.equal(normalizeLlmText(raw), raw);
});

test('prose with a bracketed citation/token is not mistaken for an envelope', () => {
  for (const raw of [
    'grabbed the tax records [1] want a summary?',
    'i marked it [done] for you',
    'he wrote "definately" [sic] in the addendum',
  ]) {
    assert.equal(parseBubblesJson(raw), null, `should not parse: ${raw}`);
    assert.equal(normalizeLlmText(raw), raw);
  }
});

test('prose with a bracketed dollar range is left intact, never chopped into $1 / $2 / 000', () => {
  const raw = '[$1,800 - $2,000] is the range i found';
  assert.equal(parseBubblesJson(raw), null);
  assert.equal(normalizeLlmText(raw), raw);
});

test('two envelopes joined by a newline (multi text-block) merge into one reply', () => {
  const raw = '{"bubbles":[{"text":"a"}]}\n{"bubbles":[{"text":"b"}]}';
  assert.equal(normalizeLlmText(raw), 'a\n---\nb');
});

test('normalize is idempotent: re-normalizing bridge output does not swallow the [[re:N]] tag', () => {
  const once = normalizeLlmText('{"bubbles":[{"text":"owner is the trust","re":2},{"text":"more?"}]}')!;
  assert.equal(normalizeLlmText(once), once);
});

test('prose-wrapped truncated envelope is rescued from the first brace', () => {
  const raw = 'Sure! {"bubbles":[{"text":"done and du';
  const out = normalizeLlmText(raw);
  assert.ok(out && out.startsWith('done and du'), `got: ${JSON.stringify(out)}`);
});

// ── cap keeps the LAST bubble (where the link/question lives) ─────────────────────────────────

test('over-cap: the final bubble (e.g. a consent link) survives the cap', () => {
  const bubbles = Array.from({ length: MAX_BUBBLES + 3 }, (_, i) => ({ text: `filler ${i}` }));
  bubbles.push({ text: 'tap to connect: https://consent.example.com/abc' });
  const out = normalizeLlmText(JSON.stringify({ bubbles }))!;
  assert.ok(out.includes('https://consent.example.com/abc'), 'the link bubble must not be dropped');
  assert.equal(out.split('\n---\n').length, MAX_BUBBLES);
});

// ── round-trip documentation (behavior is intentional, pin it) ───────────────────────────────

test('a bubble text that itself contains --- re-splits downstream (documented behavior)', () => {
  const legacy = normalizeLlmText('{"bubbles":[{"text":"a --- b"}]}')!;
  assert.deepEqual(splitIntoBubbles(legacy), ['a', 'b']);
});

test('a bubble the model overpacked is still split by the 20-word backstop', () => {
  // JSON parses fine, but the single text is a 24-word wall — splitLongBubble must still fire.
  const wall = 'the option period ends march 14 so you still have your contingency rights until then and i can pull the exact contract language for you';
  const legacy = normalizeLlmText(JSON.stringify({ bubbles: [{ text: wall }] }))!;
  const out = splitIntoBubbles(legacy);
  const words = (s: string) => s.split(/\s+/).filter(Boolean).length;
  for (const b of out) assert.ok(words(b) <= 20, `bubble over ceiling: "${b}"`);
});
