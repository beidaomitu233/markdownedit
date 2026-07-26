/* Round-trip markdown through the real lute engine the editor uses, with the
   same options as public/js/app.js, to confirm claimed data-loss cases. */
global.window = global;
global.document = { getElementById: () => null, createElement: () => ({ style: {} }) };
require('D:/AIBuilder/markdowedit/node_modules/vditor/dist/js/lute/lute.min.js');

const Lute = global.Lute;
if (!Lute) { console.error('lute not loaded'); process.exit(2); }

const lute = Lute.New();
lute.SetJSRenderers({});
// mirror public/js/app.js preview.markdown options
lute.SetToC(true);
lute.SetMark(true);
lute.SetSanitize(false);
lute.SetCodeSyntaxHighlight(false);
lute.SetGFMAutoLink(true);
lute.SetFootnotes(true);

function roundTrip(md) {
  const dom = lute.Md2VditorDOM(md);
  return lute.VditorDOM2Md(dom);
}

const norm = (s) => String(s).replace(/\r\n/g, '\n').replace(/\n+$/, '');

let fail = 0;
function probe(name, md, { expectLossless = true } = {}) {
  let out1, out2;
  try {
    out1 = roundTrip(md);
    out2 = roundTrip(out1);
  } catch (e) {
    console.log(`ERROR ${name}: ${e.message}`);
    fail++;
    return;
  }
  const lossless = norm(out1) === norm(md);
  const idempotent = norm(out2) === norm(out1);
  const lostChars = md.length - out1.length;
  const status = lossless ? 'LOSSLESS' : idempotent ? 'CHANGED(stable)' : 'CHANGED(unstable)';
  const bad = expectLossless && !lossless;
  if (bad) fail++;
  console.log(`\n--- ${name}: ${status}${bad ? '  <<< PROBLEM' : ''}`);
  if (!lossless) {
    console.log(`    in  (${md.length}): ${JSON.stringify(md.slice(0, 200))}`);
    console.log(`    out (${out1.length}): ${JSON.stringify(out1.slice(0, 200))}`);
    if (lostChars > 0) console.log(`    *** ${lostChars} characters shorter ***`);
  }
}

console.log('=== the claimed data-loss case: bare HTML table spanning blank lines ===');
probe('html table with blank lines', [
  '# Doc',
  '',
  '<table>',
  '  <tr>',
  '    <td rowspan="2">merged</td>',
  '    <td>a</td>',
  '  </tr>',
  '',
  '  <tr>',
  '    <td>b</td>',
  '  </tr>',
  '</table>',
  '',
  'tail paragraph must survive',
].join('\n'));

probe('html table without blank lines', [
  '# Doc',
  '',
  '<table>',
  '  <tr><td rowspan="2">merged</td><td>a</td></tr>',
  '  <tr><td>b</td></tr>',
  '</table>',
  '',
  'tail paragraph must survive',
].join('\n'));

console.log('\n=== candidate carriers for Lark-style blocks ===');
probe('fenced bookmark block', [
  '# Doc',
  '',
  '```bookmark',
  'url: https://example.com/a?b=1&c=2',
  'title: 示例站点（中文标题）',
  'desc: 一段描述，含全角标点。',
  '```',
  '',
  'after',
].join('\n'));

probe('GFM alert callout', [
  '> [!NOTE]',
  '> 这是提示内容',
  '>',
  '> - 列表项',
  '',
  'after',
].join('\n'));

probe('details/summary toggle', [
  '<details>',
  '<summary>点击展开</summary>',
  '',
  '内部 **markdown** 内容',
  '',
  '</details>',
  '',
  'after',
].join('\n'));

probe('remark-directive style (expected NOT to work)', [
  ':::callout{type=info}',
  '内容',
  ':::',
  '',
  'after',
].join('\n'), { expectLossless: false });

probe('code fence with info metadata (expected lossy)', [
  '```js title="app.js" {2-3}',
  'const x = 1;',
  '```',
].join('\n'), { expectLossless: false });

console.log('\n=== other round-trip sanity ===');
probe('math block', ['$$', 'E = mc^2', '$$', '', 'after'].join('\n'));
probe('mermaid block', ['```mermaid', 'graph TD;', '  A-->B;', '```', '', 'after'].join('\n'));
probe('gfm table', ['| a | b |', '| --- | --- |', '| 1 | 2 |', '', 'after'].join('\n'));
probe('image with parens filename', ['![x](<./assets/shot (1).png>)', '', 'after'].join('\n'));

console.log(fail === 0 ? '\nNo unexpected losses' : `\n${fail} PROBLEM CASE(S)`);
process.exit(0);
