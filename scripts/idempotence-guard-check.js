/*
 * Validate the save-time idempotence guard (ROADMAP P0-13) against the real
 * lute engine, with the same options public/js/app.js gives the editor.
 *
 * The guard's whole claim is: content that came out of the editor is already
 * lute-normalized, so one more round-trip must be a no-op. This script proves
 * both halves of that claim — that benign content never trips it (no false
 * alarms, the thing that would make the warning worthless) and that the two
 * known data-loss shapes always do.
 *
 *   node scripts/idempotence-guard-check.js
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');

global.window = global;
global.document = { getElementById: () => null, createElement: () => ({ style: {} }) };
require(path.join(ROOT, 'node_modules/vditor/dist/js/lute/lute.min.js'));

const Lute = global.Lute;
if (!Lute) {
  console.error('lute not loaded');
  process.exit(2);
}

const lute = Lute.New();
lute.SetJSRenderers({});
lute.SetToC(true);
lute.SetMark(true);
lute.SetSanitize(false);
lute.SetCodeSyntaxHighlight(false);
lute.SetGFMAutoLink(true);
lute.SetFootnotes(true);

const roundTrip = (md) => lute.VditorDOM2Md(lute.Md2VditorDOM(md));
const norm = (s) => String(s == null ? '' : s).replace(/\r\n/g, '\n').replace(/\s+$/, '');

// ── the guard, kept byte-identical to the app implementation ──────────────
/*
 * The check is a FIXED-POINT test on the exact bytes about to be written, not
 * a "does hop 2 differ from hop 1" test. That distinction is the whole ball
 * game, and getting it wrong makes the guard useless for the more dangerous of
 * the two bugs:
 *
 *   The buffer reaching saveDoc() is `VditorDOM2Md(<live DOM>)` — it has never
 *   been through a markdown *parse*. For a cell whose text is "a|b" the writer
 *   emits `| a|b | 2 |`, which is already broken markdown; the loss happens
 *   when that file is next parsed. So parsing it once is exactly the question
 *   "what will this file look like when reopened?", and comparing to the input
 *   is exactly "will reopening change it?".
 *
 *   Round-tripping first (i.e. testing hop2 vs hop1) throws the evidence away:
 *   hop1 has already eaten the neighbouring cell and is perfectly stable
 *   afterwards, so the guard sits silent through the data loss.
 */
function checkIdempotent(md) {
  const again = roundTrip(md);
  return { stable: norm(again) === norm(md), again };
}

/** First line whose content differs, 1-based; 0 when the texts match. */
function firstDivergentLine(a, b) {
  const la = norm(a).split('\n');
  const lb = norm(b).split('\n');
  for (let i = 0; i < Math.max(la.length, lb.length); i++) {
    if (la[i] !== lb[i]) return i + 1;
  }
  return 0;
}

// Lifted from the shipped app rather than reimplemented — a probe that agrees
// with a copy of the code proves nothing about the code that actually runs.
const { loadFunctions } = require(path.join(ROOT, 'test/helpers/extract-function.js'));
const { overflowingTableRows } = loadFunctions(['splitTableCells', 'overflowingTableRows']);

// ── corpus: everything the repo actually ships, plus hand-built shapes ─────
function collectMd(dir, acc = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name.startsWith('.')) continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) collectMd(full, acc);
    else if (/\.(md|markdown)$/i.test(ent.name)) acc.push(full);
  }
  return acc;
}

const SYNTHETIC = [
  ['plain paragraphs', 'hello **world**\n\nsecond _paragraph_ with `code`\n'],
  ['setext + atx headings', 'Title\n=====\n\n## Sub\n\ntext\n'],
  ['gfm table', '| a | b |\n| --- | --- |\n| 1 | 2 |\n'],
  ['aligned table', '| a | b |\n| :-- | --: |\n| 1 | 2 |\n'],
  ['table with inline code + link', '| a | b |\n| - | - |\n| `x` | [y](http://e.com) |\n'],
  ['table with escaped pipe', '| a | b |\n| - | - |\n| a\\|b | 2 |\n'],
  ['nested lists', '- a\n  - b\n    - c\n\n1. one\n2. two\n'],
  ['task list', '- [ ] todo\n- [x] done\n'],
  ['fenced code', '```js\nconst x = 1;\n```\n'],
  ['fence containing pipes', '```\n| not | a | table |\n```\n'],
  ['blockquote', '> quoted\n>\n> - item\n'],
  ['gfm alert', '> [!NOTE]\n> body\n'],
  ['details block', '<details>\n<summary>s</summary>\n\nbody\n\n</details>\n'],
  ['math', '$$\nE = mc^2\n$$\n\ninline $a+b$ here\n'],
  ['mermaid', '```mermaid\ngraph TD;\n  A-->B;\n```\n'],
  ['footnote', 'text[^1]\n\n[^1]: note\n'],
  ['image with spaces', '![x](<./assets/shot (1).png>)\n'],
  ['image plain', '![x](./a/b.png)\n'],
  ['figure html', '<figure><img src="a.png" width="300"><figcaption>cap</figcaption></figure>\n'],
  ['bookmark fence', '```bookmark\nurl: https://example.com/a?b=1&c=2\ntitle: 示例\n```\n'],
  ['hr + emphasis edge', '---\n\n*a* **b** ***c*** ~~d~~ ==e==\n'],
  ['html inline', 'text <b>bold</b> and <span class="x">y</span>\n'],
  ['CJK mixed', '中文**加粗**与 `代码`，以及全角标点。\n'],
  ['reference link', '[a][ref]\n\n[ref]: http://example.com\n'],
  ['autolink', 'see https://example.com/a?b=1 for more\n'],
  ['yaml front matter', '---\ntitle: t\ntags: [a, b]\n---\n\nbody\n'],
  ['hard break', 'line one  \nline two\n'],
  ['deep blockquote list', '> - a\n>   - b\n>\n> tail\n'],
  ['table then paragraph', '| a | b |\n| - | - |\n| 1 | 2 |\n\nafter table\n'],
];

const KNOWN_BAD = [
  ['pipe inside a table cell', '| a | b |\n| --- | --- |\n| a|b | 2 |\n'],
  [
    'bare html table spanning blank lines',
    '# Doc\n\n<table>\n  <tr>\n    <td rowspan="2">merged</td>\n    <td>a</td>\n  </tr>\n\n  <tr>\n    <td>b</td>\n  </tr>\n</table>\n\ntail paragraph must survive\n',
  ],
];

let fail = 0;
const falsePositives = [];

console.log('=== 1. false-positive sweep: repo markdown (as the editor would hold it) ===');
const corpus = collectMd(ROOT);
for (const file of corpus) {
  const disk = fs.readFileSync(file, 'utf8');
  // What the editor hands to saveDoc is already one hop through lute.
  const held = roundTrip(disk);
  const { stable, again } = checkIdempotent(held);
  const rel = path.relative(ROOT, file);
  if (!stable) {
    falsePositives.push(rel);
    fail++;
    console.log(`  FALSE POSITIVE ${rel} (line ${firstDivergentLine(held, again)})`);
    const a = norm(held).split('\n');
    const b = norm(again).split('\n');
    const n = firstDivergentLine(held, again) - 1;
    console.log(`      hop1: ${JSON.stringify(a[n])}`);
    console.log(`      hop2: ${JSON.stringify(b[n])}`);
  } else {
    console.log(`  ok ${rel} (${disk.length} chars)`);
  }
}

console.log('\n=== 2. false-positive sweep: synthetic shapes ===');
for (const [name, md] of SYNTHETIC) {
  const held = roundTrip(md);
  const { stable, again } = checkIdempotent(held);
  if (!stable) {
    fail++;
    console.log(`  FALSE POSITIVE ${name} @line ${firstDivergentLine(held, again)}`);
    console.log(`      in  : ${JSON.stringify(md)}`);
    console.log(`      hop1: ${JSON.stringify(held)}`);
    console.log(`      hop2: ${JSON.stringify(again)}`);
  } else {
    console.log(`  ok ${name}`);
  }
}

console.log('\n=== 3. the guard must fire on the known data-loss shapes ===');
// These are fed RAW: they are what the editor's DOM serializer emits, which is
// precisely the input saveDoc() receives. See the note on checkIdempotent.
for (const [name, md] of KNOWN_BAD) {
  const { stable, again } = checkIdempotent(md);
  if (stable) {
    fail++;
    console.log(`  MISSED ${name} — guard would stay silent`);
  } else {
    console.log(`  caught ${name} @line ${firstDivergentLine(md, again)}`);
    console.log(`      saving  (${md.length}): ${JSON.stringify(md.slice(0, 160))}`);
    console.log(`      reopens (${again.length}): ${JSON.stringify(again.slice(0, 160))}`);
  }
}

console.log('\n=== 4. naming the cause: overflowing table rows ===');
{
  const hits = overflowingTableRows(KNOWN_BAD[0][1]);
  if (hits.length !== 1 || hits[0].line !== 3) {
    fail++;
    console.log(`  FAIL expected one hit on line 3, got ${JSON.stringify(hits)}`);
  } else {
    console.log(`  line ${hits[0].line}: too many cells → ${JSON.stringify(hits[0].text)}`);
  }
  // must stay silent on every healthy shape, or the specific advice is noise
  for (const [name, md] of [...SYNTHETIC, ...corpus.map((f) => [f, fs.readFileSync(f, 'utf8')])]) {
    if (!/\|/.test(md)) continue;
    for (const src of [md, roundTrip(md)]) {
      const noise = overflowingTableRows(src);
      if (noise.length) {
        fail++;
        console.log(`  FAIL false hit in "${path.relative(ROOT, String(name))}"`);
        console.log(`      ${JSON.stringify(noise[0])}`);
      }
    }
  }
  // the html-table case has no pipe problem — it must NOT get the pipe advice
  const htmlHits = overflowingTableRows(KNOWN_BAD[1][1]);
  console.log(`  html-table case blamed on pipes: ${htmlHits.length > 0} (expected false)`);
  if (htmlHits.length) fail++;
  // and the documented remedy has to actually work: both cells survive, and
  // the guard falls silent once the editor holds the normalized form
  const remedied = roundTrip('| a | b |\n| - | - |\n| a\\|b | 2 |\n');
  const { stable: rStable, again: rAgain } = checkIdempotent(remedied);
  const keeps = /a\\\|b/.test(rAgain) && /\b2\b/.test(rAgain);
  console.log(`  remedy "a\\|b" → ${JSON.stringify(remedied)}`);
  console.log(`  guard silent after remedy: ${rStable}, keeps both cells: ${keeps}`);
  if (!rStable || !keeps) {
    fail++;
    console.log(`  FAIL remedy does not hold: ${JSON.stringify(rAgain)}`);
  }
}

console.log('\n=== 4b. column padding — the main false-positive risk ===');
/*
 * lute's markdown writer pads table cells to the widest entry in each column.
 * If the editor's DOM serializer did NOT pad the same way, the guard would fire
 * on every document containing a table with uneven columns — i.e. most of them.
 * Both paths run the same renderer, so they agree here; the live check in the
 * running app (scratchpad/test-guard.js) is what proves it end to end.
 */
for (const [name, md] of [
  ['even columns', '| a | b |\n| - | - |\n| 1 | 2 |\n'],
  ['uneven columns', '| a | bbbbbb |\n| - | - |\n| 1111 | 2 |\n'],
  ['CJK width', '| 列 | 说明文字 |\n| - | - |\n| 一 | 二 |\n'],
]) {
  const padded = roundTrip(md);
  const { stable } = checkIdempotent(padded);
  console.log(`  ${name}: padded=${JSON.stringify(padded.split('\n')[0])} stable=${stable}`);
  if (!stable) {
    fail++;
    console.log('  FAIL padding is not a fixed point');
  }
}

console.log('\n=== 5. cost of one guard run ===');
{
  const big = fs.readFileSync(path.join(ROOT, 'ROADMAP.md'), 'utf8');
  const sizes = [1, 8, 40];
  for (const mult of sizes) {
    const md = Array(mult).fill(big).join('\n\n');
    const held = roundTrip(md);
    const t0 = process.hrtime.bigint();
    checkIdempotent(held);
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    console.log(`  ${String(held.length).padStart(7)} chars → ${ms.toFixed(1)} ms`);
  }
}

console.log(
  fail === 0
    ? '\nGUARD OK — no false positives, both loss cases caught, repair validated'
    : `\n${fail} PROBLEM(S)`
);
process.exit(fail ? 1 : 0);
