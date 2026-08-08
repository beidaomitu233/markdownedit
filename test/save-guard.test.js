'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { loadFunctions } = require('./helpers/extract-function.js');

const {
  splitTableCells,
  overflowingTableRows,
  firstDivergentLine,
  guardExcerpt,
  guardNormalize,
  guardCauseText,
} = loadFunctions([
  'splitTableCells',
  'overflowingTableRows',
  'firstDivergentLine',
  'guardExcerpt',
  'guardNormalize',
  'guardCauseText',
]);

/*
 * These back the save guard (ROADMAP P0-13). The engine half of it — that
 * ordinary documents survive a round-trip untouched while the two known
 * data-loss shapes do not — needs the real 3.8 MB lute binary and lives in
 * scripts/idempotence-guard-check.js; what is unit-testable is the part that
 * turns a detected difference into an accurate accusation.
 */

test('splitTableCells: splits on bare pipes, keeps escaped ones', () => {
  assert.deepEqual(splitTableCells('| a | b |'), [' a ', ' b ']);
  assert.deepEqual(splitTableCells('| a\\|b | 2 |'), [' a\\|b ', ' 2 ']);
  // the shape that loses data: three cells written into a two-column table
  assert.deepEqual(splitTableCells('| a|b | 2 |'), [' a', 'b ', ' 2 ']);
});

test('splitTableCells: tolerates missing outer delimiters', () => {
  assert.deepEqual(splitTableCells('a | b'), ['a ', ' b']);
});

test('overflowingTableRows: flags a row wider than its table', () => {
  const md = '| a | b |\n| --- | --- |\n| a|b | 2 |\n';
  assert.deepEqual(overflowingTableRows(md), [{ line: 3, text: '| a|b | 2 |' }]);
});

test('overflowingTableRows: silent on healthy tables', () => {
  for (const md of [
    '| a | b |\n| --- | --- |\n| 1 | 2 |\n',
    '| a | b |\n| :-- | --: |\n| 1 | 2 |\n',
    '| a | b |\n| - | - |\n| a\\|b | 2 |\n',
    '| a | b |\n| - | - |\n| `x|y` | 2 |\n'.replace('x|y', 'xy'),
    'no table here | just a pipe\n',
  ]) {
    assert.deepEqual(overflowingTableRows(md), [], md);
  }
});

test('overflowingTableRows: a short row is fine, only excess counts', () => {
  // GFM pads missing cells silently; nothing is lost, so nothing to warn about.
  assert.deepEqual(overflowingTableRows('| a | b | c |\n| - | - | - |\n| 1 |\n'), []);
});

test('overflowingTableRows: ignores pipes inside fenced code', () => {
  const md = ['| a | b |', '| - | - |', '| 1 | 2 |', '', '```', '| x|y | z |', '```', ''].join('\n');
  assert.deepEqual(overflowingTableRows(md), []);
});

test('overflowingTableRows: a table ends at the first non-row line', () => {
  // Otherwise a later, unrelated pipe line would be judged against a stale
  // column count from a table further up the document.
  const md = ['| a | b |', '| - | - |', '| 1 | 2 |', '', 'prose | with | pipes', ''].join('\n');
  assert.deepEqual(overflowingTableRows(md), []);
});

test('overflowingTableRows: finds every bad row in a longer table', () => {
  const md = ['| a | b |', '| - | - |', '| 1 | 2 |', '| x|y | 4 |', '| 5 | 6|7 |'].join('\n');
  assert.deepEqual(
    overflowingTableRows(md).map((h) => h.line),
    [4, 5]
  );
});

test('firstDivergentLine: 1-based, 0 when identical', () => {
  assert.equal(firstDivergentLine('a\nb\nc', 'a\nb\nc'), 0);
  assert.equal(firstDivergentLine('a\nb\nc', 'a\nX\nc'), 2);
  // a truncated tail is the html-table failure mode; it must not report 0
  assert.equal(firstDivergentLine('a\nb\nc', 'a\nb'), 3);
  assert.equal(firstDivergentLine('', 'a'), 1);
});

test('guardNormalize: CRLF and trailing whitespace are not differences', () => {
  assert.equal(guardNormalize('a\r\nb\n\n\n'), 'a\nb');
  assert.equal(guardNormalize(null), '');
  assert.equal(guardNormalize(undefined), '');
});

test('guardExcerpt: numbered window around the line, ellipsis only when clipped', () => {
  const text = Array.from({ length: 20 }, (_, i) => `L${i + 1}`).join('\n');
  const out = guardExcerpt(text, 10, 2);
  assert.equal(out, '…\n8  L8\n9  L9\n10  L10\n11  L11\n12  L12\n…');
  // no leading ellipsis when the window already starts at the top
  assert.match(guardExcerpt(text, 1, 2), /^1 {2}L1\n/);
  // no trailing ellipsis when it reaches the end
  assert.match(guardExcerpt(text, 20, 2), /20 {2}L20$/);
});

test('guardExcerpt: line 0 (no divergence found) does not throw or go negative', () => {
  assert.doesNotThrow(() => guardExcerpt('a\nb\nc', 0, 2));
});

test('guardCauseText: names the pipe rows and the exact remedy', () => {
  const msg = guardCauseText({
    pipeRows: [{ line: 3 }, { line: 7 }],
    before: '| a|b | 2 |',
    lost: 4,
  });
  assert.match(msg, /3、7/);
  assert.match(msg, /\\\|/, 'must spell out the escape the user has to type');
});

test('guardCauseText: blames raw HTML only when text actually disappeared', () => {
  const html = { pipeRows: [], before: '<table>\n<tr><td>a</td></tr>\n</table>', lost: 39 };
  assert.match(guardCauseText(html), /HTML/);
  // same markup, nothing lost — fall through to the neutral wording rather
  // than accusing the HTML of something it did not do
  const reordered = { pipeRows: [], before: html.before, lost: 0 };
  assert.doesNotMatch(guardCauseText(reordered), /HTML/);
});

test('guardCauseText: pipe diagnosis wins over the HTML one', () => {
  const both = { pipeRows: [{ line: 2 }], before: '<div>| a|b | 2 |</div>', lost: 5 };
  assert.match(guardCauseText(both), /表格/);
});
