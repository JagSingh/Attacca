// Attacca plays every track in a folder in file-name order, or the tracks of a playlist.
// A web app for the iPhone, with no build step and no dependencies.
//
// This file picks the folder, moves between folders, remembers your place and updates the app.
// library.js sorts out the files, player.js plays them, and ui.js draws the screen.
import { AUDIO_TYPES, buildLibrary, find, readPlaylist, trail } from './library.js';
import { player } from './player.js';
import * as ui from './ui.js';

const VERSION = '4.0.4';                                   // also in sw.js

let root = null;                                           // the picked folder
let here = null;                                           // the folder or playlist on screen

// ---- your place, in localStorage: { root: the picked folder's name, view: the key of the folder or
// playlist on screen, playing: { key, pos, list } or null }. If storage fails, nothing is remembered.

function saved() {
  try { return JSON.parse(localStorage.getItem('attacca')) ?? {}; } catch { return {}; }
}
function save(change) {
  try { localStorage.setItem('attacca', JSON.stringify({ ...saved(), ...change })); } catch {}
}

// Only a track that has really started is saved, so one that can't be played doesn't take its place.
let savedAt = 0;
function savePlaying() {
  if (!player.heard) return;
  savedAt = Date.now();
  const { track, source, position } = player;
  save({ playing: { key: track.key, pos: Math.floor(position), list: source.kind === 'playlist' ? source.key : null } });
}

// ---- picking a folder

const probe = document.createElement('audio');
const playable = new Set(Object.keys(AUDIO_TYPES).filter(type => probe.canPlayType(AUDIO_TYPES[type])));
const picker = document.querySelector('#picker');

// After Open, Safari lists every file in the folder before the page gets any, which can take a while
// from iCloud, and ignores new taps until then. The header shows it for up to a minute.
let reading = 0;
function setReading(on) {
  clearTimeout(reading);
  reading = on ? setTimeout(setReading, 60000, false) : 0;
  ui.showReading(on);
}

let inUse = false;                                         // the button has been tapped
function pick() {
  inUse = true;
  player.unlock();
  if (reading) ui.showMessage('Still reading the folder. Large or iCloud folders can take a while.');
  picker.click();
  setReading(true);
}
picker.oncancel = () => setReading(false);
picker.onchange = () => {
  const files = [...picker.files];
  picker.value = '';
  setReading(false);
  const library = buildLibrary(files, playable);
  if (!files.length) {
    ui.showMessage('No files came back from that folder. If it is in iCloud Drive, wait a moment and pick it again.');
  } else if (library.items.size === 1) {
    ui.showMessage(`"${library.title}" has no audio files Attacca can play.`);
  } else {
    open(library);
  }
};

// The same folder as last time opens where you left it, and carries on playing if nothing is playing.
// Any other folder starts clean.
async function open(library) {
  root = library;
  const { root: name, view, playing } = saved();
  history.replaceState('', '');
  show(root);
  if (name !== root.name) {
    player.stop();
    save({ root: root.name, view: '', playing: null });
    return;
  }

  const place = trail(find(root, view)).slice(1);
  for (const item of place) if (!await enter(item, { quiet: true })) return;

  const track = find(root, playing?.key);
  if (track?.kind !== 'track' || player.track) return;
  const list = playing.list && find(root, playing.list);
  if (list) await readPlaylist(list, root).catch(() => {});
  const source = list?.tracks?.includes(track) ? list : track.parent;
  if (root === library && !player.track) player.play(source, source.tracks.indexOf(track), playing.pos);
}

// ---- moving between folders. Each step down adds a history entry holding the item's key, so the
// path at the top and the back gesture do the same thing.

function show(item) {
  here = item;
  ui.drawFolder(item, root, {
    open: enter,
    play: index => player.play(item, index),
    up: levels => history.go(-levels),
  });
}

async function enter(item, { quiet = false } = {}) {
  const from = here;
  if (item.kind === 'playlist') {
    try { await readPlaylist(item, root); } catch {
      ui.showMessage(`Could not read the playlist "${item.title}". If it is in iCloud Drive, try again in a moment.`);
      return false;
    }
    if (here !== from) return false;                       // moved on meanwhile
  }
  history.pushState(item.key, '');
  save({ view: item.key });
  show(item);
  return true;
}

addEventListener('popstate', ({ state }) => {
  if (!root) return;
  const item = find(root, state);
  show(item?.tracks ? item : root);                        // gone, or a playlist not read yet: the top
  save({ view: here.key });
});

// ---- wiring

player.on = {
  changed() { ui.drawPlayer(); savePlaying(); },
  time() { ui.tick(); if (Date.now() - savedAt > 15000) savePlaying(); },
  finished() { save({ playing: null }); },
  message: ui.showMessage,
};

document.querySelector('#previous').onclick = () => player.previous();
document.querySelector('#play').onclick = () => player.toggle();
document.querySelector('#next').onclick = () => player.next();

// With a folder open, a tap anywhere in the header picks another, except on the folders above.
document.querySelector('header').onclick = ({ target }) => {
  if (root && !target.closest('#path button')) pick();
};

addEventListener('resize', () => ui.fitNames());
addEventListener('pagehide', savePlaying);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) savePlaying(); else ui.drawTime();
});

// ---- starting

// Safari can pick folders since iOS 18.4. From iOS 26 on it still calls itself 18.6 here.
const [, major, minor] = navigator.userAgent.match(/iPhone OS (\d+)_(\d+)/) ?? [];
if (major > 18 || (major === '18' && minor >= 4)) {
  const { root: name, view = '' } = saved();
  const last = name && `${name}${view.replace(/\.m3u8?$/i, '')}`.replaceAll('/', ' : ');
  ui.drawStart({ version: VERSION, last, pick });
} else {
  ui.drawUnsupported({ version: VERSION, message: 'Attacca works only on an iPhone with iOS 18.4 or later.' });
}

// ---- updating. sw.js saves the app for offline use, and downloads a new version in the background.
// By now this page has loaded all its files, so the new version can take over, and the page reloads
// to show it. Once the button has been tapped, the page is left alone until the next launch.

async function followUpdates() {
  const worker = navigator.serviceWorker;
  if (worker.controller) worker.oncontrollerchange = () => { if (!inUse) location.reload(); };
  const registration = await worker.register('sw.js');
  const takeOver = () => registration.waiting?.postMessage('takeOver');
  const watch = () => registration.installing?.addEventListener('statechange', takeOver);
  registration.onupdatefound = watch;                      // found later
  watch();                                                 // downloading now
  takeOver();                                              // downloaded before
}
if (location.protocol === 'https:') followUpdates().catch(() => {});
