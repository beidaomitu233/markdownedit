'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..');
const DIRS = ['server', 'electron', 'public/js', 'test'];

function collect(dir, acc = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) collect(full, acc);
    else if (ent.name.endsWith('.js')) acc.push(full);
  }
  return acc;
}

const files = [
  ...DIRS.flatMap((d) => collect(path.join(ROOT, d))),
  path.join(ROOT, 'eslint.config.js'),
];

// The frontend has no build step, so nothing else would catch a syntax error in
// public/js/app.js before it reaches a user as a blank window.
test('all project JavaScript parses', () => {
  for (const file of files) {
    const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    assert.equal(res.status, 0, `${path.relative(ROOT, file)}\n${res.stderr}`);
  }
});

test('no CDN / remote URLs sneak into the shipped frontend', () => {
  // Offline-first is a hard rule: everything must load from the local server.
  const suspicious = /(https?:)?\/\/(cdn\.|unpkg\.com|jsdelivr|googleapis\.com|cdnjs)/i;
  const cssDir = path.join(ROOT, 'public', 'css');
  const targets = [
    path.join(ROOT, 'public', 'index.html'),
    path.join(ROOT, 'public', 'js', 'app.js'),
    ...fs
      .readdirSync(cssDir)
      .filter((f) => f.endsWith('.css'))
      .map((f) => path.join(cssDir, f)),
  ];
  for (const file of targets) {
    const src = fs.readFileSync(file, 'utf8');
    const hit = suspicious.exec(src);
    assert.equal(hit, null, `${path.relative(ROOT, file)} references ${hit && hit[0]}`);
  }
});

test('no inline <script> or inline event handlers in index.html (CSP)', () => {
  const raw = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  // Comments discuss inline scripts by name — strip them, or the prose trips
  // the very check it is explaining.
  const html = raw.replace(/<!--[\s\S]*?-->/g, '');
  // script-src is 'self' plus one hashed vditor asset; an inline script or an
  // onclick="" attribute would be blocked at runtime, silently.
  assert.equal(/<script(?![^>]*\ssrc=)[^>]*>/i.test(html), false, 'inline <script> found');
  assert.equal(/\son[a-z]+\s*=\s*["']/i.test(html), false, 'inline event handler found');
});

test('release version, GitHub provider, and update UI stay wired together', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  assert.equal(pkg.version, lock.version);
  assert.equal(pkg.version, lock.packages[''].version);
  assert.equal(pkg.build.publish[0].provider, 'github');
  assert.match(pkg.repository.url, /^https:\/\/github\.com\//);

  const main = fs.readFileSync(path.join(ROOT, 'electron', 'main.js'), 'utf8');
  const preload = fs.readFileSync(path.join(ROOT, 'electron', 'preload.js'), 'utf8');
  const html = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.match(main, /api\.github\.com\/repos\/\$\{UPDATE_REPOSITORY\}\/releases\/latest/);
  assert.match(preload, /desktop:update-status/);
  assert.match(html, /id="settings-version"/);
  assert.match(html, /id="update-progress-bar"/);
});
