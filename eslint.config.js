'use strict';

const js = require('@eslint/js');
const globals = require('globals');

/**
 * ESLint flat config (CommonJS — the package has no "type": "module").
 *
 * Two worlds live in this repo and they are linted differently:
 *   - server/ · electron/ · test/  → Node, CommonJS require()
 *   - public/js/                   → browser, plain <script> (one IIFE, no
 *                                    bundler, no module system)
 *
 * Rules are deliberately kept to correctness checks. Formatting is prettier's
 * job, and stylistic rules would only produce noise on a codebase this size.
 */
module.exports = [
  {
    ignores: [
      'node_modules/**',
      'release/**',
      'dist/**',
      'build/**',
      'public/vendor/**',
      'samples/**',
      // Agent git worktrees: full copies of the repo living inside it. Linting
      // them reports every finding N+1 times and drowns the real output.
      '.claude/**',
    ],
  },

  js.configs.recommended,

  {
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
    },
    linterOptions: {
      reportUnusedDisableDirectives: true,
    },
    rules: {
      // Warn, don't fail: leftover bindings are worth seeing but never worth
      // blocking a commit over. Unused catch params are idiomatic here —
      // `catch {}` is used all over for best-effort filesystem work.
      'no-unused-vars': [
        'warn',
        { args: 'none', caughtErrors: 'none', varsIgnorePattern: '^_' },
      ],
      // `try { … } catch { /* comment */ }` is the house style for optional work.
      'no-empty': ['error', { allowEmptyCatch: true }],
      eqeqeq: ['warn', 'smart'],
      'prefer-const': 'warn',
      'no-var': 'error',
      // The server prints its URL + token on boot; console is the log sink.
      'no-console': 'off',
    },
  },

  {
    files: [
      'server/**/*.js',
      'electron/**/*.js',
      'test/**/*.js',
      'scripts/**/*.js',
      'eslint.config.js',
    ],
    languageOptions: {
      globals: { ...globals.node },
    },
  },

  {
    files: ['public/js/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: {
        ...globals.browser,
        // Loaded from /vendor/vditor by index.html, not imported.
        Vditor: 'readonly',
      },
    },
    rules: {
      // no-undef is the most valuable rule here — with no bundler and no
      // module system, a mistyped helper name only shows up as a runtime
      // ReferenceError in one rarely-hit branch. It is a warning rather than
      // an error solely so that the existing outstanding hits don't block
      // `npm run lint`; treat every one of them as a bug to fix, not noise.
      'no-undef': 'warn',
    },
  },

  {
    files: ['test/**/*.js'],
    rules: {
      // Tests compile helpers lifted out of app.js — see test/helpers/.
      'no-new-func': 'off',
    },
  },
];
