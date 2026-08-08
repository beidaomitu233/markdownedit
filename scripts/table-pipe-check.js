/* Does typing a "|" inside a table cell destroy the neighbouring cell?
   Simulates what the editor does on every keystroke: take the live DOM,
   edit the cell text, hand the DOM back to lute. */
global.window = global;
global.document = { getElementById: () => null, createElement: () => ({ style: {} }) };
require('D:/AIBuilder/markdowedit/node_modules/vditor/dist/js/lute/lute.min.js');

const lute = global.Lute.New();
lute.SetJSRenderers({});
lute.SetSanitize(false);
lute.SetGFMAutoLink(true);

const SRC = ['| 列A | 列B |', '| --- | --- |', '| 1 | 2 |', '', '尾部段落'].join('\n');

console.log('source markdown:');
console.log(SRC);
console.log('\n--- baseline round-trip (no edit) ---');
const dom0 = lute.Md2VditorDOM(SRC);
console.log(JSON.stringify(lute.VditorDOM2Md(dom0)));

// Simulate the user typing into the first body cell: "1" -> "a|b"
// (the editor hands lute the mutated DOM; it does not re-serialise markdown itself)
function editFirstBodyCell(dom, newText) {
  // first <td> after the header row
  const tdIdx = dom.indexOf('<td');
  if (tdIdx === -1) return null;
  const open = dom.indexOf('>', tdIdx) + 1;
  const close = dom.indexOf('</td>', open);
  return dom.slice(0, open) + newText + dom.slice(close);
}

for (const typed of ['a|b', 'a', 'x|y|z', 'a\\|b']) {
  const mutated = editFirstBodyCell(dom0, typed);
  if (!mutated) { console.log('could not locate <td>'); break; }
  const out = lute.VditorDOM2Md(mutated);
  const keepsSecondCell = /\|\s*2\s*\|/.test(out);
  console.log(`\n--- typed ${JSON.stringify(typed)} into cell 1 ---`);
  console.log(out.trim());
  console.log(keepsSecondCell ? '    neighbour cell "2": PRESERVED' : '    neighbour cell "2": *** LOST ***');
}

console.log('\n--- for reference, the raw DOM lute produced ---');
console.log(dom0.slice(0, 400));
process.exit(0);
