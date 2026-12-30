import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLibrary, find, missingText, opusLength, readPlaylist, trail } from '../web/library.js';

// A file as Safari hands it over: its path starts with the picked folder's name.
const file = (path, text = '') => ({ name: path.split('/').at(-1), webkitRelativePath: path, text: async () => text });
const build = (...files) => buildLibrary(files, new Set(['flac', 'opus', 'm4a', 'mp3']));
const names = items => items.map(item => item.name);

const music = () => build(
  file('Music/Classical/Bach/01 - Pre\u0301lude.flac'),    // é as two characters, as iCloud may write it
  file('Music/Classical/Bach/02 - Allemande.FLAC'),
  file('Music/Classical/Satie/Track 10.opus'),
  file('Music/Classical/Satie/Track 2.opus'),
  file('Music/Classical/Satie/.hidden.opus'),
  file('Music/Classical/notes.txt'),
  file('Music/.Trash/old.mp3'),
  file('Music/Pictures/cover.jpg'),
  file('Music/Jazz/So What.m4a'),
  file('Music/Evening.m3u8', '#EXTM3U\n#EXTINF:-1,Track 10\nClassical/Satie/Track 10.opus\nJazz/So What.m4a\n' +
    'Classical/Bach/01 - Prélude.flac\nJazz/Gone.m4a\n'),
  file('Music/Late.m3u', '\uFEFF#EXTM3U\r\nJazz\\So What.m4a\r\n./Jazz/So What.m4a\r\n/Jazz/So What.m4a\r\n'),
  file('Music/Classical/Mixed.m3u8', 'Satie/Track 2.opus\n../Jazz/So What.m4a\n../../Outside.mp3\n'),
);
async function playlist(root, key) {
  const list = find(root, key);
  await readPlaylist(list, root);
  return list;
}

test('files become folders, playlists and tracks, in natural order, without hidden or other files', () => {
  const root = music();
  assert.deepEqual([root.title, names(root.folders), names(root.playlists)],
    ['Music', ['Classical', 'Jazz'], ['Evening.m3u8', 'Late.m3u']]);
  const satie = find(root, '/Classical/Satie');
  assert.deepEqual(names(satie.tracks), ['Track 2.opus', 'Track 10.opus']);
  assert.deepEqual(names(trail(satie.tracks[0])), ['Music', 'Classical', 'Satie', 'Track 2.opus']);
  assert.equal(satie.tracks[0].title, 'Track 2');
  assert.equal(find(root, '/Classical/Bach').tracks.length, 2);
});

test('items are found by key in either form of é; anything else is not found', () => {
  const root = music();
  assert.equal(find(root, '/Classical/Bach/01 - Prélude.flac'), find(root, '/Classical/Bach/01 - Pre\u0301lude.flac'));
  assert.equal(find(root, ''), root);
  assert.equal(find(root, '/Gone'), undefined);
});

test('iCloud Drive shows by its name; a folder without music holds only itself', () => {
  assert.equal(build(file('com~apple~CloudDocs/a.mp3')).title, 'iCloud Drive');
  assert.equal(build(file('Photos/Trip/a.jpg')).items.size, 1);
});

test('a playlist keeps its own order and counts what is missing', async () => {
  const root = music(), list = await playlist(root, '/Evening.m3u8');
  assert.deepEqual(list.tracks.map(t => t.title.normalize('NFC')), ['Track 10', 'So What', '01 - Prélude']);
  assert.equal(missingText(list, root),
    '1 track in "Evening" could not be found. It may have been moved or deleted, or be outside the folder you opened.');
});

test('a playlist from another program: BOM, Windows line ends, backslashes, repeats', async () => {
  const list = await playlist(music(), '/Late.m3u');
  assert.deepEqual([names(list.tracks), list.missing], [['So What.m4a', 'So What.m4a', 'So What.m4a'], 0]);
});

test('paths start at the playlist; those above the picked folder are outside', async () => {
  const root = music(), list = await playlist(root, '/Classical/Mixed.m3u8');
  assert.deepEqual([names(list.tracks), list.missing, list.outside], [['Track 2.opus', 'So What.m4a'], 1, 1]);
  assert.match(missingText(list, root), /^1 track in "Mixed" is outside Music, the folder you opened/);

  const low = build(file('Classical/Mixed.m3u8', '../Jazz/So What.m4a\n'));
  assert.equal(missingText(await playlist(low, '/Mixed.m3u8'), low), 'The tracks in "Mixed" are outside ' +
    'Classical, the folder you opened. Tap Classical at the top and open a folder higher up.');
});

// An Ogg page: a 27-byte header, a table of segment lengths, then the data.
function page(samples, data, stream = 7) {
  const segments = [...Array(Math.floor(data.length / 255)).fill(255), data.length % 255];
  const head = Buffer.alloc(27);
  head.write('OggS');
  head.writeBigInt64LE(BigInt(samples), 6);
  head.writeUInt32LE(stream, 14);
  head[26] = segments.length;
  return Buffer.concat([head, Buffer.from(segments), data]);
}
function firstPage(name, leadIn) {
  const data = Buffer.alloc(19);
  data.write(name);
  data.writeUInt16LE(leadIn, 10);
  return page(0, data);
}

test('the length of an Opus file comes from its last page', async () => {
  const sound = Buffer.alloc(60000);
  const pages = [firstPage('OpusHead', 312), page(48000, sound), page(190 * 48000 + 312, sound)];
  const length = (...more) => opusLength(new Blob([...pages, ...more]));
  assert.equal(await length(), 190);
  assert.equal(await length(page(-1, Buffer.alloc(9))), 190);   // no sound ends in this page
  assert.equal(await length(page(5, Buffer.alloc(9), 8)), 190);   // another stream
});

test('other files give no length', async () => {
  for (const parts of [[], ['ID3'.padEnd(200000, 'x')], [firstPage('vorbis', 0), page(48000, Buffer.alloc(99))]]) {
    assert.equal(await opusLength(new Blob(parts)), 0);
  }
});
