import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';

const web = new URL('../web/', import.meta.url);
const read = name => readFileSync(new URL(name, web), 'utf8');
const version = name => read(name).match(/^const VERSION = '(.+?)';/m)[1];

test('app.js and sw.js have the same version', () => {
  assert.equal(version('app.js'), version('sw.js'));
});

test('sw.js saves every file the app needs, and no others', () => {
  const [, list] = read('sw.js').match(/^const FILES = \[(.+?)\];/ms);
  const saved = list.match(/'.+?'/g).map(name => name.slice(1, -1));
  const notNeeded = ['sw.js', 'Attacca.html', 'screenshot.webp'];
  const files = readdirSync(web, { recursive: true })
    .filter(name => statSync(new URL(name, web)).isFile() && !notNeeded.includes(name))
    .map(name => (name === 'index.html' ? './' : name));   // the app opens at the folder's address
  assert.deepEqual(saved.sort(), files.sort());
});
