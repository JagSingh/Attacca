// Attacca: plays every audio file in a folder, in file-name order, or the tracks of a playlist.
// iPhone web app (Safari, iOS 18.4+). No build step, no dependencies.
'use strict';

const VERSION = '3.4.0';

// ------------------------------------------------------------------ platform

// Attacca needs Safari's folder picker, which arrived in iOS 18.4. Since iOS 26 Safari reports
// at most "iPhone OS 18_6" in its user agent, so newer versions also pass.
const MIN_IOS = [18, 4];
function supportedDevice() {
  const m = navigator.userAgent.match(/iPhone OS (\d+)_(\d+)/);
  if (!m) return false;                                    // not an iPhone
  const [major, minor] = [+m[1], +m[2]];
  return major > MIN_IOS[0] || (major === MIN_IOS[0] && minor >= MIN_IOS[1]);
}

// ------------------------------------------------------------------ files

// Only files Safari can play are listed.
const TYPES = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac',
  flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg; codecs=opus',
  wav: 'audio/wav', aif: 'audio/aiff', aiff: 'audio/aiff', caf: 'audio/x-caf', webm: 'audio/webm',
};
const probe = document.createElement('audio');
const PLAYABLE = new Set(Object.keys(TYPES).filter(ext => probe.canPlayType(TYPES[ext])));

const extension = name => name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
const stripExtension = name => name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name;
const isAudio = name => PLAYABLE.has(extension(name));
const isPlaylist = name => ['m3u8', 'm3u'].includes(extension(name));
// iCloud Drive's own folder is named com~apple~CloudDocs on disk.
const folderName = name => name === 'com~apple~CloudDocs' ? 'iCloud Drive' : name;

// Natural order, like the Files app: "Track 2" before "Track 10".
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byName = (a, b) => collator.compare(a.name, b.name);

// ------------------------------------------------------------------ library

// Safari's folder picker returns every file in the folder as a flat list with relative paths.
// It is turned into a tree once:
//   folder   = { name, key, folders: [folder], tracks: [track], playlists: [playlist], sub: Map(name -> folder) }
//   track    = { name, title, key, file, folder }
//   playlist = { name, title, key, dir, file, isList: true }, plus its tracks once read (see below)
// key is the path below the picked folder ('/Sub/Track.opus'); it identifies an item across
// visits. Hidden files and folders, and files Safari cannot play, are left out.
//
// A playlist (.m3u8 or .m3u) is listed in the folder that holds it, alongside its subfolders:
// create-playlist saves them in the top music folder (Music/Evening.m3u8 shows in Music).
// The root also gets lists: Map(key -> playlist).
function buildLibrary(files) {
  const newFolder = (name, key) => ({ name, key, folders: [], tracks: [], playlists: [], sub: new Map() });
  const root = newFolder(files[0]?.webkitRelativePath.split('/')[0] || 'Music', '');
  root.lists = new Map();

  for (const file of files) {
    const parts = (file.webkitRelativePath || file.name).split('/');
    if (parts.length > 1) parts.shift();                   // the picked folder itself
    const list = isPlaylist(file.name);
    if (parts.some(p => p.startsWith('.')) || !(list || isAudio(file.name))) continue;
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
    if (list) {
      const playlist = { name: file.name, title: stripExtension(file.name), key: `/${parts.join('/')}`,
        dir: dirs.map(d => `/${d}`).join(''), file, isList: true };
      folder.playlists.push(playlist);
      root.lists.set(playlist.key, playlist);
    } else {
      folder.tracks.push({ name: file.name, title: stripExtension(file.name), key: `${folder.key}/${file.name}`, file, folder });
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

// ------------------------------------------------------------------ playlists

// A playlist is read when it is first opened, and its lines are matched to the library's tracks:
//   playlist.tracks  = [track], in the file's order (duplicates kept)
//   playlist.missing = number of lines that matched no track
//   playlist.outside = how many of those climb above the picked folder (picked too low)
// It then also has folders: [], playlists: [] and sub: Map(), so it can be viewed like a folder.
//
// Each line is a path relative to the playlist file (Classical/Bach/01.flac), as create-playlist
// and most players write them; a line starting with / is from the picked folder. Lines starting
// with # (#EXTM3U, #EXTINF) are skipped. Paths are compared in Unicode NFC form, because iCloud can
// hand names over decomposed (an é as e plus an accent). A path that climbs above the picked
// folder cannot match: those tracks are outside what Safari handed over.
async function readPlaylist(list, library) {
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

// ------------------------------------------------------------------ saved state

// localStorage 'attacca': { root: folder name, path: [subfolder names], list: playlist key or null,
//   playing: { key, pos, list: playlist key or null } }
const store = {
  get() {
    try { return JSON.parse(localStorage.getItem('attacca')) || {}; } catch { return {}; }
  },
  set(patch) {
    try { localStorage.setItem('attacca', JSON.stringify({ ...this.get(), ...patch })); } catch {}
  },
};

// ------------------------------------------------------------------ navigation

// The folder being viewed. Entering a folder pushes a history entry, so the breadcrumb and the
// back gesture share one stack. A playlist is viewed like a folder, as the last step of the path.
const view = {
  root: null,
  path: [],                                                // folders below root, maybe a playlist last

  get folder() { return this.path.at(-1) ?? this.root; },

  // A newly picked folder. The same folder as last time returns to the subfolder or playlist that
  // was being viewed and, on a fresh visit, resumes the saved track. A different folder starts clean.
  open(root) {
    const saved = store.get();
    const same = saved.root === root.name;
    if (!same) player.reset();
    this.root = root;
    this.path = [];
    history.replaceState({ depth: 0 }, '');
    for (const name of same ? saved.path ?? [] : []) {
      const next = this.folder.sub.get(name);
      if (!next) break;
      this.path.push(next);
      history.pushState({ depth: this.path.length }, '');
    }
    store.set({ root: root.name, playing: same ? saved.playing : null });
    this.save();
    ui.renderFolder();
    const list = same && saved.list && root.lists.get(saved.list);
    if (list) this.openList(list, true);
    if (same && saved.playing && !player.track) player.resumeSaved(root, saved.playing);
  },

  // Reads the playlist if needed, then shows it. Quiet: on return to it, without the toast.
  async openList(list, quiet = false) {
    const root = this.root;
    try {
      await readPlaylist(list, root);
    } catch {
      ui.toast(`Could not read the playlist "${list.title}". If it is in iCloud Drive, try again in a moment.`);
      return;
    }
    if (this.root !== root || this.folder.isList) return;  // another folder was picked meanwhile
    this.enter(list);
    if (list.missing && list.tracks.length && !quiet) ui.toast(missingText(list));
  },

  enter(folder) {
    this.path.push(folder);
    history.pushState({ depth: this.path.length }, '');
    this.save();
    ui.renderFolder();
  },

  goTo(depth) {
    if (depth < this.path.length) history.go(depth - this.path.length);
  },

  onPopState(state) {
    const depth = state?.depth ?? 0;
    if (depth > this.path.length) {                        // forward into a level no longer held
      history.replaceState({ depth: this.path.length }, '');
      return;
    }
    this.path.length = depth;
    this.save();
    ui.renderFolder();
  },

  save() {
    const list = this.folder.isList ? this.folder : null;
    store.set({ path: this.path.filter(f => !f.isList).map(f => f.name), list: list?.key ?? null });
  },
};

// Why some of a playlist's tracks are missing. If they all lie above the picked folder (a playlist
// with ../ paths, opened from a folder too low), the fix is to open a folder higher up.
function missingText({ tracks, missing: n, outside, title }) {
  const count = `${n === 1 ? '1 track' : `${n} tracks`} in "${title}"`;
  if (outside === n) {
    const root = folderName(view.root.name);
    return `${tracks.length ? count : `The tracks in "${title}"`} ${tracks.length && n === 1 ? 'is' : 'are'} ` +
      `outside ${root}, the folder you opened. Tap ${root} at the top and open a folder higher up.`;
  }
  return `${count} could not be found. ${n > 1 ? 'They' : 'It'} may have been moved or deleted, or be ` +
    'outside the folder you opened.';
}

// ------------------------------------------------------------------ player

// All sound goes through one <audio> element, so iOS plays it with its native media pipeline:
// large output buffers, lock-screen controls, Now Playing. Each track plays from its own file;
// when it ends, the next one is loaded, with a short gap.
const audio = new Audio();
audio.preload = 'auto';

const player = {
  queue: [],             // tracks of the folder or playlist being played
  list: null,            // the playlist being played, or null for a folder
  index: 0,
  url: '',               // object URL of the loaded track; empty when none is loaded
  pending: null,         // saved position, applied once Safari has read the track's length
  check: null,           // start check in progress: { from, timer }
  unlocked: false,
  lastSave: 0,
  shown: -1,             // second last drawn on the progress bar

  get track() { return this.queue[this.index] ?? null; },
  get active() { return !!this.url; },
  get playing() { return this.active && !audio.paused; },  // includes a start being checked
  get position() { return this.active ? this.pending ?? (audio.currentTime || 0) : 0; },
  get duration() { return this.active && Number.isFinite(audio.duration) ? audio.duration : 0; },

  // Safari lets a page start audio only from a tap. The tap that opens the folder picker plays a
  // moment of silence, so a resumed track and every later one can start without a tap.
  unlock() {
    try { navigator.audioSession.type = 'playback'; } catch {}   // keep playing when locked
    if (this.unlocked) return;
    this.unlocked = true;
    audio.src = silentWav(0.1);
    audio.play().catch(() => {});
  },

  // ---- controls

  play(tracks, i, pos = 0, list = null) {
    this.queue = tracks;
    this.list = list;
    this.start(i, pos);
  },

  // The saved track, in the playlist it was playing from if there was one, otherwise in its folder.
  async resumeSaved(root, { key, pos, list: listKey }) {
    const list = listKey && root.lists.get(listKey);
    if (list) {
      try { await readPlaylist(list, root); } catch {}
      const i = list.tracks?.findIndex(t => t.key === key) ?? -1;
      if (i !== -1 && view.root === root && !this.track) { this.play(list.tracks, i, pos, list); return; }
    }
    if (view.root !== root || this.track) return;
    const names = key.split('/').slice(1);
    const name = names.pop();
    let folder = root;
    for (const n of names) folder = folder?.sub.get(n);
    const tracks = folder?.tracks ?? [];
    const i = tracks.findIndex(t => t.name === name);
    if (i !== -1) this.play(tracks, i, pos);
  },

  // Pausing also ends a start check (see the pause event below).
  toggle() {
    if (!this.track) return;
    if (!this.active) this.start(this.index);
    else if (audio.paused) this.resume();
    else audio.pause();
  },

  next() { this.start(this.index + 1); },

  previous() {
    if (this.position > 3 || this.index === 0) this.seek(0);
    else this.start(this.index - 1);
  },

  seek(t) {
    if (!this.active) return;
    if (this.pending !== null) this.pending = t;           // applied once the length is known
    else {
      audio.currentTime = t;
      if (this.check) this.check.from = t;                 // measure the start from the new spot
    }
    this.changed();
  },

  // ---- loading

  // Loads track i and plays it at once. When started by a tap, play() then runs inside the tap,
  // which Safari always honours. A saved position waits for the track's length (onMetadata).
  start(i, pos = 0) {
    this.endCheck();
    if (!this.queue[i]) { this.finish(); return; }
    this.index = i;
    this.pending = pos > 0 ? pos : null;
    const old = this.url;
    this.url = URL.createObjectURL(this.queue[i].file);
    audio.src = this.url;
    if (old) URL.revokeObjectURL(old);
    this.resume();
    this.save(true);
    this.changed();
  },

  resume() {
    const url = this.url;
    audio.play().catch(err => {
      if (url !== this.url || err.name === 'AbortError') return;   // replaced or paused meanwhile
      if (err.name === 'NotAllowedError') this.stuck();            // Safari refused to play
    });
  },

  onMetadata() {
    if (this.pending === null) return;
    const pos = this.pending;
    this.pending = null;
    if (this.duration && pos >= this.duration - 1) { this.next(); return; }   // saved at the very end
    audio.currentTime = pos;
    if (this.check) this.check.from = pos;
  },

  unload() {
    this.endCheck();
    if (!this.url) return;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    URL.revokeObjectURL(this.url);
    this.url = '';
    this.pending = null;
  },

  // The end of the folder or playlist: nothing loaded; Play starts the last track again.
  finish() {
    this.unload();
    store.set({ playing: null });
    this.changed();
  },

  // A different folder: forget the queue. The player bar goes back to its hint.
  reset() {
    this.unload();
    this.queue = [];
    this.list = null;
    this.index = 0;
    this.changed();
  },

  // ---- start check
  //
  // Every start is checked, however it was started: by the app (a saved position, the next
  // track), by a tap, or by iOS itself (lock screen, Control Center, Bluetooth or car controls,
  // the end of a call). All of them fire the element's play event, which arms the check.
  //
  // Started means the time has moved forward. Safari's own "playing" event is not enough: it
  // has fired with the time stuck at 0:00 and no sound. The spinner shows until the time moves.
  //   - Started: the spinner stops and the check is done.
  //   - Not started after 4 s: one pause and play, as a manual pause and play does.
  //   - Stopped: paused where it is, still loaded, no spinner, if it is still not started 4 s
  //     after that, if Safari refuses to play, or if the user pauses. When the app stopped it,
  //     a message asks for a tap. That tap is a new start with its own check, and since it
  //     comes from a tap, Safari honours it.
  armCheck() {
    if (!this.active || this.check) return;                // the unlock clip, or the check's retry
    const check = this.check = { from: this.position, timer: 0 };
    check.timer = setTimeout(() => {
      if (this.check !== check) return;
      audio.pause();
      this.resume();                                       // the pause event finds it playing again
      check.timer = setTimeout(() => { if (this.check === check) this.stuck(); }, 4000);
    }, 4000);
    this.changed();
  },

  confirmStarted() {
    if (this.check && this.pending === null && audio.currentTime > this.check.from + 0.2) {
      this.endCheck();
      this.changed();
    }
  },

  endCheck() {
    if (this.check) clearTimeout(this.check.timer);
    this.check = null;
  },

  stuck() {
    this.endCheck();
    audio.pause();
    this.changed();
    ui.toast('The track did not start. Tap Play to start it.');
  },

  // ---- <audio> events

  onTime() {
    this.confirmStarted();
    this.save();
    const second = Math.floor(this.position);
    if (second !== this.shown && !document.hidden) {
      this.shown = second;
      ui.renderProgress();
    }
  },

  // A pause from anywhere (the app, the lock screen, Bluetooth) ends a start check. The check's
  // own retry plays again at once, so when its pause event arrives the element is not paused.
  onPause() {
    if (audio.paused) this.endCheck();
    this.save(true);
    this.changed();
  },

  onEnded() {
    if (this.active) this.start(this.index + 1);          // not for the unlock clip
  },

  onError() {
    if (!this.active || !audio.error) return;              // the unlock clip, or a source being replaced
    ui.toast(`Skipped "${this.track.title}": ${errorText(audio.error)}`);
    this.start(this.index + 1);
  },

  // The track and position, at most every 15 s unless forced.
  save(force = false) {
    if (!this.active) return;
    if (!force && Date.now() - this.lastSave < 15000) return;
    this.lastSave = Date.now();
    store.set({ playing: { key: this.track.key, pos: Math.floor(this.position), list: this.list?.key ?? null } });
  },

  changed() {
    lockScreen.update();
    ui.renderPlayer();
  },
};

audio.addEventListener('play', () => player.armCheck());   // every start, whoever asked
audio.addEventListener('pause', () => player.onPause());
audio.addEventListener('timeupdate', () => player.onTime());
audio.addEventListener('loadedmetadata', () => player.onMetadata());
audio.addEventListener('seeked', () => player.changed());
audio.addEventListener('durationchange', () => player.changed());   // Safari refines its estimate
audio.addEventListener('ended', () => player.onEnded());
audio.addEventListener('error', () => player.onError());

// Silent WAV of the given length: 8 kHz, 8-bit mono.
function silentWav(seconds) {
  const rate = 8000, n = Math.ceil(rate * seconds);
  const buf = new ArrayBuffer(44 + n), v = new DataView(buf);
  const text = (at, s) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, 'RIFF'); v.setUint32(4, 36 + n, true); text(8, 'WAVE');
  text(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, rate, true); v.setUint32(28, rate, true); v.setUint16(32, 1, true); v.setUint16(34, 8, true);
  text(36, 'data'); v.setUint32(40, n, true);
  new Uint8Array(buf, 44).fill(128);
  return URL.createObjectURL(new Blob([buf], { type: 'audio/wav' }));
}

function errorText(err) {
  if (err.code === 4) return 'Safari cannot play this file.';
  if (err.code === 2) return 'the file could not be read.';
  return err.message || 'Safari could not play it.';
}

// ------------------------------------------------------------------ lock screen

// The <audio> element gives the lock screen its play, pause and position. Previous, next and
// scrub are routed to the player, which moves through the folder.
const lockScreen = {
  init() {
    const on = (action, fn) => { try { navigator.mediaSession.setActionHandler(action, fn); } catch {} };
    on('previoustrack', () => player.previous());
    on('nexttrack', () => player.next());
    on('seekto', e => player.seek(e.seekTime));
  },

  update() {
    const session = navigator.mediaSession, t = player.track;
    if (!session) return;
    if (!t || !player.active) { session.metadata = null; return; }
    if (session.metadata?.title !== t.title) {
      session.metadata = new MediaMetadata({
        title: t.title, album: player.list ? player.list.title : folderName(t.folder.name), artist: 'Attacca',
        artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
      });
    }
  },
};

// ------------------------------------------------------------------ UI helpers

const $ = sel => document.querySelector(sel);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(c => c != null));
  return node;
};
const clock = s => {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

const ICONS = {
  folder: '<svg viewBox="0 0 24 24"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2h8.4A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>',
  playing: '<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z"/><path class="stroke" d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12"/></svg>',
  chevron: '<svg viewBox="0 0 24 24"><path class="stroke" d="M9 5l7 7-7 7"/></svg>',
  playlist: '<svg viewBox="0 0 24 24"><path class="stroke" d="M4 6h11M4 11h11M4 16h6"/><path d="M15 14.5v5.2a2.3 2.3 0 1 1-1.5-2.15V12.5l5.5-1.5v2.2z"/></svg>',
};

// File type icon: the extension itself, set diagonally to use the whole square.
const fileIcon = ext => {
  const label = ext.toUpperCase().slice(0, 4);
  const fit = label.length > 3 ? ' textLength="30" lengthAdjust="spacingAndGlyphs"' : '';
  return `<svg class="ext" viewBox="0 0 24 24"><text x="12" y="15.2" transform="rotate(-45 12 12)"${fit}>${label}</text></svg>`;
};

// Middle truncation, like the Files app: keep the start and end of a name, "…" between.
const measurer = document.createElement('canvas').getContext('2d');
function fitName(node) {
  const text = node.dataset.full, width = node.clientWidth;
  measurer.font = getComputedStyle(node).font;
  const fits = s => measurer.measureText(s).width <= width;
  if (!width || fits(text)) { node.textContent = text; return; }
  const cut = n => `${text.slice(0, Math.ceil(n / 2)).trimEnd()}…${text.slice(text.length - Math.floor(n / 2)).trimStart()}`;
  let lo = 1, hi = text.length - 1;                        // most characters that still fit
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (fits(cut(mid))) lo = mid; else hi = mid - 1;
  }
  node.textContent = cut(lo);
}
const fitNames = (rows = document.querySelectorAll('.row')) => {
  for (const row of rows) fitName(row.querySelector('.name'));
};

// In Safari the page opens in a new tab, so the player tab stays. The Home Screen app would
// open it in its own window, replacing the player with no way back; x-safari-https: hands it to
// Safari instead (an undocumented scheme Safari has accepted on iOS since 17).
const ABOUT = 'https://jagmsingh.com/Attacca/Attacca.html';
const aboutLink = () => el('a', {
  className: 'about', href: navigator.standalone ? ABOUT.replace(/^https:/, 'x-safari-https:') : ABOUT,
  target: '_blank', rel: 'noopener', textContent: 'What is Attacca?',
});
const versionLine = () => el('div', { className: 'version', textContent: `Attacca ${VERSION}` });

// ------------------------------------------------------------------ UI

const ui = {
  seeking: false,
  toastTimer: 0,

  // Header: the app name before a folder is picked; then the folder button, breadcrumb and
  // track count, or "Reading folder" while the picker is busy.
  renderHeader() {
    const inFolder = !!view.root;
    $('#brand').hidden = inFolder;
    $('#pick').hidden = $('#crumbs').hidden = !inFolder;
    $('#count').hidden = !inFolder || reading.on;
    $('#reading').hidden = !reading.on;
  },

  renderUnsupported() {
    this.renderHeader();
    $('#list').replaceChildren(
      el('div', { className: 'start unsupported' },
        el('p', { textContent: `Attacca has been tested only to work on iPhone with iOS ${MIN_IOS.join('.')} or higher.` }),
        aboutLink()),
      versionLine());
  },

  renderStart() {
    const saved = store.get();
    const last = saved.root && [saved.root, ...(saved.path ?? [])].map(folderName).join(' : ');
    const tips = [
      navigator.standalone ? null : ['Share → Add to Home Screen', 'to make the app available offline.'],
      ['In the Files app, long-press the music folder → Keep Downloaded', 'to keep the music available offline.'],
    ].filter(Boolean);
    this.renderHeader();
    $('#list').replaceChildren(
      el('div', { className: 'start' },
        el('button', { className: 'open', onclick: pick },
          el('span', { className: 'cta', textContent: 'Open Folder in the Files App to Play' }),
          el('span', { className: 'hint', textContent: last
            ? `The previous Folder was ${last}. Tap Open to continue where you left off.`
            : 'Pick a folder in iCloud Drive or On My iPhone, then tap Open.' })),
        el('section', { className: 'install' },
          el('h2', { textContent: navigator.standalone ? 'Play music offline' : 'Install on the iPhone' }),
          el('ul', {}, ...tips.map(([how, why]) => el('li', {}, el('b', { textContent: how }), `, ${why}`)))),
        aboutLink()),
      versionLine());
  },

  // A folder: its playlists, then subfolders, then tracks. A playlist: its tracks in its order,
  // and a note if some of its lines matched no track.
  renderFolder() {
    const folder = view.folder, { folders, tracks } = folder;
    const list = folder.isList ? folder : null;
    const { playlists } = folder;
    this.renderHeader();
    this.renderCrumbs();
    $('#count').textContent = tracks.length ? `${tracks.length} track${tracks.length > 1 ? 's' : ''}` : '';

    const row = (cls, name, icon, onclick) => {
      const node = el('button', { className: `row ${cls}`, onclick });
      node.innerHTML = `<span class="icon">${icon}</span><span class="name"></span>${cls === 'track' ? '' : `<span class="chevron">${ICONS.chevron}</span>`}`;
      node.querySelector('.name').dataset.full = name;
      return node;
    };
    const groups = [];
    if (playlists.length) {
      groups.push(el('div', { className: 'group' },
        ...playlists.map(p => row('playlist', p.title, ICONS.playlist, () => view.openList(p)))));
    }
    if (folders.length) {
      groups.push(el('div', { className: 'group' },
        ...folders.map(f => row('folder', f.name, ICONS.folder, () => view.enter(f)))));
    }
    if (tracks.length) {
      groups.push(el('div', { className: 'group' }, ...tracks.map((t, i) => {
        const node = row('track', t.title, '', () => player.play(tracks, i, 0, list));
        node.dataset.key = t.key;
        node.dataset.ext = extension(t.name);
        return node;
      })));
    }
    if (list?.missing && tracks.length) groups.push(el('p', { className: 'note', textContent: missingText(list) }));
    if (!tracks.length && !folders.length && !playlists.length) {
      const text = list ? (list.missing ? missingText(list) : 'This playlist is empty.')
        : 'No subfolders or audio files here.';
      groups.push(el('p', { className: 'empty', textContent: text }));
    }
    $('#list').replaceChildren(...groups);
    scrollTo(0, 0);
    this.markPlaying(true);
    fitNames();
    this.renderPlayer();
  },

  renderCrumbs() {
    const names = [view.root, ...view.path].map(f => f.isList ? f.title : folderName(f.name));
    $('#crumbs').replaceChildren(...names.flatMap((name, depth) => {
      const crumb = depth === names.length - 1
        ? el('span', { className: 'crumb current', textContent: name })
        : el('button', { className: 'crumb', textContent: name, onclick: () => view.goTo(depth) });
      return depth ? [el('span', { className: 'separator', textContent: ':' }), crumb] : [crumb];
    }));
    document.title = names.length > 1 ? `${names.at(-1)} - Attacca` : 'Attacca';
  },

  // The playing track shows a speaker and a bold name (refitted, since bold is wider).
  markPlaying(all = false) {
    const key = player.active ? player.track?.key : null;
    for (const row of document.querySelectorAll('.row.track')) {
      const on = row.dataset.key === key;
      if (!all && row.classList.contains('playing') === on) continue;
      row.classList.toggle('playing', on);
      row.querySelector('.icon').innerHTML = on ? ICONS.playing : fileIcon(row.dataset.ext);
      if (!all) fitNames([row]);
    }
  },

  // Shown once a folder is open. Before the first track it holds a hint and greyed controls.
  renderPlayer() {
    const t = player.track, shown = !!(t || view.root);
    $('#player').hidden = !shown;
    $('#player').classList.toggle('idle', !t);
    document.body.classList.toggle('with-player', shown);
    for (const id of ['#prev', '#play', '#next']) $(id).disabled = !t;
    const f = view.root && view.folder;
    const hint = !f || f.tracks.length ? 'Tap a track in the list above to start playing the music.'
      : f.folders.length || f.playlists.length ? 'Open a folder or playlist above to see its tracks.'
      : '';                                                // the list itself says the folder is empty
    $('#now-name').textContent = t ? t.name : hint;
    $('#now-index').textContent = t ? `${player.index + 1} of ${player.queue.length}` : '';
    $('#starting').hidden = !player.check;
    $('#play').classList.toggle('playing', player.playing);
    $('#play').setAttribute('aria-label', player.playing ? 'Pause' : 'Play');
    this.markPlaying();
    this.renderProgress();
  },

  renderProgress() {
    if (this.seeking) return;
    const d = player.duration, t = player.position, bar = $('#seek');
    bar.max = d || 1;
    bar.value = d ? t : 0;
    bar.disabled = !d;
    bar.style.setProperty('--fill', d ? `${(t / d) * 100}%` : '0%');
    $('#elapsed').textContent = clock(d ? t : 0);
    $('#total').textContent = d ? clock(d) : '-:--';
  },

  toast(message) {
    const box = $('#toast');
    box.textContent = message;
    box.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { box.hidden = true; }, 6000);
  },
};

// ------------------------------------------------------------------ picking a folder

// After Open, Safari lists every file in the folder (from iCloud if needed) before the page gets
// anything, which can take many seconds, and it ignores new picker taps meanwhile. From the tap
// until the files arrive (or the picker is cancelled) the header says so.
const reading = {
  on: false,
  timer: 0,
  set(on) {
    this.on = on;
    clearTimeout(this.timer);
    if (on) this.timer = setTimeout(() => this.set(false), 60000);   // Safari never reported back
    ui.renderHeader();
  },
};

// The tap that opens the picker also unlocks audio.
function pick() {
  player.unlock();
  if (reading.on) ui.toast('Still reading the folder. Large or iCloud folders can take a while.');
  $('#picker').click();
  reading.set(true);
}

function onPicked(files) {
  reading.set(false);
  if (!files.length) {
    ui.toast('No files came back from that folder. If it is in iCloud Drive, wait a moment and pick it again.');
    return;
  }
  const library = buildLibrary(files);
  if (!library.folders.length && !library.tracks.length && !library.playlists.length) {
    ui.toast(`"${folderName(library.name)}" has no audio files Attacca can play.`);
    return;
  }
  view.open(library);
}

// ------------------------------------------------------------------ wiring

$('#picker').onchange = e => {
  const files = [...e.target.files];
  e.target.value = '';
  onPicked(files);
};
$('#picker').addEventListener('cancel', () => reading.set(false));

// In a folder, tapping anywhere in the header picks a folder; parent crumbs navigate up.
$('header .wrap').onclick = e => {
  if (view.root && !e.target.closest('button.crumb')) pick();
};

$('#prev').onclick = () => player.previous();
$('#play').onclick = () => player.toggle();
$('#next').onclick = () => player.next();
$('#seek').oninput = e => {
  ui.seeking = true;
  $('#elapsed').textContent = clock(+e.target.value);
  e.target.style.setProperty('--fill', `${(e.target.value / e.target.max) * 100}%`);
};
$('#seek').onchange = e => {
  ui.seeking = false;
  player.seek(+e.target.value);
};
$('#toast').onclick = () => { $('#toast').hidden = true; };

addEventListener('popstate', e => { if (view.root) view.onPopState(e.state); });
addEventListener('resize', () => fitNames());
addEventListener('pagehide', () => player.save(true));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) player.save(true);
  else ui.renderProgress();                                // not drawn while the screen was off
});

lockScreen.init();
if (supportedDevice()) ui.renderStart(); else ui.renderUnsupported();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
