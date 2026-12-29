// Attacca: plays every audio file in a folder, in file-name order, or the tracks of a playlist.
// iPhone web app (Safari, iOS 18.4+). No build step, no dependencies.
//
// Modules: library (files -> folders, tracks, playlists), store (saved state), player (audio,
// start check, lock screen), view (navigation), ui (drawing). This file wires them to the page.
import { AUDIO_TYPES, buildLibrary, extension, folderName } from './library.js';
import { player, onPlayer } from './player.js';
import { view, onView } from './view.js';
import { ui } from './ui.js';

const $ = sel => document.querySelector(sel);

// Attacca needs Safari's folder picker, which arrived in iOS 18.4. Since iOS 26 Safari reports at
// most "iPhone OS 18_6" in its user agent, so newer versions also pass.
const MIN_IOS = [18, 4];
function supportedDevice() {
  const m = navigator.userAgent.match(/iPhone OS (\d+)_(\d+)/);
  if (!m) return false;                                    // not an iPhone
  const [major, minor] = [+m[1], +m[2]];
  return major > MIN_IOS[0] || (major === MIN_IOS[0] && minor >= MIN_IOS[1]);
}

// Only files Safari says it can play are listed.
const probe = document.createElement('audio');
const playable = new Set(Object.keys(AUDIO_TYPES).filter(ext => probe.canPlayType(AUDIO_TYPES[ext])));
const isAudio = name => playable.has(extension(name));

// ------------------------------------------------------------------ picking a folder

// After Open, Safari lists every file in the folder (from iCloud if needed) before the page gets
// anything, which can take many seconds, and it ignores new picker taps meanwhile. From the tap
// until the files arrive (or the picker is cancelled) the header says so.
let readingTimer = 0;
function setReading(on) {
  ui.reading = on;
  clearTimeout(readingTimer);
  if (on) readingTimer = setTimeout(() => setReading(false), 60000);   // Safari never reported back
  ui.renderHeader();
}

// The tap that opens the picker also unlocks audio.
function pick() {
  inUse = true;
  player.unlock();
  if (ui.reading) ui.toast('Still reading the folder. Large or iCloud folders can take a while.');
  $('#picker').click();
  setReading(true);
}

function onPicked(files) {
  setReading(false);
  if (!files.length) {
    ui.toast('No files came back from that folder. If it is in iCloud Drive, wait a moment and pick it again.');
    return;
  }
  const library = buildLibrary(files, isAudio);
  if (!library.folders.length && !library.tracks.length && !library.playlists.length) {
    ui.toast(`"${folderName(library.name)}" has no audio files Attacca can play.`);
    return;
  }
  view.open(library);
}

// ------------------------------------------------------------------ new versions

// A new version downloads in the background (sw.js). This page has loaded all its files by now, so
// the new version can safely take over at once, and the page reloads to show it. If a folder has
// been asked for, the page is left alone, and the new version shows at the next refresh or launch.
let inUse = false;                                         // set by the first tap on the button
async function followVersions() {
  const sw = navigator.serviceWorker;
  if (sw.controller) {                                     // not on the first launch, which is up to date
    sw.addEventListener('controllerchange', () => { if (!inUse) location.reload(); });
  }
  const registration = await sw.register('sw.js');
  const takeOver = () => registration.waiting?.postMessage('takeOver');
  const watch = () => registration.installing?.addEventListener('statechange', takeOver);
  takeOver();                                              // downloaded earlier
  watch();                                                 // downloading now
  registration.addEventListener('updatefound', watch);     // found later
}

// ------------------------------------------------------------------ wiring

onPlayer({ changed: () => ui.renderPlayer(), tick: () => ui.tick(), toast: m => ui.toast(m) });
onView({ navigated: () => ui.renderFolder(), toast: m => ui.toast(m) });

$('#picker').onchange = e => {
  const files = [...e.target.files];
  e.target.value = '';
  onPicked(files);
};
$('#picker').addEventListener('cancel', () => setReading(false));

// In a folder, tapping anywhere in the header picks a folder; parent crumbs navigate up.
$('header .wrap').onclick = e => {
  if (view.root && !e.target.closest('button.crumb')) pick();
};

$('#prev').onclick = () => player.previous();
$('#play').onclick = () => player.toggle();
$('#next').onclick = () => player.next();
$('#seek').oninput = e => ui.drag(+e.target.value, +e.target.max);
$('#seek').onchange = e => {
  ui.seeking = false;
  player.seek(+e.target.value);
};
$('#toast').onclick = () => { $('#toast').hidden = true; };

addEventListener('popstate', e => { if (view.root) view.onPopState(e.state); });
addEventListener('resize', () => ui.fitNames());
addEventListener('pagehide', () => player.save(true));
document.addEventListener('visibilitychange', () => {
  if (document.hidden) player.save(true);
  else ui.renderProgress();                                // not drawn while the screen was off
});

if (supportedDevice()) ui.renderStart(pick); else ui.renderUnsupported(MIN_IOS.join('.'));

if ('serviceWorker' in navigator && location.protocol === 'https:') {
  followVersions().catch(() => {});
}

// For tests: hand files to the app as the picker would.
window.attacca = { onPicked, player, view };
