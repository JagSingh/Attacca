// Attacca: plays every audio file in a folder, in file-name order.
// iPhone web app (Safari, iOS 18.4+). No build step, no dependencies.
'use strict';

const VERSION = '3.1.1';

// Attacca needs Safari's folder picker, which arrived in iOS 18.4. Since iOS 26 Safari reports
// at most "iPhone OS 18_6" in its user agent, so newer versions also pass.
const MIN_IOS = [18, 4];
function supportedDevice() {
  const m = navigator.userAgent.match(/iPhone OS (\d+)_(\d+)/);
  if (!m) return false;                                  // not an iPhone
  const [major, minor] = [+m[1], +m[2]];
  return major > MIN_IOS[0] || (major === MIN_IOS[0] && minor >= MIN_IOS[1]);
}

// ------------------------------------------------------------------ formats

// Only files Safari can play are listed.
const TYPES = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac',
  flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg; codecs=opus',
  wav: 'audio/wav', aif: 'audio/aiff', aiff: 'audio/aiff', caf: 'audio/x-caf', webm: 'audio/webm',
};
const probe = document.createElement('audio');
const PLAYABLE = new Set(Object.keys(TYPES).filter(ext => probe.canPlayType(TYPES[ext])));

const extension = name => name.slice(name.lastIndexOf('.') + 1).toLowerCase();
const isAudio = name => name.includes('.') && PLAYABLE.has(extension(name));
// iCloud Drive's own folder is named com~apple~CloudDocs on disk.
const folderName = name => name === 'com~apple~CloudDocs' ? 'iCloud Drive' : name;
const stripExtension = name => name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name;


// Natural order: "Track 2" before "Track 10".
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byName = (a, b) => collator.compare(a.name, b.name);

// ------------------------------------------------------------------ library

// Safari's folder picker returns every file in the folder as a flat list with relative
// paths. Build the whole tree once:
//   folder = { name, key, folders: [folder], tracks: [track], sub: Map(name -> folder) }
//   track  = { name, title, key, file, folder }
// key is the path below the picked folder ('/Sub/Track.opus') and identifies an item
// across visits.
function buildLibrary(files) {
  const newFolder = (name, key) => ({ name, key, folders: [], tracks: [], sub: new Map() });
  const first = files[0]?.webkitRelativePath.split('/')[0];
  const root = newFolder(first || 'Music', '');

  for (const file of files) {
    const parts = (file.webkitRelativePath || file.name).split('/');
    if (parts.length > 1) parts.shift();                       // the picked folder itself
    if (parts.some(p => p.startsWith('.')) || !isAudio(file.name)) continue;
    let folder = root;
    for (const name of parts.slice(0, -1)) {
      let sub = folder.sub.get(name);
      if (!sub) {
        sub = newFolder(name, `${folder.key}/${name}`);
        folder.sub.set(name, sub);
        folder.folders.push(sub);
      }
      folder = sub;
    }
    folder.tracks.push({
      name: file.name, title: stripExtension(file.name), key: `${folder.key}/${file.name}`, file, folder,
    });
  }

  (function sort(folder) {
    folder.folders.sort(byName);
    folder.tracks.sort(byName);
    folder.folders.forEach(sort);
  })(root);
  return root;
}

function findFolder(root, names) {
  let folder = root;
  for (const name of names) {
    folder = folder.sub.get(name);
    if (!folder) return null;
  }
  return folder;
}

// ------------------------------------------------------------------ saved state

// { root: folder name, path: [subfolder names], playing: { key, pos } }
const store = {
  get() {
    try { return JSON.parse(localStorage.getItem('attacca')) || {}; } catch { return {}; }
  },
  set(patch) {
    try { localStorage.setItem('attacca', JSON.stringify({ ...this.get(), ...patch })); } catch {}
  },
};

// ------------------------------------------------------------------ navigation

// The folder being viewed. Entering a folder pushes a history entry, so the breadcrumb and
// the browser's back gesture share one stack.
const view = {
  root: null,
  path: [],                                   // folders below root

  get folder() { return this.path.at(-1) ?? this.root; },

  open(root) {
    const saved = store.get();
    const same = saved.root === root.name;
    if (!same) player.reset();                 // a different folder: the old track no longer applies
    this.root = root;
    this.path = [];
    history.replaceState({ depth: 0 }, '');
    if (same) {
      for (const name of saved.path ?? []) {
        const next = this.folder.sub.get(name);
        if (!next) break;
        this.path.push(next);
        history.pushState({ depth: this.path.length }, '');
      }
    }
    store.set({ root: root.name, playing: same ? saved.playing : null });
    this.save();
    ui.renderFolder();
    // Resume where you left off only on a fresh visit; mid-session, playback is left as is.
    if (same && saved.playing && !player.track) player.resumeSaved(root, saved.playing);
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
    if (depth > this.path.length) {                 // forward into a level we no longer hold
      history.replaceState({ depth: this.path.length }, '');
      return;
    }
    this.path.length = depth;
    this.save();
    ui.renderFolder();
  },

  save() { store.set({ path: this.path.map(f => f.name) }); },
};

// ------------------------------------------------------------------ player

// All sound goes through one <audio> element, so iOS plays it with its native media pipeline:
// large output buffers, lock-screen controls, Now Playing. (Web Audio, used before 3.0, keeps
// the audio hardware in a low-latency mode and cost about twice the energy per hour.) Each
// track plays from its own file; when it ends, the next one is loaded, with a short gap.
// (3.0 also streamed Opus gaplessly through ManagedMediaSource. That depended on undocumented
// Safari limits and could take the page down, so 3.1 dropped it.)
const audio = new Audio();
audio.preload = 'auto';

const player = {
  queue: [],             // tracks of the folder being played
  index: 0,
  url: '',               // object URL on the <audio> element; empty when nothing is loaded
  gen: 0,                // bumped on every start(); older async work is dropped
  loading: false,
  lastPos: 0,            // position to show and save while a track loads
  lastSave: 0,
  shown: -1,             // second last drawn on the progress bar
  watchdog: 0,           // timer that ends a load that never starts playing
  unlocked: false,

  get track() { return this.queue[this.index] ?? null; },
  get active() { return !!this.url; },
  get playing() { return this.active && !audio.paused; },
  get position() {
    return this.loading || !this.active ? this.lastPos : audio.currentTime || 0;
  },
  get duration() {
    return this.active && Number.isFinite(audio.duration) ? audio.duration : 0;
  },

  // Must run inside a tap: Safari only lets an element play once a tap has started it. A
  // moment of silence does that, so later tracks can start without a tap.
  unlock() {
    try { navigator.audioSession.type = 'playback'; } catch {}   // keep playing when locked
    if (this.unlocked) return;
    this.unlocked = true;
    audio.src = silentWav(0.1);
    audio.play().catch(() => {});
  },

  // ---- controls

  play(tracks, i, pos = 0) {
    this.queue = tracks;
    this.start(i, pos);
  },

  resumeSaved(root, { key, pos }) {
    const names = key.split('/').slice(1);
    const name = names.pop();
    const tracks = findFolder(root, names)?.tracks ?? [];
    const i = tracks.findIndex(t => t.name === name);
    if (i !== -1) this.play(tracks, i, pos);
  },

  toggle() {
    if (!this.track) return;
    if (this.loading) { this.halt(); return; }   // stays loaded, so the next tap plays it
    if (!this.active) this.start(this.index, this.lastPos);
    else if (audio.paused) this.resume();
    else audio.pause();
  },

  resume() {
    const g = this.gen;
    audio.play().catch(err => {
      if (g !== this.gen || err.name === 'AbortError') return;   // replaced by a newer start
      if (err.name === 'NotAllowedError') this.stuck('Tap Play to start the music.');
      else if (this.loading) this.stuck('The track did not start. Tap Play to try again.');
    });
  },

  next() { this.start(this.index + 1); },

  previous() {
    if (this.position > 3 || this.index === 0) this.seek(0);
    else this.start(this.index - 1);
  },

  seek(t) {
    if (this.loading || !this.active) { this.lastPos = t; ui.renderProgress(); return; }   // applied on start
    audio.currentTime = t;
    this.changed();
  },

  // ---- loading

  async start(i, pos = 0) {
    const g = ++this.gen;
    this.unload();
    if (!this.queue[i]) { this.finish(); return; }
    Object.assign(this, { index: i, lastPos: pos, loading: true });
    this.changed();
    this.setSource(URL.createObjectURL(this.track.file));
    this.watch(g);
    await new Promise(resolve => {
      audio.addEventListener('loadedmetadata', resolve, { once: true });
      audio.addEventListener('error', resolve, { once: true });   // onError moves on
    });
    if (g !== this.gen) return;
    // A position saved at the very end of a track continues with the next one.
    if (this.lastPos && this.duration && this.lastPos >= this.duration - 1) { this.start(i + 1); return; }
    if (this.lastPos) audio.currentTime = this.lastPos;
    if (this.loading) this.resume();             // not if a tap or the watchdog paused it
  },

  // The spinner only clears on the element's "playing" event, so a play that never starts
  // would spin forever. That happens after the app has been closed for a while (for example
  // after a Bluetooth route change paused it): the track and position come back, but Safari
  // leaves play() pending. After 4 s the watchdog does what a manual pause and play does; if
  // the track is still not playing 4 s later, it pauses it where it is and asks for a tap.
  // That tap calls play() inside the tap, which Safari honours.
  watch(g) {
    clearTimeout(this.watchdog);
    const check = kicked => {
      if (g !== this.gen || !this.loading) return;
      if (!kicked) {
        if (audio.readyState >= 1) { audio.pause(); this.resume(); }   // metadata is in
        this.watchdog = setTimeout(() => check(true), 4000);
        return;
      }
      this.stuck('The track did not start. Tap Play to start it.');
    };
    this.watchdog = setTimeout(() => check(false), 4000);
  },

  // Stop a load in place: paused at its position, no spinner.
  halt() {
    clearTimeout(this.watchdog);
    this.loading = false;
    audio.pause();
    this.changed();
  },

  stuck(message) {
    this.halt();
    ui.toast(message);
  },

  setSource(url) {
    const old = this.url;
    this.url = url;
    audio.src = url;
    if (old) URL.revokeObjectURL(old);
  },

  unload() {
    if (!this.url) return;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    URL.revokeObjectURL(this.url);
    this.url = '';
  },

  // Stop and forget the queue: the player bar goes back to its "tap a track" hint.
  reset() {
    this.gen++;
    this.unload();
    Object.assign(this, { queue: [], index: 0, loading: false, lastPos: 0 });
    this.changed();
  },

  finish() {
    this.gen++;
    this.unload();
    if (this.index >= this.queue.length - 1) store.set({ playing: null });   // folder done
    Object.assign(this, { loading: false, lastPos: 0 });
    this.changed();
  },

  // ---- <audio> events

  onTime() {
    if (!this.loading) this.lastPos = this.position;
    this.save();
    const second = Math.floor(this.position);
    if (second !== this.shown && !document.hidden) {
      this.shown = second;
      ui.renderProgress();
    }
  },

  onEnded() {
    if (this.active) this.start(this.index + 1);   // not for the unlock clip
  },

  onError() {
    if (!this.active || !audio.error) return;   // the unlock clip, or a source being replaced
    ui.toast(`Skipped "${this.track.title}": ${errorText(audio.error)}`);
    this.start(this.index + 1);
  },

  // Remember the track and position, at most every 15 s unless forced.
  save(force = false) {
    if (!this.track || !this.active) return;
    if (!force && Date.now() - this.lastSave < 15000) return;
    this.lastSave = Date.now();
    store.set({ playing: { key: this.track.key, pos: Math.floor(this.position) } });
  },

  changed() {
    session.update();
    ui.renderPlayer();
  },
};

audio.addEventListener('timeupdate', () => player.onTime());
audio.addEventListener('playing', () => { player.loading = false; player.changed(); });
audio.addEventListener('pause', () => { player.save(true); player.changed(); });
audio.addEventListener('seeked', () => player.changed());
audio.addEventListener('durationchange', () => player.changed());   // Safari refines its estimate
audio.addEventListener('ended', () => player.onEnded());
audio.addEventListener('error', () => player.onError());

// Silent WAV of the given length, used once to unlock the <audio> element.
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
  if (err?.code === 4 || err?.name === 'NotSupportedError') return 'Safari cannot play this file.';
  if (err?.code === 2 || err?.name === 'NotReadableError' || err?.name === 'NotFoundError') return 'the file could not be read.';
  return err?.message || 'Safari could not play it.';
}

// ------------------------------------------------------------------ lock screen

// The <audio> element gives the lock screen its controls and position. Previous, next and
// scrub are routed to the player, which moves through the folder.
const session = {
  init() {
    const on = (action, fn) => { try { navigator.mediaSession.setActionHandler(action, fn); } catch {} };
    on('previoustrack', () => player.previous());
    on('nexttrack', () => player.next());
    on('seekto', e => player.seek(e.seekTime));
  },

  update() {
    const ms = navigator.mediaSession, t = player.track;
    if (!ms) return;
    if (!t || !player.active) { ms.metadata = null; return; }
    if (ms.metadata?.title !== t.title) {
      ms.metadata = new MediaMetadata({
        title: t.title, album: folderName(t.folder.name), artist: 'Attacca',
        artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
      });
    }
  },
};

// ------------------------------------------------------------------ UI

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
  let lo = 1, hi = text.length - 1;                    // most characters that still fit
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (fits(cut(mid))) lo = mid; else hi = mid - 1;
  }
  node.textContent = cut(lo);
}
const fitNames = (rows = document.querySelectorAll('.row')) => {
  for (const row of rows) fitName(row.querySelector('.name'));
};

// In Safari the page opens in a new tab, so the player tab stays. The Home Screen app opens
// every jagmsingh.com page in its own window, where it replaces the player with no way back;
// x-safari-https: hands it to Safari instead (an undocumented scheme Safari has accepted on
// iOS since 17).
const ABOUT = 'https://jagmsingh.com/Attacca/Attacca.html';
const aboutLink = () => el('a', {
  className: 'about', href: navigator.standalone ? ABOUT.replace(/^https:/, 'x-safari-https:') : ABOUT,
  target: '_blank', rel: 'noopener', textContent: 'What is Attacca?',
});

const ui = {
  seeking: false,

  // Header: app name before a folder is picked; then the folder button, breadcrumb, count.
  setHeader(inFolder) {
    $('#brand').hidden = inFolder;
    for (const id of ['#pick', '#crumbs', '#count']) $(id).hidden = !inFolder;
    this.renderReading();
  },

  renderUnsupported() {
    this.setHeader(false);
    $('#list').replaceChildren(
      el('div', { className: 'start unsupported' },
        el('p', { textContent: `Attacca has been tested only to work on iPhone with iOS ${MIN_IOS.join('.')} or higher.` }),
        aboutLink()),
      el('div', { className: 'version', textContent: `Attacca ${VERSION}` }));
  },

  renderStart() {
    const saved = store.get();
    const last = saved.root && [saved.root, ...(saved.path ?? [])].map(folderName).join(' : ');
    this.setHeader(false);
    // The Home Screen tip is left out when Attacca is already running from the Home Screen.
    const tips = [
      navigator.standalone ? null : ['Share → Add to Home Screen', 'to make the app available offline.'],
      ['In the Files app, long-press the music folder → Keep Downloaded', 'to keep the music available offline.'],
    ].filter(Boolean);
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
      el('div', { className: 'version', textContent: `Attacca ${VERSION}` }));
  },

  renderFolder() {
    const { folders, tracks } = view.folder;
    this.setHeader(true);
    this.renderCrumbs();
    $('#count').textContent = tracks.length ? `${tracks.length} track${tracks.length > 1 ? 's' : ''}` : '';

    const groups = [];
    if (folders.length) {
      groups.push(el('div', { className: 'group' }, ...folders.map(f => {
        const row = el('button', { className: 'row folder', onclick: () => view.enter(f) });
        row.innerHTML = `<span class="icon">${ICONS.folder}</span><span class="name"></span><span class="chevron">${ICONS.chevron}</span>`;
        row.querySelector('.name').dataset.full = f.name;
        return row;
      })));
    }
    if (tracks.length) {
      groups.push(el('div', { className: 'group' }, ...tracks.map((t, i) => {
        const row = el('button', { className: 'row track', onclick: () => player.play(tracks, i) });
        row.dataset.key = t.key;
        row.dataset.ext = extension(t.name);
        row.innerHTML = '<span class="icon"></span><span class="name"></span>';
        row.querySelector('.name').dataset.full = t.title;
        return row;
      })));
    }
    if (!groups.length) {
      groups.push(el('p', { className: 'empty', textContent: 'No subfolders or audio files here.' }));
    }
    $('#list').replaceChildren(...groups);
    scrollTo(0, 0);
    this.markPlaying(true);
    fitNames();
    this.renderPlayer();
  },

  renderCrumbs() {
    const names = [view.root.name, ...view.path.map(f => f.name)].map(folderName);
    $('#crumbs').replaceChildren(...names.flatMap((name, depth) => {
      const last = depth === names.length - 1;
      const crumb = last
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

  // Shown once a folder is open. Before the first track, it holds a hint and greyed controls.
  renderPlayer() {
    const t = player.track, shown = !!(t || view.root);
    $('#player').hidden = !shown;
    $('#player').classList.toggle('idle', !t);
    document.body.classList.toggle('with-player', shown);
    for (const id of ['#prev', '#play', '#next']) $(id).disabled = !t;
    // Before the first track, the hint fits the folder on screen: tracks, only subfolders, or
    // nothing at all (the list then says so itself).
    const f = view.root && view.folder;
    const hint = !f || f.tracks.length ? 'Tap a track in the list above to start playing the music.'
      : f.folders.length ? 'Open a folder above to see its tracks.'
      : '';
    $('#now-name').textContent = t ? t.name : hint;
    $('#now-index').textContent = t ? `${player.index + 1} of ${player.queue.length}` : '';
    $('#loading').hidden = !player.loading;
    const playing = player.playing || player.loading;
    $('#play').classList.toggle('playing', playing);
    $('#play').setAttribute('aria-label', playing ? 'Pause' : 'Play');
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

  // While a picked folder is being read: a spinner and "Reading folder" in place of the count.
  renderReading() {
    $('#reading').hidden = !reading.on;
    if (view.root) $('#count').hidden = reading.on;
  },

  toastTimer: 0,
  toast(message) {
    const box = $('#toast');
    box.textContent = message;
    box.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { box.hidden = true; }, 6000);
  },
};

// ------------------------------------------------------------------ wiring

// Opening the picker is also the tap that unlocks audio, so a resumed track can start as
// soon as the files arrive.
//
// After Open, Safari lists every file in the folder (from iCloud if needed) before the page
// gets anything, which can take many seconds, and it ignores new picker taps meanwhile. So
// from the tap until the files arrive (or the picker is cancelled) the header says so.
const reading = {
  on: false,
  timer: 0,
  start() {
    this.on = true;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.stop(), 60000);   // in case Safari never reports back
    ui.renderReading();
  },
  stop() {
    this.on = false;
    clearTimeout(this.timer);
    ui.renderReading();
  },
};

function pick() {
  if (reading.on) ui.toast('Still reading the folder. Large or iCloud folders can take a while.');
  $('#picker').click();
  player.unlock();
  reading.start();
}

$('#picker').onchange = e => {
  const files = [...e.target.files];
  e.target.value = '';
  reading.stop();
  if (!files.length) {
    ui.toast('No files came back from that folder. If it is in iCloud Drive, wait a moment and pick it again.');
    return;
  }
  const library = buildLibrary(files);
  if (!library.folders.length && !library.tracks.length) {
    ui.toast(`"${folderName(library.name)}" has no audio files Attacca can play.`);
    return;
  }
  view.open(library);
};
$('#picker').addEventListener('cancel', () => reading.stop());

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
  else ui.renderProgress();                      // not drawn while the screen was off
});

session.init();
if (supportedDevice()) ui.renderStart(); else ui.renderUnsupported();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
