// Tests for web/sw.js, the offline copy. Run from the repo root: node --test tests/*.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { VERSION } from '../web/js/version.js';

const web = new URL('../web/', import.meta.url);
const sw = readFileSync(new URL('sw.js', web), 'utf8');

// In web/, but not needed to run the app offline.
const NOT_SAVED = ['sw.js', 'Attacca.html', 'screenshot.webp'];

test('sw.js and js/version.js have the same version', () => {
  assert.equal(sw.match(/^const VERSION = '(.+)';$/m)?.[1], VERSION);
});

test('sw.js saves every file of the app, and nothing that is gone', () => {
  const list = sw.match(/^const FILES = \[(.*?)\];$/ms)[1];
  const saved = [...list.matchAll(/'(.+?)'/g)].map(m => m[1]);
  const files = readdirSync(web, { recursive: true })
    .filter(f => statSync(new URL(f, web)).isFile() && !NOT_SAVED.includes(f))
    .map(f => (f === 'index.html' ? './' : f));            // the app opens at the folder's address
  assert.deepEqual(saved.sort(), files.sort());
});
