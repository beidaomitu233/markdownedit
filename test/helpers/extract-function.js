'use strict';

const fs = require('fs');
const path = require('path');

/**
 * public/js/app.js is one big IIFE loaded by a plain <script> tag: it has no
 * module system and exports nothing, and the frontend has no bundler. Rewriting
 * it into modules just to make it testable would touch every line of a file
 * that feature work is actively changing, so instead the pure helpers are
 * lifted out of the source text and evaluated in isolation.
 *
 * The point of doing it this way (rather than copying the functions into the
 * test) is that the test runs the shipped implementation — if app.js changes,
 * the test sees the change instead of silently drifting from it.
 */

const APP_JS = path.join(__dirname, '..', '..', 'public', 'js', 'app.js');

// A `/` starts a regex literal only where a value is expected. Tracking the
// previous significant token is enough to tell `a / b` from `.exec(/re/)`.
const REGEX_ALLOWED_AFTER = new Set([
  '',
  '(',
  ',',
  '=',
  ':',
  '[',
  '!',
  '&',
  '|',
  '?',
  '{',
  '}',
  ';',
  '+',
  '-',
  '*',
  '%',
  '<',
  '>',
  '~',
  '^',
  'return',
  'typeof',
  'case',
  'in',
  'of',
  'new',
  'delete',
  'do',
  'else',
  'instanceof',
  'void',
  'yield',
  'await',
]);

function skipQuoted(src, start) {
  const quote = src[start];
  for (let i = start + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === quote) return i;
  }
  throw new Error(`Unterminated string starting at index ${start}`);
}

function skipRegex(src, start) {
  let inClass = false;
  for (let i = start + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '[') inClass = true;
    else if (ch === ']') inClass = false;
    else if (ch === '/' && !inClass) return i;
    else if (ch === '\n') break;
  }
  throw new Error(`Unterminated regex starting at index ${start}`);
}

/** Index of the `}` matching the `{` at `openIndex`. */
function matchBrace(src, openIndex) {
  let depth = 0;
  let prev = '';
  for (let i = openIndex; i < src.length; i++) {
    const ch = src[i];
    const next = src[i + 1];

    if (ch === '/' && next === '/') {
      const nl = src.indexOf('\n', i);
      i = nl === -1 ? src.length : nl;
      continue;
    }
    if (ch === '/' && next === '*') {
      const end = src.indexOf('*/', i + 2);
      i = end === -1 ? src.length : end + 1;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      i = skipQuoted(src, i);
      prev = 'str';
      continue;
    }
    if (ch === '/' && REGEX_ALLOWED_AFTER.has(prev)) {
      i = skipRegex(src, i);
      prev = 'regex';
      continue;
    }

    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) return i;
    }

    if (!/\s/.test(ch)) {
      if (/[A-Za-z_$]/.test(ch)) {
        const word = /[A-Za-z0-9_$]+/.exec(src.slice(i))[0];
        prev = word;
        i += word.length - 1;
      } else {
        prev = ch;
      }
    }
  }
  throw new Error(`Unbalanced braces from index ${openIndex}`);
}

/** Source text of a top-level `function <name>(…) {…}` declaration. */
function extractSource(name, filePath = APP_JS) {
  const src = fs.readFileSync(filePath, 'utf8');
  const decl = new RegExp(`(^|\\n)\\s*function\\s+${name}\\s*\\(`).exec(src);
  if (!decl) throw new Error(`function ${name} not found in ${filePath}`);
  const start = src.indexOf('function', decl.index);
  const bodyStart = src.indexOf('{', src.indexOf(')', start));
  const bodyEnd = matchBrace(src, bodyStart);
  return src.slice(start, bodyEnd + 1);
}

/**
 * Compile one or more helpers out of app.js into real callables.
 * All names are compiled into the same scope so helpers may call each other.
 * @param {string[]} names
 * @param {string} [filePath]
 * @returns {Record<string, Function>}
 */
function loadFunctions(names, filePath = APP_JS) {
  const sources = names.map((n) => extractSource(n, filePath)).join('\n');
  const factory = new Function(`'use strict';\n${sources}\nreturn { ${names.join(', ')} };`);
  return factory();
}

module.exports = { APP_JS, extractSource, loadFunctions, matchBrace };
