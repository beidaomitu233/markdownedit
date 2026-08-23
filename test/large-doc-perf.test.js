'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const { loadFunctions, APP_JS } = require('./helpers/extract-function.js');

const { countChars } = loadFunctions(['countChars']);

/*
 * Large-document performance regression guards.
 *
 * The original freeze: every keystroke serialized the whole document through
 * lute (getValue), the outline pass serialized it a second time 200ms later,
 * and the status bar allocated a whitespace-stripped copy of the entire text —
 * all O(document) work on the input path. The fixes live in app.js's hot
 * pipeline; these tests pin the pure parts and the wiring so the O(1)-per-
 * keystroke shape cannot silently regress.
 */

test('countChars: matches the old replace(/\\s+/g,"").length semantics', () => {
  // Same numbers the status bar used to show, without the full-string copy.
  const samples = [
    '',
    'hello world',
    '你好世界',
    'a \t\n b  c',
    '混合 text 文档 123\n\n## 标题',
  ];
  for (const s of samples) {
    assert.equal(countChars(s), s.replace(/\s+/g, '').length, JSON.stringify(s));
  }
});

test('countChars: counts astral characters as single characters (for..of)', () => {
  assert.equal(countChars('𝕏'.repeat(3)), 3);
});

test('countChars: runs a 50k-char document well under a frame budget', () => {
  const doc = ('汉字内容段落。 '.repeat(4000) + '\n').slice(0, 50000);
  const started = process.hrtime.bigint();
  countChars(doc);
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  // The old implementation measured ~4ms here; the guard is generous because
  // CI machines vary, but an accidental regex-copy-plus-second-pass would
  // still be nowhere near this ceiling.
  assert.ok(ms < 100, `countChars took ${ms.toFixed(1)}ms on 50k chars`);
});

test('updateOutlineFromDoc parses from the shared buffer, not a second getValue', () => {
  const src = fs.readFileSync(APP_JS, 'utf8');
  assert.ok(
    /function updateOutlineFromDoc/.test(src),
    'outline refresh consumes flushed bytes'
  );
  // The outline function must not call markdownFromPane itself; serialization
  // happens once in schedulePaneFlush/flushDoc and updateOutline (open path).
  const fnSrc = src.slice(
    src.indexOf('function updateOutlineFromDoc'),
    src.indexOf('function updateOutline(')
  );
  assert.ok(!fnSrc.includes('markdownFromPane'), 'no second serialization in outline');
});

test('the per-keystroke input path must not serialize the document', () => {
  const src = fs.readFileSync(APP_JS, 'utf8');
  const start = src.indexOf('function onVditorInput');
  const end = src.indexOf('function markDocChanged');
  const fnSrc = src.slice(start, end);
  assert.ok(fnSrc.includes('inputDirty = true'), 'input marks the buffer stale');
  assert.ok(
    !fnSrc.includes('markdownFromPane'),
    'onVditorInput must not call markdownFromPane per keystroke'
  );
  // markDocChanged drives the deferred flush; its draft write must observe
  // flushed bytes.
  const markSrc = src.slice(src.indexOf('function markDocChanged'), src.length);
  assert.ok(markSrc.includes('flushDoc(doc)'), 'draft timer flushes before writing');
});

test('saveDoc flushes stale buffers before the round-trip guard reads them', () => {
  const src = fs.readFileSync(APP_JS, 'utf8');
  const saveSrc = src.slice(src.indexOf('async function saveDoc'), src.length);
  const head = saveSrc.slice(0, saveSrc.indexOf('\n  }\n'));
  assert.ok(head.includes('flushDoc(doc)'), 'save sees exactly what is on screen');
});
