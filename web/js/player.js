// The player: a queue of tracks (a folder's or a playlist's) played through one <audio> element,
// so iOS uses its native media pipeline: large output buffers, lock-screen controls, Now Playing.
// Each track plays from its own file; when it finishes, the next one loads, with a short gap.
import { store } from './store.js';
import { folderName, opusLength } from './library.js';

const audio = new Audio();
audio.preload = 'auto';

// Set by main.js: changed() after any change worth drawing, tick() as the time moves, toast(message).
const hooks = { changed() {}, tick() {}, toast() {} };
export const onPlayer = h => Object.assign(hooks, h);

export const player = {
  queue: [],
  list: null,            // the playlist being played, or null for a folder
  index: 0,
  url: '',               // object URL of the loaded track; empty when none is loaded
  pending: null,         // a position to start from, applied once Safari knows the track's length
  length: 0,             // the track's true length, read from an Opus file; 0 if not known
  target: null,          // where the player's own seek is going; null when it is not seeking
  ownSeek: false,        // the next seeking event belongs to the player's own seek
  check: null,           // start check in progress: { from, timer }
  unlocked: false,
  lastSave: 0,

  get track() { return this.queue[this.index] ?? null; },
  get active() { return !!this.url; },
  get playing() { return this.active && !audio.paused; },  // includes a start being checked
  get position() { return this.active ? this.pending ?? (audio.currentTime || 0) : 0; },
  get duration() {
    if (!this.active) return 0;
    return this.length || (Number.isFinite(audio.duration) ? audio.duration : 0);
  },

  // Safari lets a page start audio only from a tap. The tap that opens the folder picker plays a
  // moment of silence, so a resumed track and every later one can start without a tap.
  unlock() {
    try { navigator.audioSession.type = 'playback'; } catch {}   // keeps playing when locked
    if (this.unlocked) return;
    this.unlocked = true;
    audio.src = silentWav(0.1);
    audio.play().catch(() => {});
  },

  // ---- controls

  play(tracks, index, pos = 0, list = null) {
    this.queue = tracks;
    this.list = list;
    this.start(index, pos);
  },

  toggle() {
    if (!this.track) return;
    if (!this.active) this.start(this.index);
    else if (audio.paused) this.resume();
    else audio.pause();                                    // also ends a start check
  },

  next() { this.start(this.index + 1); },

  previous() {
    if (this.position > 3 || this.index === 0) this.seek(0);
    else this.start(this.index - 1);
  },

  seek(t) {
    if (!this.active) return;
    if (this.pending !== null || !audio.readyState) this.pending = t;   // applied once the length is known
    else {
      this.moveTo(t);
      if (this.check) this.check.from = t;                 // measure the start from the new spot
    }
    this.changed();
  },

  // Every seek the player makes goes through here, so onSeeking can tell it from the end of a track.
  moveTo(t) {
    this.target = t;
    this.ownSeek = true;
    audio.currentTime = t;
  },

  // A different folder: forget the queue.
  reset() {
    this.unload();
    this.queue = [];
    this.list = null;
    this.index = 0;
    this.changed();
  },

  // ---- loading

  // Loads track i and plays it at once. When started by a tap, play() runs inside the tap, which
  // Safari always honours. A saved position waits for the track's length (onMetadata).
  //
  // Every track but the last has loop on, although none repeats. When a track ends, Safari closes
  // the app's audio session, and with another app on screen iOS does not let it open again, so the
  // next track would load and stay paused. With loop on, the track jumps back to 0:00 instead of
  // ending, the session stays open, and onSeeking starts the next track. Do not pause before
  // changing the source: in the background, some iOS versions close the session on a pause too.
  start(i, pos = 0) {
    this.endCheck();
    if (!this.queue[i]) { this.finish(); return; }
    this.index = i;
    this.pending = pos > 0 ? pos : null;
    this.length = 0;
    this.target = null;
    this.ownSeek = false;
    const old = this.url;
    this.url = URL.createObjectURL(this.queue[i].file);
    audio.loop = i < this.queue.length - 1;
    audio.src = this.url;
    if (old) URL.revokeObjectURL(old);
    this.resume();
    this.readLength();
    this.save(true);
    this.changed();
  },

  // Safari estimates an Opus track's length from the bitrate of its first seconds, so a silent start
  // can turn 3 minutes into 14. The file gives the true length. If it can't be read, Safari's stays.
  async readLength() {
    const url = this.url;
    const length = await opusLength(this.track.file).catch(() => 0);
    if (!length || url !== this.url) return;               // another track has loaded meanwhile
    this.length = length;
    this.changed();
  },

  resume() {
    const url = this.url;
    audio.play().catch(err => {
      if (url !== this.url || err.name === 'AbortError') return;   // replaced or paused meanwhile
      if (err.name === 'NotAllowedError') this.stuck();            // Safari refused to play
    });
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

  // Past the last track: nothing loaded; Play starts the last track again.
  finish() {
    this.unload();
    store.set({ playing: null });
    this.changed();
  },

  // ---- start check
  //
  // Safari sometimes accepts a play and produces nothing: the time stays put, with no sound, even
  // after its own "playing" event. So every start is checked, however it came (the app, a tap,
  // the lock screen, Bluetooth or car controls, the end of a call): all fire the element's play
  // event, which arms the check. Started means the time has moved forward.
  //   - Started: the check is done.
  //   - Not started after 4 s: one pause and play, as a manual pause and play does.
  //   - Still not started 4 s later, or Safari refuses: stopped where it is, and a message asks
  //     for a tap, which Safari honours.
  // Any pause (the user, or iOS giving the audio to a call or another app) ends the check.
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

  endCheck() {
    if (this.check) clearTimeout(this.check.timer);
    this.check = null;
  },

  stuck() {
    this.endCheck();
    audio.pause();
    this.changed();
    hooks.toast('The track did not start. Tap Play to start it.');
  },

  // ---- <audio> events

  onMetadata() {
    if (this.pending === null) return;
    const pos = this.pending;
    this.pending = null;
    if (this.duration && pos >= this.duration - 1) { this.next(); return; }   // saved at the very end
    this.moveTo(pos);
    if (this.check) this.check.from = pos;
  },

  onTime() {
    if (!audio.seeking) this.ownSeek = false;              // a seek Safari ignored sends no seeking event
    if (this.check && this.pending === null && audio.currentTime > this.check.from + 0.2) {
      this.endCheck();
      this.changed();
    }
    this.save();
    hooks.tick();
  },

  onPause() {
    if (audio.paused) this.endCheck();                     // the check's own retry is playing again
    this.save(true);
    this.changed();
  },

  // A jump to the start that the player did not make: a track with loop on has finished. The
  // player's own seek is let through wherever it lands, as Safari can miss and land at 0:00. When
  // seeks follow each other quickly, a second event is known by its target.
  onSeeking() {
    const own = this.ownSeek;
    this.ownSeek = false;
    if (own) return;
    if (!this.active || !audio.loop || audio.currentTime > 1) return;
    if (this.target !== null && Math.abs(audio.currentTime - this.target) < 1) return;
    this.start(this.index + 1);
  },

  onSeeked() {
    if (!audio.seeking) this.target = null;                // unless another seek has begun
    this.changed();
  },

  // The last track, which has loop off.
  onEnded() {
    if (this.active) this.start(this.index + 1);           // not for the unlock clip
  },

  onError() {
    if (!this.active || !audio.error) return;              // the unlock clip, or a source being replaced
    hooks.toast(`Skipped "${this.track.title}": ${errorText(audio.error)}`);
    this.start(this.index + 1);
  },

  // The track and position: at most every 15 s, unless forced.
  save(force = false) {
    if (!this.active || (!force && Date.now() - this.lastSave < 15000)) return;
    this.lastSave = Date.now();
    store.set({ playing: { key: this.track.key, pos: Math.floor(this.position), list: this.list?.key ?? null } });
  },

  changed() {
    lockScreen.update();
    hooks.changed();
  },
};

audio.addEventListener('play', () => player.armCheck());
audio.addEventListener('pause', () => player.onPause());
audio.addEventListener('timeupdate', () => player.onTime());
audio.addEventListener('loadedmetadata', () => player.onMetadata());
audio.addEventListener('seeking', () => player.onSeeking());
audio.addEventListener('seeked', () => player.onSeeked());
audio.addEventListener('durationchange', () => player.changed());   // Safari refines its estimate
audio.addEventListener('ended', () => player.onEnded());
audio.addEventListener('error', () => player.onError());

// The <audio> element gives the lock screen play, pause and the position. Previous, next and
// scrub go to the player, which moves through the queue. The album line shows the playlist's
// name, or the track's folder.
const lockScreen = {
  shown: '',

  init() {
    const on = (action, fn) => { try { navigator.mediaSession.setActionHandler(action, fn); } catch {} };
    on('previoustrack', () => player.previous());
    on('nexttrack', () => player.next());
    on('seekto', e => player.seek(e.seekTime));
  },

  update() {
    const session = navigator.mediaSession, t = player.track;
    if (!session) return;
    if (!t || !player.active) { session.metadata = null; this.shown = ''; return; }
    const album = player.list ? player.list.title : folderName(t.folder.name);
    if (this.shown === `${t.key}|${album}`) return;
    this.shown = `${t.key}|${album}`;
    session.metadata = new MediaMetadata({
      title: t.title, album, artist: 'Attacca',
      artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
    });
  },
};
lockScreen.init();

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
