// Attacca: plays every audio file in a folder, in file-name order, without gaps.
// iPhone web app (Safari, iOS 18.4+). No build step, no dependencies.
'use strict';

const VERSION = '2.5.6';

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

// Only files Safari can decode are listed.
const TYPES = {
  mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', mp4: 'audio/mp4', aac: 'audio/aac',
  flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg; codecs=opus',
  wav: 'audio/wav', aif: 'audio/aiff', aiff: 'audio/aiff', caf: 'audio/x-caf', webm: 'audio/webm',
};
const probe = document.createElement('audio');
const PLAYABLE = new Set(Object.keys(TYPES).filter(ext => probe.canPlayType(TYPES[ext])));

const extension = name => name.slice(name.lastIndexOf('.') + 1).toLowerCase();
const isAudio = name => name.includes('.') && PLAYABLE.has(extension(name));
const stripExtension = name => name.includes('.') ? name.slice(0, name.lastIndexOf('.')) : name;

// Natural order: "Track 2" before "Track 10".
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byName = (a, b) => collator.compare(a.name, b.name);

// ------------------------------------------------------------------ library

// Safari's folder picker returns every file in the folder as a flat list with relative
// paths. Build the whole tree once:
//   folder = { name, key, folders: [folder], tracks: [track], sub: Map(name -> folder) }
//   track  = { name, title, key, file, folder }
// key is the path below the picked folder ('/Sub/Track.mp3') and identifies an item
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
    localStorage.setItem('attacca', JSON.stringify({ ...this.get(), ...patch }));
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

// Gapless playback with Web Audio. Each track is decoded to an AudioBuffer, and the next
// track is scheduled to start on the exact sample the current one ends. Only the current
// and next buffers are kept.
//
// iPhone specifics:
// - The "playback" audio session keeps audio going when the phone is locked and ignores
//   the silent switch.
// - Decoding while a track starts makes it stutter, so the next track is decoded a few
//   seconds in, and a new track waits for any decode still running.
const player = {
  queue: [],             // tracks of the folder being played
  index: 0,
  paused: false,
  loading: false,
  ctx: null,
  gain: null,
  segments: [],          // scheduled sources; [0] is audible, [1] is the queued next track
  buffers: new Map(),    // queue index -> Promise<AudioBuffer>
  decoding: new Set(),   // decodes in flight, including ones no longer wanted
  gen: 0,                // bumped on every jump; older async work is dropped
  nextTimer: 0,
  nextPending: false,
  fadeEnd: 0,            // context time when the last fade-out ends
  lastPos: 0,            // last known position, kept if iOS drops the sources
  lastSave: 0,
  clock: { t: -1, at: 0, kicked: 0 },   // watchdog on ctx.currentTime (see checkStalled)
  stalled: false,        // the context got stuck; the next tap replaces it

  get track() { return this.queue[this.index] ?? null; },
  get active() { return this.segments.length > 0 || this.loading; },
  get duration() { return this.segments[0]?.buf.duration ?? 0; },
  get position() {
    const s = this.segments[0];
    if (!s) return this.lastPos;
    return Math.min(s.buf.duration, Math.max(0, this.ctx.currentTime - s.when) + s.offset);
  },

  // Must run inside a tap: Safari only starts audio from one. Never un-pauses.
  unlock() {
    if (this.ctx && this.stalled) this.rebuild();
    if (this.ctx) { if (!this.paused) this.ctx.resume(); return; }
    try { navigator.audioSession.type = 'playback'; } catch {}
    this.makeContext();
    lockScreen.init();
    setInterval(() => this.tick(), 250);
  },

  makeContext() {
    this.ctx = new AudioContext({ latencyHint: 'playback' });
    this.gain = this.ctx.createGain();
    this.gain.connect(this.ctx.destination);
    this.fadeEnd = 0;
  },

  // A stuck context may never resume, so replace it. Decoded buffers work in any context and
  // are kept; the track restarts from lastPos on the next start().
  rebuild() {
    this.stalled = false;
    this.gen++;
    this.stop();
    this.loading = false;
    try { this.ctx.close(); } catch {}
    this.makeContext();
  },

  // ---- controls

  play(tracks, i, pos = 0) {
    this.unlock();
    this.queue = tracks;
    this.buffers.clear();
    this.start(i, pos);
  },

  resumeSaved(root, { key, pos }) {
    const names = key.split('/').slice(1);
    const name = names.pop();
    const tracks = findFolder(root, names)?.tracks ?? [];
    const i = tracks.findIndex(t => t.name === name);
    if (i !== -1) this.play(tracks, i, pos);
  },

  toggle() { this.paused || !this.active ? this.resume() : this.pause(); },

  pause() {
    if (!this.active) return;
    this.lastPos = this.position;
    this.paused = true;
    this.ctx.suspend();
    this.save(true);
    this.changed();
  },

  resume() {
    if (!this.track) return;
    if (this.stalled) this.unlock();
    if (!this.active) { this.start(this.index, this.lastPos); return; }
    this.paused = false;
    this.ctx.resume();
    this.changed();
  },

  next() { this.queue[this.index + 1] ? this.start(this.index + 1) : this.finish(); },

  previous() {
    if (this.position > 3 || this.index === 0) this.seek(0);
    else this.start(this.index - 1);
  },

  seek(t) {
    const s = this.segments[0];
    if (!s) return;
    this.gen++;
    this.stop();
    this.lastPos = Math.max(0, Math.min(t, s.buf.duration - 0.05));
    this.schedule(s.i, s.buf, this.lastPos, this.startTime());
    this.changed();
  },

  // ---- internals

  decode(i) {
    if (!this.buffers.has(i)) {
      const p = this.queue[i].file.arrayBuffer().then(bytes => this.ctx.decodeAudioData(bytes));
      const done = () => this.decoding.delete(p);
      this.decoding.add(p);
      p.then(done, done);
      this.buffers.set(i, p);
    }
    return this.buffers.get(i);
  },

  keepBuffers(i) {
    for (const k of this.buffers.keys()) if (k !== i && k !== i + 1) this.buffers.delete(k);
  },

  async start(i, pos = 0) {
    const g = ++this.gen;
    this.stop();
    if (!this.queue[i]) { this.finish(); return; }
    Object.assign(this, { index: i, loading: true, paused: false, lastPos: pos });
    this.keepBuffers(i);
    this.ctx.resume();
    this.changed();
    let buf;
    try {
      buf = await this.decode(i);
      await Promise.allSettled([...this.decoding]);
    } catch (err) {
      if (g !== this.gen) return;
      this.buffers.delete(i);
      ui.toast(`Skipped "${this.queue[i].title}": ${errorText(err)}`);
      this.start(i + 1);
      return;
    }
    if (g !== this.gen) return;
    this.loading = false;
    this.schedule(i, buf, pos < buf.duration - 1 ? pos : 0, this.startTime());
    this.changed();
  },

  schedule(i, buf, offset, when) {
    const src = this.ctx.createBufferSource();
    src.buffer = buf;
    src.connect(this.gain);
    src.start(when, offset);
    const seg = { i, buf, src, when, offset };
    src.onended = () => this.ended(seg);
    this.segments.push(seg);
    if (this.segments.length === 1) this.decodeNextLater();
  },

  // Start a little ahead of now and after any fade-out, at full volume.
  startTime() {
    const t = Math.max(this.ctx.currentTime + 0.05, this.fadeEnd + 0.01);
    this.gain.gain.setValueAtTime(1, t);
    return t;
  },

  // Decode the next track a few seconds into this one, not while it is starting.
  decodeNextLater() {
    clearTimeout(this.nextTimer);
    const s = this.segments[0], g = this.gen;
    if (!this.queue[s.i + 1]) return;
    const wait = Math.min(8, (s.buf.duration - s.offset) / 3);
    this.nextTimer = setTimeout(() => { if (g === this.gen) this.queueNext(); }, wait * 1000);
  },

  // Decode the next playable track and schedule it on the sample the current one ends.
  async queueNext() {
    const cur = this.segments[0];
    if (!cur || this.segments.length > 1 || this.nextPending) return;
    const g = this.gen;
    this.nextPending = true;
    let j = cur.i + 1, buf = null;
    for (; this.queue[j]; j++) {
      try { buf = await this.decode(j); break; }
      catch (err) {
        if (g !== this.gen) return;
        this.buffers.delete(j);
        ui.toast(`Skipped "${this.queue[j].title}": ${errorText(err)}`);
      }
    }
    if (g !== this.gen) return;
    this.nextPending = false;
    if (!buf) return;
    const now = this.segments[0];
    if (now) {
      const end = now.when + now.buf.duration - now.offset;
      this.schedule(j, buf, 0, Math.max(end, this.ctx.currentTime + 0.02));
    } else {
      // The current track ended while this one was decoding.
      Object.assign(this, { index: j, loading: false, lastPos: 0 });
      this.schedule(j, buf, 0, this.startTime());
      this.changed();
    }
  },

  ended(seg) {
    const k = this.segments.indexOf(seg);
    if (k === -1) return;
    this.segments.splice(k, 1);
    if (this.segments.length) { this.advance(); return; }
    if (this.nextPending) { this.loading = true; this.changed(); return; }
    if (this.queue[seg.i + 1]) { this.start(seg.i + 1); return; }   // the decode timer never ran
    this.finish();
  },

  // The queued next track has become audible.
  advance() {
    Object.assign(this, { index: this.segments[0].i, lastPos: 0 });
    this.keepBuffers(this.index);
    this.decodeNextLater();
    this.changed();
  },

  // Safari's AudioContext can stop its clock while the page thinks it is playing: after the
  // app has been closed for a while, the first track can sit at 0:00 with no sound while
  // ctx.state still says "running" and the lock screen (the silent <audio>) runs on. A pause
  // and play cures it, so the watchdog does the same: if the clock has not moved for 1 s, it
  // suspends and resumes the context. If the clock is still stuck 2 s later, it pauses and
  // asks for a tap, which replaces the context.
  checkStalled() {
    const c = this.clock, now = Date.now(), t = this.ctx.currentTime;
    if (!this.segments.length || this.paused || t !== c.t) {
      Object.assign(c, { t, at: now, kicked: 0 });
      return;
    }
    if (!c.kicked) {
      if (now - c.at >= 1000) { c.kicked = now; this.kick(); }
      return;
    }
    if (now - c.kicked < 2000) return;
    Object.assign(c, { at: now, kicked: 0 });
    this.pause();
    this.stalled = true;
    ui.toast('Safari\'s audio did not start. Tap Play to restart it.');
  },

  // What a manual pause and play does to the context, without touching the play state.
  kick() {
    const ctx = this.ctx;
    ctx.suspend()
      .then(() => { if (ctx === this.ctx && !this.paused) return ctx.resume(); })
      .catch(() => {});
  },

  tick() {
    this.checkStalled();
    if (this.segments.length > 1 && this.ctx.currentTime >= this.segments[1].when) {
      this.segments.shift();
      this.advance();
    }
    if (this.segments.length) this.lastPos = this.position;
    if (!this.paused) this.save();
    ui.renderProgress();
  },

  // Stop everything with a 40 ms fade (an instant cut clicks).
  stop() {
    clearTimeout(this.nextTimer);
    this.nextPending = false;
    if (!this.segments.length) return;
    const now = this.ctx.currentTime, g = this.gain.gain;
    g.cancelScheduledValues(now);
    g.setValueAtTime(g.value, now);
    g.linearRampToValueAtTime(0, now + 0.04);
    this.fadeEnd = now + 0.05;
    for (const s of this.segments) {
      s.src.onended = null;
      s.src.stop(this.fadeEnd);
    }
    this.segments = [];
  },

  // Stop and forget the queue: the player bar goes back to its "tap a track" hint.
  reset() {
    if (!this.ctx) return;
    this.gen++;
    this.stop();
    this.buffers.clear();
    Object.assign(this, { queue: [], index: 0, loading: false, paused: false, lastPos: 0 });
    this.changed();
  },

  finish() {
    this.gen++;
    this.stop();
    if (this.index >= this.queue.length - 1) store.set({ playing: null });   // folder done
    Object.assign(this, { loading: false, paused: false, lastPos: 0 });
    this.changed();
  },

  // Remember the track and position, at most every 2 s unless forced.
  save(force = false) {
    if (!this.track || !this.segments.length) return;
    if (!force && Date.now() - this.lastSave < 2000) return;
    this.lastSave = Date.now();
    store.set({ playing: { key: this.track.key, pos: Math.floor(this.position) } });
  },

  changed() {
    lockScreen.update();
    ui.renderPlayer();
  },
};

// ------------------------------------------------------------------ lock screen

// iOS only sends lock-screen previous/next/scrub to a page with a playing <audio> element,
// and shows that element's time. So a silent clip as long as the current track plays
// alongside the music, kept at the same position and play state.
const lockScreen = {
  el: null,
  length: 0,
  swapping: false,

  init() {
    this.el = new Audio(silentWav(1));
    this.length = 1;
    this.el.play().catch(() => {});
    // iOS may pause or play the clip itself; the music follows.
    this.el.onpause = () => {
      if (!this.swapping && !this.el.ended && !player.paused && player.segments.length) player.pause();
    };
    this.el.onplay = () => {
      if (!this.swapping && player.paused) player.resume();
    };
    const on = (action, fn) => { try { navigator.mediaSession.setActionHandler(action, fn); } catch {} };
    on('play', () => player.resume());
    on('pause', () => player.pause());
    on('previoustrack', () => player.previous());
    on('nexttrack', () => player.next());
    on('seekto', e => player.seek(e.seekTime));
  },

  update() {
    if (!this.el) return;
    const t = player.track, session = navigator.mediaSession;
    if (!t || !player.active) {
      session.metadata = null;
      this.el.pause();
      return;
    }
    if (session.metadata?.title !== t.title) {
      session.metadata = new MediaMetadata({
        title: t.title, album: t.folder.name, artist: 'Attacca',
        artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
      });
    }
    this.sync();
  },

  sync() {
    const s = player.segments[0];
    if (!s) return;
    const length = s.buf.duration + 0.25;          // a hair longer, so it never ends first
    if (Math.abs(this.length - length) > 0.1) {
      this.swapping = true;
      URL.revokeObjectURL(this.el.src);
      this.el.src = silentWav(length);
      this.length = length;
      const done = () => { this.swapping = false; };
      this.el.addEventListener('loadedmetadata', () => {
        this.el.currentTime = player.position;
        (player.paused ? Promise.resolve(this.el.pause()) : this.el.play()).catch(() => {}).finally(done);
      }, { once: true });
      this.el.addEventListener('error', done, { once: true });
      return;
    }
    if (this.swapping) return;
    if (Math.abs(this.el.currentTime - player.position) > 1) this.el.currentTime = player.position;
    if (player.paused !== this.el.paused) player.paused ? this.el.pause() : this.el.play().catch(() => {});
  },
};

// Silent WAV of the given length: 8 kHz, 8-bit mono, 8 KB per second.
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
  if (err?.name === 'EncodingError' || err?.name === 'NotSupportedError') return 'Safari cannot play this file.';
  if (err?.name === 'NotReadableError' || err?.name === 'NotFoundError') return 'the file could not be read.';
  return err?.message || String(err);
}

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

// Opens in a new tab: from the Home Screen app, a same-tab link would replace the player.
const aboutLink = () => el('a', {
  className: 'about', href: 'https://jagmsingh.com/Attacca/Attacca.html', target: '_blank', rel: 'noopener',
  textContent: 'What is Attacca?',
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
    const last = store.get().root;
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
          el('h2', { textContent: 'Install on the iPhone' }),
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
    const names = [view.root.name, ...view.path.map(f => f.name)];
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
    $('#now-name').textContent = t ? t.name : 'Tap a track in the list above to start playing the music.';
    $('#now-index').textContent = t ? `${player.index + 1} of ${player.queue.length}` : '';
    $('#loading').hidden = !player.loading;
    const playing = player.active && !player.paused;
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
    ui.toast(`"${library.name}" has no audio files Attacca can play.`);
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
document.addEventListener('visibilitychange', () => { if (document.hidden) player.save(true); });

if (supportedDevice()) ui.renderStart(); else ui.renderUnsupported();

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}
