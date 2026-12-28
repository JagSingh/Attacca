// Tests for web/js/library.js. Run from the repo root: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildLibrary, readPlaylist, followPath, findSaved, missingText, folderName, opusLength } from '../web/js/library.js';

// A picked file as Safari hands it over: its path starts with the picked folder's name.
const file = (path, text = '') => ({ name: path.split('/').at(-1), webkitRelativePath: path, text: async () => text });
const isAudio = name => /\.(flac|opus|m4a|mp3)$/i.test(name);
const names = items => items.map(i => i.name);

const NFD_E = 'e\u0301';                                   // é as iCloud may hand it over
const library = () => buildLibrary([
  file(`Music/Classical/Bach/01 - Pr${NFD_E}lude.flac`),
  file('Music/Classical/Bach/02 - Allemande.flac'),
  file('Music/Classical/Satie/Track 10.opus'),
  file('Music/Classical/Satie/Track 2.opus'),
  file('Music/Classical/Satie/.hidden.opus'),
  file('Music/Classical/notes.txt'),
  file('Music/.Trash/old.mp3'),
  file('Music/Jazz/So What.m4a'),
  file('Music/Evening.m3u8', '#EXTM3U\n#EXTINF:-1,Track 10\nClassical/Satie/Track 10.opus\nJazz/So What.m4a\n' +
    'Classical/Bach/01 - Prélude.flac\nJazz/Gone.m4a\n'),
  file('Music/Late.m3u8', '\uFEFF#EXTM3U\r\nJazz\\So What.m4a\r\n./Jazz/So What.m4a\r\n'),
  file('Music/Empty.m3u8', '#EXTM3U\n'),
  file('Music/Classical/Mixed.m3u8', 'Satie/Track 2.opus\n../Jazz/So What.m4a\n../../Outside.mp3\n'),
], isAudio);

test('builds folders, tracks and playlists in natural order; skips hidden and unplayable files', () => {
  const root = library();
  assert.equal(root.name, 'Music');
  assert.deepEqual(names(root.folders), ['Classical', 'Jazz']);
  assert.deepEqual(names(root.playlists), ['Empty.m3u8', 'Evening.m3u8', 'Late.m3u8']);
  const classical = root.sub.get('Classical');
  assert.deepEqual(names(classical.playlists), ['Mixed.m3u8']);
  assert.deepEqual(names(classical.tracks), []);
  assert.deepEqual(names(classical.sub.get('Satie').tracks), ['Track 2.opus', 'Track 10.opus']);
  assert.equal(classical.sub.get('Satie').tracks[0].key, '/Classical/Satie/Track 2.opus');
  assert.equal(root.lists.get('/Evening.m3u8').title, 'Evening');
  assert.equal(root.lists.get('/Classical/Mixed.m3u8').dir, '/Classical');
});

test('a playlist reads in its own order, matches NFC to NFD names, counts what is missing', async () => {
  const root = library();
  const list = await readPlaylist(root.lists.get('/Evening.m3u8'), root);
  assert.deepEqual(list.tracks.map(t => t.key.normalize('NFC')),
    ['/Classical/Satie/Track 10.opus', '/Jazz/So What.m4a', '/Classical/Bach/01 - Prélude.flac']);
  assert.equal(list.missing, 1);
  assert.equal(list.outside, 0);
  assert.equal(missingText(list, root.name),
    '1 track in "Evening" could not be found. It may have been moved or deleted, or be outside the folder you opened.');
  assert.deepEqual([list.folders, list.playlists, list.sub.size], [[], [], 0]);   // views like a folder
});

test('BOM, CRLF, backslashes and ./ are handled; duplicates kept', async () => {
  const root = library();
  const list = await readPlaylist(root.lists.get('/Late.m3u8'), root);
  assert.deepEqual(names(list.tracks), ['So What.m4a', 'So What.m4a']);
  assert.equal(list.missing, 0);
});

test('paths are relative to the playlist; climbing above the picked folder counts as outside', async () => {
  const root = library();
  const list = await readPlaylist(root.lists.get('/Classical/Mixed.m3u8'), root);
  assert.deepEqual(names(list.tracks), ['Track 2.opus', 'So What.m4a']);
  assert.deepEqual([list.missing, list.outside], [1, 1]);
  assert.match(missingText(list, root.name), /^1 track in "Mixed" is outside Music, the folder you opened/);
});

test('a playlist whose tracks are all above a lower picked folder says to open a higher one', async () => {
  const root = buildLibrary([
    file('Classical/Mixed.m3u8', '../Jazz/So What.m4a\n'),
    file('Classical/Satie/Track 2.opus'),
  ], isAudio);
  const list = await readPlaylist(root.lists.get('/Mixed.m3u8'), root);
  assert.equal(missingText(list, root.name),
    'The tracks in "Mixed" are outside Classical, the folder you opened. Tap Classical at the top and open a folder higher up.');
});

test('saved paths are followed as far as they still exist', () => {
  const root = library();
  assert.deepEqual(names(followPath(root, ['Classical', 'Satie'])), ['Classical', 'Satie']);
  assert.deepEqual(names(followPath(root, ['Classical', 'Gone', 'Satie'])), ['Classical']);
  assert.deepEqual(followPath(root, undefined), []);
});

test('the saved track resumes in its playlist, else in its folder', async () => {
  const root = library();
  const inList = await findSaved(root, { key: '/Jazz/So What.m4a', list: '/Evening.m3u8' });
  assert.equal(inList.list.key, '/Evening.m3u8');
  assert.equal(inList.index, 1);
  const inFolder = await findSaved(root, { key: '/Classical/Satie/Track 10.opus', list: null });
  assert.deepEqual([inFolder.list, inFolder.index, names(inFolder.tracks)], [null, 1, ['Track 2.opus', 'Track 10.opus']]);
  const listGone = await findSaved(root, { key: '/Jazz/So What.m4a', list: '/Gone.m3u8' });
  assert.equal(listGone.list, null);
  assert.equal(await findSaved(root, { key: '/Nowhere/x.flac', list: null }), null);
});

test('iCloud Drive shows by its name', () => {
  assert.equal(folderName('com~apple~CloudDocs'), 'iCloud Drive');
  assert.equal(folderName('Music'), 'Music');
});

// An Ogg page: a 27-byte header, the segment table, then the data.
const page = (samples, data, stream = 7) => {
  const segments = [...Array(Math.floor(data.length / 255)).fill(255), data.length % 255];
  const head = Buffer.alloc(27);
  head.write('OggS');
  head.writeBigInt64LE(BigInt(samples), 6);
  head.writeUInt32LE(stream, 14);
  head[26] = segments.length;
  return Buffer.concat([head, Buffer.from(segments), data]);
};
const opusHead = (leadIn, magic = 'OpusHead') => {
  const data = Buffer.alloc(19);
  data.write(magic);
  data.writeUInt16LE(leadIn, 10);
  return data;
};

test('the length of an Opus file comes from its last page', async () => {
  const audio = Buffer.alloc(60000);
  const pages = [page(0, opusHead(312)), page(48000, audio), page(190 * 48000 + 312, audio)];
  assert.equal(await opusLength(new Blob(pages)), 190);
  assert.equal(await opusLength(new Blob([...pages, page(-1, Buffer.alloc(9))])), 190);   // no packet ends there
  assert.equal(await opusLength(new Blob([...pages, page(5, Buffer.alloc(9), 8)])), 190);   // another stream
});

test('other files have no length of their own', async () => {
  assert.equal(await opusLength(new Blob([])), 0);
  assert.equal(await opusLength(new Blob(['ID3'.padEnd(200000, 'x')])), 0);
  assert.equal(await opusLength(new Blob([page(0, opusHead(0, 'vorbisXX')), page(48000, Buffer.alloc(100))])), 0);
});
