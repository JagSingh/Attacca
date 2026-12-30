// The library: Safari's flat list of picked files, turned into folders, tracks and playlists.
// Nothing here touches the page, so the tests run it in Node.
//
// Every item has { kind, name, title, key, parent }. The key is its path inside the picked folder
// ('/Bach/01.flac'), which is how a saved place finds it again; the top folder's key is ''.
//   folder    { folders, playlists, tracks }
//   track     { file, type }
//   playlist  { file }, and once read { tracks, missing, outside }
// The top folder also has items, a Map of every item by its key.

export const AUDIO_TYPES = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac',
  flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg; codecs=opus',
  wav: 'audio/wav', aif: 'audio/aiff', aiff: 'audio/aiff', caf: 'audio/x-caf', webm: 'audio/webm',
};

// Natural order, as in the Files app: Track 2 before Track 10.
const { compare } = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

// iCloud may write é as one character or as two, so keys are looked up in one standard form.
export const find = (root, key) => root.items.get((key ?? '').normalize('NFC'));

// files: from the folder picker. playable: a Set of the file types Safari can play. Hidden files
// and folders, and files that are neither audio nor playlists, are left out.
export function buildLibrary(files, playable) {
  const items = new Map();
  const add = item => { items.set(item.key.normalize('NFC'), item); return item; };
  const addFolder = (name, key, parent) =>
    add({ kind: 'folder', name, title: name, key, parent, folders: [], playlists: [], tracks: [] });

  const top = files[0]?.webkitRelativePath.split('/')[0] || 'Music';
  const root = addFolder(top === 'com~apple~CloudDocs' ? 'iCloud Drive' : top, '', null);
  root.items = items;

  const folderAt = names => {
    if (!names.length) return root;
    const key = `/${names.join('/')}`;
    const known = find(root, key);
    if (known) return known;
    const parent = folderAt(names.slice(0, -1));
    const folder = addFolder(names.at(-1), key, parent);
    parent.folders.push(folder);
    return folder;
  };

  for (const file of files) {
    const path = file.webkitRelativePath.split('/').slice(1);
    const [, title, type] = file.name.match(/^(.*)\.(.+)$/) ?? [];
    const kind = /^m3u8?$/i.test(type) ? 'playlist' : playable.has(type?.toLowerCase()) ? 'track' : null;
    if (!kind || path.some(name => name.startsWith('.'))) continue;
    const parent = folderAt(path.slice(0, -1));
    parent[`${kind}s`].push(add({ kind, name: file.name, title, type, key: `/${path.join('/')}`, parent, file }));
  }

  for (const { folders, playlists, tracks } of items.values()) {
    for (const list of [folders, playlists, tracks]) list?.sort((a, b) => compare(a.name, b.name));
  }
  return root;
}

// The folders from the top down to an item, and the item itself.
export const trail = item => item ? [...trail(item.parent), item] : [];

// Reads a playlist once, matching each line to a track in the library. A line is a path relative to
// the playlist, or from the picked folder if it starts with /. Lines starting with # are skipped.
//   tracks   the matched tracks in the playlist's order, repeats included
//   missing  how many lines matched nothing
//   outside  how many of those lead above the picked folder
export async function readPlaylist(list, root) {
  if (list.tracks) return;
  const lines = (await list.file.text()).replace(/^\uFEFF/, '').split(/\r?\n/)
    .map(line => line.trim().replaceAll('\\', '/')).filter(line => line && !line.startsWith('#'));
  const tracks = [];
  let missing = 0, outside = 0;
  for (const line of lines) {
    const path = line.startsWith('/') ? [] : list.parent.key.split('/').slice(1);
    let inside = true;
    for (const part of line.split('/')) {
      if (part === '..') inside = path.pop() !== undefined && inside;
      else if (part && part !== '.') path.push(part);
    }
    const track = inside && find(root, `/${path.join('/')}`);
    if (track?.kind === 'track') tracks.push(track);
    else { missing++; if (!inside) outside++; }
  }
  Object.assign(list, { tracks, missing, outside });
}

// What to tell the user about a playlist's missing tracks.
export function missingText({ title, tracks, missing, outside }, root) {
  const some = `${missing} ${missing === 1 ? 'track' : 'tracks'} in "${title}"`;
  if (outside < missing) {
    return `${some} could not be found. ${missing === 1 ? 'It' : 'They'} may have been moved or deleted, ` +
      'or be outside the folder you opened.';
  }
  const which = !tracks.length ? `The tracks in "${title}" are` : `${some} ${missing === 1 ? 'is' : 'are'}`;
  return `${which} outside ${root.title}, the folder you opened. ` +
    `Tap ${root.title} at the top and open a folder higher up.`;
}

// The length of an Opus file in seconds, or 0 for any other file. An Opus file gives its length only
// in its last page, as a count of samples at 48 kHz that includes a short lead-in, whose size is in
// the first page. A page is at most 65307 bytes, so the last 64 KB hold the start of the last one.
export async function opusLength(file) {
  const OGGS = 0x4f676753, OPUS = 0x4f707573;              // 'OggS' starts a page, 'OpusHead' the first
  const read = async (from, to) => new DataView(await file.slice(from, to).arrayBuffer());
  const head = await read(0, 48);
  if (head.byteLength < 48 || head.getUint32(0) !== OGGS || head.getUint32(28) !== OPUS) return 0;
  const tail = await read(-65536);
  for (let i = tail.byteLength - 27; i >= 0; i--) {
    if (tail.getUint32(i) !== OGGS || tail.getUint32(i + 14) !== head.getUint32(14)) continue;   // stream number
    const samples = Number(tail.getBigInt64(i + 6, true));   // -1 in a page where no sound ends
    if (samples > 0) return Math.max(0, samples - head.getUint16(38, true)) / 48000;
  }
  return 0;
}
