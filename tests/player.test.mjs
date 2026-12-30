// The player, with a stand-in for Safari's <audio> element that the tests move along by hand.
import { beforeEach, mock, test } from 'node:test';
import assert from 'node:assert/strict';

let audio;
class FakeAudio extends EventTarget {
  constructor() { super(); audio = this; this.reset(); }
  reset() { Object.assign(this, { file: '', time: 0, paused: true, seeking: false, readyState: 0, duration: NaN, error: null }); }
  get src() { return this.file; }
  set src(url) { this.reset(); this.file = url; }
  get currentTime() { return this.time; }
  set currentTime(time) { this.jump(time); }
  send(name) { this.dispatchEvent(new Event(name)); }
  removeAttribute() { this.reset(); }
  load() {}
  // As in a browser, these events arrive a moment after the call.
  play() { if (this.paused) { this.paused = false; queueMicrotask(() => this.send('play')); } return Promise.resolve(); }
  pause() { if (!this.paused) { this.paused = true; queueMicrotask(() => this.send('pause')); } }
  // What Safari does by itself:
  jump(time) { this.time = time; this.seeking = true; this.send('seeking'); this.seeking = false; this.send('seeked'); }
  ready(duration) { this.readyState = 4; this.duration = duration; this.send('loadedmetadata'); }
  reach(time) { this.time = time; this.send('timeupdate'); }
  finish() {
    this.reach(this.duration - 0.1);
    this.time = this.duration;
    if (this.loop) this.jump(0); else { this.pause(); this.send('ended'); }
  }
  fail() { this.error = { code: 4 }; this.send('error'); }
}
globalThis.Audio = FakeAudio;
const { player } = await import('../web/player.js');

const album = { kind: 'folder', key: '/Album', title: 'Album', tracks: ['One', 'Two', 'Three', 'Four', 'Five']
  .map(title => ({ title, key: `/Album/${title}.flac`, file: new Blob() })) };
let messages, finished;
const at = () => [player.track?.title, Math.round(player.position)];

mock.timers.enable({ apis: ['setTimeout'] });
const settle = () => new Promise(setImmediate);            // lets those events arrive
async function wait(seconds) { await settle(); mock.timers.tick(seconds * 1000); await settle(); }

beforeEach(async () => {
  player.stop();
  await settle();
  messages = [];
  finished = 0;
  Object.assign(player.on, { message: text => messages.push(text), finished: () => finished++ });
});
function start(index = 0, position = 0) {
  player.play(album, index, position);
  audio.ready(200);
  audio.reach(position + 1);
}

test('each track is followed by the next without ending, until the last one ends', () => {
  start(3);
  assert.equal(audio.loop, true);
  audio.finish();
  assert.deepEqual([at(), audio.loop, finished], [['Five', 0], false, 0]);
  audio.ready(200);
  audio.finish();
  assert.deepEqual([player.url, finished], ['', 1]);
});

test('going back to the start is not taken for the end of the track', () => {
  start();
  audio.reach(7);
  audio.jump(0);                                           // -10 on the lock screen, which skips the player
  assert.deepEqual(at(), ['One', 0]);
  audio.reach(199);
  player.seek(0);
  assert.deepEqual(at(), ['One', 0]);
  audio.reach(120);
  player.previous();
  assert.deepEqual(at(), ['One', 0]);
});

test('dragging to the end moves on by one track', () => {
  start();
  player.seek(200);
  assert.deepEqual(at(), ['One', 200]);
  audio.jump(0);                                           // loop
  assert.deepEqual(at(), ['Two', 0]);
});

test('a saved position is applied once the track is ready, even past the length Safari guessed', () => {
  player.play(album, 1, 150);
  assert.deepEqual([at(), audio.time], [['Two', 150], 0]);
  audio.ready(100);
  assert.deepEqual([at(), audio.time], [['Two', 150], 150]);
});

test('unreadable tracks are skipped, but three in a row stop the player and keep the place', () => {
  start();
  player.next();
  audio.fail();
  assert.equal(player.track.title, 'Three');
  audio.ready(200);
  audio.reach(1);                                          // heard, so the count starts again

  player.play(album, 1, 90);
  for (let i = 0; i < 3; i++) audio.fail();
  assert.deepEqual([player.url, player.track.title, player.heard, finished], ['', 'Two', false, 0]);
  assert.match(messages.at(-1), /^Stopped: 3 tracks in a row/);
  player.toggle();
  assert.deepEqual(at(), ['Two', 90]);
});

test('a start that does nothing gets a second try, then asks for a tap', async () => {
  player.play(album, 0);
  audio.ready(200);
  await wait(4);
  assert.equal(player.playing, true);
  await wait(4);
  assert.deepEqual([player.playing, messages.length], [false, 1]);

  player.toggle();
  await settle();
  audio.reach(1);
  await wait(9);
  assert.deepEqual([player.playing, messages.length], [true, 1]);
});

test('a pause, by you or by iOS, is left alone', async () => {
  player.play(album, 0);
  await settle();
  audio.pause();
  await wait(9);
  assert.deepEqual([player.playing, messages], [false, []]);
});
