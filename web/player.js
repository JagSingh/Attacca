// The player: plays the tracks of a folder or playlist in order through one <audio> element, and
// connects it to the lock screen. Each track plays from its own file, with a short gap between.
//
// Three things here look odd, and are needed on the iPhone:
//
// 1. Every track but the last has loop on, although none repeats. When a track ends, Safari closes
//    the app's audio session, and with another app on screen iOS won't open it again, so the next
//    track would load and stay paused. With loop on, the track jumps back to 0:00 instead, the
//    session stays open, and onSeeking starts the next track. For the same reason, don't pause
//    before changing the source.
// 2. Every start is checked. Safari sometimes accepts a play and then does nothing: no sound, and the
//    time stands still. If the time hasn't moved after 4 s, the player pauses and plays once more. If
//    that doesn't help within 4 s, it stops and asks for a tap, which Safari always honours.
// 3. An Opus track's length is read from the file. Safari only guesses it from the first seconds,
//    and a silent start can turn 3 minutes into 14.
//
// When iOS gives the audio to a call or another app, it pauses the element. That counts as a pause
// by the user: the player never takes the audio back.
import { opusLength } from './library.js';

const CHECK_MS = 4000;
const MAX_FAILURES = 3;                                    // unreadable tracks in a row before stopping

const audio = new Audio();
audio.preload = 'auto';

export const player = {
  source: null,          // the folder or playlist being played
  index: 0,              // the current track in source.tracks
  url: '',               // the loaded file's object URL; empty when nothing is loaded
  startAt: null,         // where to start, until Safari has loaded enough to go there
  lastTime: 0,           // the last known position
  length: 0,             // the true length of an Opus track, once read
  heard: false,          // this track has really started
  check: null,           // the start check while it runs: { from, timer }
  failures: 0,           // unreadable tracks since the last one heard
  retry: null,           // the first of them, { index, position }

  // Set by app.js. changed: something to draw or save. time: the position moved. finished: the last
  // track ended. message: something to tell the user.
  on: { changed() {}, time() {}, finished() {}, message() {} },

  get track() { return this.source?.tracks[this.index]; },
  get playing() { return !!this.url && !audio.paused; },
  get position() { return this.url ? this.startAt ?? audio.currentTime : 0; },
  get duration() { return this.url ? this.length || (Number.isFinite(audio.duration) ? audio.duration : 0) : 0; },

  // Safari lets a page start sound only from a tap. The tap that opens the folder picker plays a
  // moment of silence, and after that tracks can start by themselves.
  unlock() {
    if (navigator.audioSession) navigator.audioSession.type = 'playback';   // plays on when locked
    if (audio.src) return;
    audio.src = silence();
    audio.play().catch(() => {});
  },

  // ---- controls

  play(source, index, position = 0) {
    this.source = source;
    this.failures = 0;
    this.load(index, position);
  },

  toggle() {
    if (!this.track) return;
    if (!this.url) this.play(this.source, this.index, this.startAt ?? 0);
    else if (audio.paused) this.resume();
    else audio.pause();
  },

  next() { this.load(this.index + 1); },

  previous() {
    if (this.position > 3 || !this.index) this.seek(0);
    else this.load(this.index - 1);
  },

  seek(position) {
    if (!this.url) return;
    this.lastTime = position;
    if (this.check) this.check.from = position;
    this.startAt = audio.readyState ? null : position;     // too early: onMetadata goes there
    if (audio.readyState) audio.currentTime = position;
    this.changed();
  },

  stop() {
    this.unload();
    this.source = null;
    this.index = 0;
    this.changed();
  },

  // ---- loading

  // Loads a track and plays it. Past the last track, the player is finished: nothing is loaded, and
  // Play starts the last track again.
  load(index, position = 0) {
    if (!this.source?.tracks[index]) {
      this.unload();
      this.on.finished();
      this.changed();
      return;
    }
    this.endCheck();
    this.index = index;
    this.startAt = position || null;
    this.lastTime = position;
    this.length = 0;
    this.heard = false;
    const old = this.url;
    this.url = URL.createObjectURL(this.track.file);
    audio.loop = index < this.source.tracks.length - 1;
    audio.src = this.url;
    if (old) URL.revokeObjectURL(old);
    this.resume();
    this.readLength();
    this.changed();
  },

  resume() {
    const url = this.url;
    audio.play().catch(err => {                            // other errors: paused, replaced or unreadable
      if (err.name === 'NotAllowedError' && url === this.url) this.askForTap();
    });
  },

  async readLength() {
    const url = this.url;
    const length = await opusLength(this.track.file).catch(() => 0);
    if (!length || url !== this.url) return;               // another track has loaded meanwhile
    this.length = length;
    this.changed();
  },

  unload() {
    this.endCheck();
    if (!this.url) return;
    URL.revokeObjectURL(this.url);
    this.url = '';
    this.startAt = null;
    this.heard = false;
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  },

  changed() {
    showOnLockScreen(this.url ? this.track : null, this.source);
    this.on.changed();
  },

  // ---- the start check

  endCheck() {
    clearTimeout(this.check?.timer);
    this.check = null;
  },

  askForTap() {
    this.endCheck();
    audio.pause();
    this.changed();
    this.on.message('The track did not start. Tap Play to start it.');
  },

  // ---- events from the <audio> element

  // However it was started: the app, the lock screen, Bluetooth, the car, or the end of a call.
  onPlay() {
    if (this.check) return;                                // the check's own second try
    const check = this.check = { from: this.position };
    check.timer = setTimeout(() => {
      audio.pause();
      this.resume();
      check.timer = setTimeout(() => this.askForTap(), CHECK_MS);
    }, CHECK_MS);
    this.changed();
  },

  onPause() {
    if (audio.paused) this.endCheck();                     // not paused: the check's second try
    this.changed();
  },

  onLoadedmetadata() {
    if (this.startAt !== null) this.seek(this.startAt);
  },

  onTimeupdate() {
    if (audio.seeking || this.startAt !== null) return;
    this.lastTime = audio.currentTime;
    if (this.check && this.lastTime > this.check.from + 0.2) {
      this.endCheck();
      this.heard = true;
      this.failures = 0;
      this.changed();
    }
    this.on.time();
  },

  // A jump from the last seconds of a track to its start is loop at work: the track has finished.
  // Any other jump is a seek, from the app or the lock screen. seek() sets lastTime first, so going
  // back to 0:00 from the last seconds isn't taken for the end.
  onSeeking() {
    const end = Math.min(this.length || Infinity, audio.duration);
    if (audio.loop && audio.currentTime < 1 && this.lastTime > Math.max(0, end - 3)) this.next();
  },

  onSeeked() { this.changed(); },
  onDurationchange() { this.changed(); },
  onEnded() { this.next(); },                              // the last track, which has loop off

  // Skips a file Safari can't play. After several in a row, or with none left, it stops where the
  // trouble began, so a folder that isn't downloaded isn't raced through and the place isn't lost.
  onError() {
    if (!audio.error) return;                              // from a file already replaced
    const reason = audio.error.code === 2 ? 'the file could not be read' : 'Safari could not play it';
    if (!this.failures++) this.retry = { index: this.index, position: this.position };
    if (this.failures < MAX_FAILURES && this.source.tracks[this.index + 1]) {
      this.on.message(`Skipped "${this.track.title}": ${reason}.`);
      this.next();
      return;
    }
    this.on.message(this.failures === 1 ? `Stopped at "${this.track.title}": ${reason}.`
      : `Stopped: ${this.failures} tracks in a row could not be played. If they are in iCloud Drive, ` +
        'they may not be downloaded.');
    this.unload();
    this.index = this.retry.index;
    this.startAt = this.retry.position || null;
    this.changed();
  },
};

// Events while nothing is loaded come from the silent clip, or from a track just unloaded.
for (const event of ['play', 'pause', 'loadedmetadata', 'timeupdate', 'seeking', 'seeked',
  'durationchange', 'ended', 'error']) {
  const handler = `on${event[0].toUpperCase()}${event.slice(1)}`;
  audio.addEventListener(event, () => { if (player.url) player[handler](); });
}

// ---- the lock screen. The element itself provides play, pause and the position.

const session = navigator.mediaSession;
session?.setActionHandler('previoustrack', () => player.previous());
session?.setActionHandler('nexttrack', () => player.next());
session?.setActionHandler('seekto', e => player.seek(e.seekTime));

let shown = '';
function showOnLockScreen(track, source) {
  const now = track ? `${track.key}|${source.key}` : '';
  if (!session || now === shown) return;
  shown = now;
  session.metadata = track ? new MediaMetadata({
    title: track.title,
    album: source.title,
    artist: 'Attacca',
    artwork: [{ src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' }],
  }) : null;
}

// A tenth of a second of silence, as a WAV file: 8 kHz, 8-bit, mono.
function silence() {
  const samples = 800;
  const text = s => [...s].map(c => c.charCodeAt(0));
  const int32 = n => [n & 255, n >> 8 & 255, n >> 16 & 255, n >> 24 & 255];
  const wav = [...text('RIFF'), ...int32(36 + samples), ...text('WAVEfmt '), ...int32(16), 1, 0, 1, 0,
    ...int32(8000), ...int32(8000), 1, 0, 8, 0, ...text('data'), ...int32(samples), ...Array(samples).fill(128)];
  return URL.createObjectURL(new Blob([new Uint8Array(wav)], { type: 'audio/wav' }));
}
