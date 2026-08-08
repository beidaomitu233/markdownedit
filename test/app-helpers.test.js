'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { loadFunctions } = require('./helpers/extract-function.js');

const { isMarkdownPath, mediaKindForPath, escapeHtml, encPath, fuzzyScore } = loadFunctions([
  'isMarkdownPath',
  'mediaKindForPath',
  'escapeHtml',
  'encPath',
  'fuzzyScore',
]);

test('mediaKindForPath: images, video, and audio are previewed without text decoding', () => {
  for (const p of ['a.png', 'photo.JPG', 'cover.webp', 'legacy.webg', 'icon.svg']) {
    assert.equal(mediaKindForPath(p), 'image', p);
  }
  for (const p of ['clip.mp4', 'capture.WEBM', 'legacy.avi']) {
    assert.equal(mediaKindForPath(p), 'video', p);
  }
  assert.equal(mediaKindForPath('voice.mp3'), 'audio');
  assert.equal(mediaKindForPath('readme.md'), null);
  assert.equal(mediaKindForPath('archive.zip'), null);
});

test('isMarkdownPath: only .md / .markdown / .mdx, case-insensitive', () => {
  for (const p of ['a.md', 'a.MD', 'dir/我的笔记.markdown', 'x.mdx']) {
    assert.equal(isMarkdownPath(p), true, p);
  }
  // Non-markdown must go to the plain-text editor, otherwise Vditor rewrites
  // the file as markdown on save (P0-6).
  for (const p of ['a.md.txt', 'a.js', 'a.json', 'README', '', null, undefined]) {
    assert.equal(isMarkdownPath(p), false, String(p));
  }
});

test('escapeHtml: escapes & < > " and escapes & first', () => {
  assert.equal(escapeHtml('<b>&"</b>'), '&lt;b&gt;&amp;&quot;&lt;/b&gt;');
  assert.equal(escapeHtml('&amp;'), '&amp;amp;');
  assert.equal(escapeHtml(123), '123');
});

test('escapeHtml: single quotes are left as-is (safe only in double-quoted attributes)', () => {
  assert.equal(escapeHtml("it's"), "it's");
});

test('encPath: percent-escapes the characters encodeURIComponent leaves alone', () => {
  assert.equal(encPath("a(1)!'*.png"), 'a%281%29%21%27%2A.png');
  assert.equal(encPath('图 片.png'), '%E5%9B%BE%20%E7%89%87.png');
});

test('encPath: output only ever uses the raw-URL safe alphabet', () => {
  // rawUrl() results are matched back out of the document by a regex built on
  // this alphabet, so anything outside it would break image round-tripping.
  const encoded = encPath("笔记/图 片 (1)!'*~_-.png");
  assert.match(encoded, /^[A-Za-z0-9%._~-]+$/);
});

test('fuzzyScore: subsequence match or -1', () => {
  assert.equal(fuzzyScore('notes/app.js', 'xyz'), -1);
  assert.equal(fuzzyScore('notes/app.js', ''), 0);
  assert.ok(fuzzyScore('notes/app.js', 'apjs') > 0, 'apjs should find app.js');
  assert.ok(fuzzyScore('notes/app.js', 'APP') > 0, 'matching is case-insensitive');
});

test('fuzzyScore: file name beats folder name', () => {
  assert.ok(fuzzyScore('notes/app.js', 'app') > fuzzyScore('app/notes/readme.md', 'app'));
});

test('fuzzyScore: word boundaries and consecutive runs score higher', () => {
  assert.ok(fuzzyScore('docs/my-notes.md', 'notes') > fuzzyScore('docs/mynotes.md', 'notes'));
  assert.ok(fuzzyScore('a/app.js', 'app') > fuzzyScore('a/b/c/aXpXp.js', 'app'));
});
