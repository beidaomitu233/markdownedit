'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { loadFunctions } = require('./helpers/extract-function.js');

// Runs the real implementation lifted out of public/js/app.js — see
// test/helpers/extract-function.js for why it is loaded this way.
const { parseHeadings } = loadFunctions(['parseHeadings']);

test('parseHeadings: levels, text and 1-based line numbers', () => {
  const md = ['# 一级', '', '## 二级', '###### 六级', '####### 七个井号不是标题'].join('\n');
  assert.deepEqual(parseHeadings(md), [
    { level: 1, text: '一级', line: 1 },
    { level: 2, text: '二级', line: 3 },
    { level: 6, text: '六级', line: 4 },
  ]);
});

test('parseHeadings: requires a space after #', () => {
  assert.deepEqual(parseHeadings('#没有空格\n# 有空格'), [{ level: 1, text: '有空格', line: 2 }]);
});

test('parseHeadings: closing hashes are trimmed', () => {
  assert.deepEqual(parseHeadings('## 标题 ##'), [{ level: 2, text: '标题', line: 1 }]);
});

test('parseHeadings: inline markup is stripped from the label', () => {
  const md = '# `code` **粗** *斜* [链接](http://x/y)';
  assert.deepEqual(parseHeadings(md), [{ level: 1, text: 'code 粗 斜 链接', line: 1 }]);
});

test('parseHeadings: headings inside fenced code blocks are ignored', () => {
  const md = [
    '# 真标题',
    '```md',
    '# 假标题',
    '## 也是假的',
    '```',
    '## 又一个真标题',
  ].join('\n');
  assert.deepEqual(parseHeadings(md), [
    { level: 1, text: '真标题', line: 1 },
    { level: 2, text: '又一个真标题', line: 6 },
  ]);
});

test('parseHeadings: tilde fences and indented fences also open a code block', () => {
  const md = ['   ~~~', '# 假标题', '   ~~~', '# 真标题'].join('\n');
  assert.deepEqual(parseHeadings(md), [{ level: 1, text: '真标题', line: 4 }]);
});

test('parseHeadings: a shorter fence does not close a longer one', () => {
  const md = ['````', '```', '# 仍在代码块内', '````', '# 真标题'].join('\n');
  assert.deepEqual(parseHeadings(md), [{ level: 1, text: '真标题', line: 5 }]);
});

test('parseHeadings: a different fence marker does not close the block', () => {
  const md = ['```', '~~~', '# 仍在代码块内', '```', '# 真标题'].join('\n');
  assert.deepEqual(parseHeadings(md), [{ level: 1, text: '真标题', line: 5 }]);
});

test('parseHeadings: YAML front matter is skipped', () => {
  const md = ['---', 'title: 文档', '# 这行在 front matter 里', '---', '# 真标题'].join('\n');
  assert.deepEqual(parseHeadings(md), [{ level: 1, text: '真标题', line: 5 }]);
});

test('parseHeadings: front matter closed with ... is skipped', () => {
  const md = ['---', 'title: 文档', '...', '## 真标题'].join('\n');
  assert.deepEqual(parseHeadings(md), [{ level: 2, text: '真标题', line: 4 }]);
});

test('parseHeadings: --- below the first line is a rule, not front matter', () => {
  const md = ['# 标题', '---', '正文'].join('\n');
  assert.deepEqual(parseHeadings(md), [{ level: 1, text: '标题', line: 1 }]);
});

test('parseHeadings: unterminated front matter swallows the document', () => {
  // Documents current behaviour: a stray leading `---` with no closer means the
  // whole file is treated as front matter, so the outline comes back empty.
  assert.deepEqual(parseHeadings('---\n# 标题'), []);
});

test('parseHeadings: CRLF input and empty/invalid input', () => {
  assert.deepEqual(parseHeadings('# A\r\n## B\r\n'), [
    { level: 1, text: 'A', line: 1 },
    { level: 2, text: 'B', line: 2 },
  ]);
  assert.deepEqual(parseHeadings(''), []);
  assert.deepEqual(parseHeadings(null), []);
  assert.deepEqual(parseHeadings(undefined), []);
});

test('parseHeadings: a heading whose text is empty after stripping is dropped', () => {
  assert.deepEqual(parseHeadings('# ``'), []);
});

test('parseHeadings: indented headings are not recognised (known limitation)', () => {
  // The regex anchors `#` at column 0, so a heading indented by up to 3 spaces
  // (still a heading per CommonMark) is missed. Pinned so a future fix is a
  // deliberate change to this expectation, not an accident.
  assert.deepEqual(parseHeadings('  # 缩进标题'), []);
});
