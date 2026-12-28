// The library: Safari's flat list of picked files turned into folders, tracks and playlists.
// No DOM access, so it also runs under Node for the tests in tests/.
//
//   folder   = { kind: 'folder', name, key, folders, tracks, playlists, sub: Map(name -> folder) }
//   track    = { name, title, key, file, folder }
//   playlist = { kind: 'playlist', name, title, key, dir, file }, plus, once read (readPlaylist):
//              tracks, missing, outside, and empty folders/playlists/sub so it views like a folder
//
// key is the path below the picked folder ('/Sub/Track.opus'). It is what the saved state stores,
// so a track, folder or playlist is found again on the next visit. The root folder also holds
// lists: Map(key -> playlist).

// File types Attacca lists, if Safari can play them (see playable() in main.js).
export const AUDIO_TYPES = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac',
  flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg; codecs=opus',
  wav: 'audio/wav', aif: 'audio/aiff', aiff: 'audio/aiff', caf: 'audio/x-caf', webm: 'audio/webm',
};
const PLAYLIST_TYPES = new Set(['m3u8', 'm3u']);

export const extension = name => name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
const stripExtension = name => name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name;

// iCloud Drive's own folder is named com~apple~CloudDocs on disk.
export const folderName = name => name === 'com~apple~CloudDocs' ? 'iCloud Drive' : name;

// Natural order, like the Files app: "Track 2" before "Track 10".
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byName = (a, b) => collator.compare(a.name, b.name);

const newFolder = (name, key) => ({ kind: 'folder', name, key, folders: [], tracks: [], playlists: [], sub: new Map() });

// files: from the folder picker, each with webkitRelativePath ('Music/Sub/Track.opus').
// isAudio(name): whether Safari can play the file. Hidden files and folders are left out.
// A playlist is listed in the folder that holds it, above that folder's subfolders.
export function buildLibrary(files, isAudio) {
  const root = newFolder(files[0]?.webkitRelativePath.split('/')[0] || 'Music', '');
  root.lists = new Map();

  for (const file of files) {
    const parts = (file.webkitRelativePath || file.name).split('/');
    if (parts.length > 1) parts.shift();                   // the picked folder itself
    const isList = PLAYLIST_TYPES.has(extension(file.name));
    if (parts.some(p => p.startsWith('.')) || !(isList || isAudio(file.name))) continue;

    const dirs = parts.slice(0, -1);
    let folder = root;
    for (const name of dirs) {
      let sub = folder.sub.get(name);
      if (!sub) {
        sub = newFolder(name, `${folder.key}/${name}`);
        folder.sub.set(name, sub);
        folder.folders.push(sub);
      }
      folder = sub;
    }

    const item = { name: file.name, title: stripExtension(file.name), key: `${folder.key}/${file.name}`, file };
    if (isList) {
      const playlist = { ...item, kind: 'playlist', dir: folder.key };
      folder.playlists.push(playlist);
      root.lists.set(playlist.key, playlist);
    } else {
      folder.tracks.push({ ...item, folder });
    }
  }

  (function sort(folder) {
    folder.folders.sort(byName);
    folder.tracks.sort(byName);
    folder.playlists.sort(byName);
    folder.folders.forEach(sort);
  })(root);
  return root;
}

// Reads a playlist the first time it is needed and matches its lines to the library's tracks:
//   tracks   the matched tracks, in the file's order (duplicates kept)
//   missing  lines that matched no track
//   outside  how many of those climb above the picked folder, so it was picked too low
// Each line is a path relative to the playlist file (Classical/Bach/01.flac), as create-playlist
// and most players write them; a line starting with / is from the picked folder. Lines starting
// with # (#EXTM3U, #EXTINF) are skipped. Paths are compared in Unicode NFC form, because iCloud can
// hand names over decomposed (an é as e plus an accent).
export async function readPlaylist(list, library) {
  if (list.tracks) return list;
  library.index ??= (function index(folder, map) {
    for (const t of folder.tracks) map.set(t.key.normalize('NFC'), t);
    for (const f of folder.folders) index(f, map);
    return map;
  })(library, new Map());

  const text = await list.file.text();
  const tracks = [];
  let missing = 0, outside = 0;
  for (let line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    line = line.trim().replace(/\\/g, '/');
    if (!line || line.startsWith('#')) continue;
    const path = line.startsWith('/') ? [] : list.dir.split('/').slice(1);
    let inside = true;
    for (const part of line.split('/')) {
      if (part === '..') inside = path.pop() !== undefined && inside;
      else if (part && part !== '.') path.push(part);
    }
    const track = inside && library.index.get(`/${path.join('/')}`.normalize('NFC'));
    if (track) tracks.push(track);
    else { missing++; if (!inside) outside++; }
  }
  return Object.assign(list, { tracks, missing, outside, folders: [], playlists: [], sub: new Map() });
}

// The length in seconds of an Opus file, or 0 for anything else. An Ogg file gives its length only
// in its last page: the count of 48 kHz samples up to there, less the encoder's lead-in, which the
// first page gives. A page is at most 65307 bytes, so the last 64 KB hold the start of the last one.
export async function opusLength(file) {
  const OGGS = 0x4f676753, OPUS = 0x4f707573;              // 'OggS', and 'Opus' from 'OpusHead'
  const head = new DataView(await file.slice(0, 48).arrayBuffer());
  if (head.byteLength < 48 || head.getUint32(0) !== OGGS || head.getUint32(28) !== OPUS) return 0;
  const tail = new DataView(await file.slice(-65536).arrayBuffer());
  for (let i = tail.byteLength - 27; i >= 0; i--) {
    if (tail.getUint32(i) !== OGGS || tail.getUint32(i + 14) !== head.getUint32(14)) continue;   // same stream
    const samples = Number(tail.getBigInt64(i + 6, true));   // -1 if no packet ends in this page
    if (samples > 0) return Math.max(0, samples - head.getUint16(38, true)) / 48000;
  }
  return 0;
}

// The folder at a saved path of names, as far as it still exists, with the folders along the way.
export function followPath(root, names = []) {
  const path = [];
  for (const name of names) {
    const next = (path.at(-1) ?? root).sub.get(name);
    if (!next) break;
    path.push(next);
  }
  return path;
}

// The saved track, in the playlist it was playing from if that is still there, otherwise in its
// folder: { tracks, index, list } or null.
export async function findSaved(root, { key, list: listKey }) {
  const list = listKey && root.lists.get(listKey);
  if (list) {
    try { await readPlaylist(list, root); } catch {}
    const index = list.tracks?.findIndex(t => t.key === key) ?? -1;
    if (index !== -1) return { tracks: list.tracks, index, list };
  }
  const names = key.split('/').slice(1);
  const name = names.pop();
  const path = followPath(root, names);
  if (path.length !== names.length) return null;
  const tracks = (path.at(-1) ?? root).tracks;
  const index = tracks.findIndex(t => t.name === name);
  return index === -1 ? null : { tracks, index, list: null };
}

// Why some of a playlist's tracks are missing. If all of them lie above the picked folder (a
// playlist with ../ paths, opened from a folder too low), the fix is to open a folder higher up.
export function missingText({ tracks, missing: n, outside, title }, rootName) {
  const count = `${n === 1 ? '1 track' : `${n} tracks`} in "${title}"`;
  if (outside === n) {
    const root = folderName(rootName);
    return `${tracks.length ? count : `The tracks in "${title}"`} ${tracks.length && n === 1 ? 'is' : 'are'} ` +
      `outside ${root}, the folder you opened. Tap ${root} at the top and open a folder higher up.`;
  }
  return `${count} could not be found. ${n > 1 ? 'They' : 'It'} may have been moved or deleted, or be ` +
    'outside the folder you opened.';
}
