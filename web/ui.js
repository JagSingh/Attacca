// The screen: draws the header, the start screen, the folder list and the player bar. It reads the
// player's state and changes nothing but the page. Taps are handled by functions app.js passes in.
import { player } from './player.js';
import { missingText, trail } from './library.js';

const $ = selector => document.querySelector(selector);

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(Boolean));
  return node;
}

function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds)), two = n => String(n).padStart(2, '0');
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60;
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

const ICONS = {
  folder: '<svg viewBox="0 0 24 24"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2h8.4A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>',
  playlist: '<svg viewBox="0 0 24 24"><path class="stroke" d="M4 6h11M4 11h11M4 16h6"/><path d="M15 14.5v5.2a2.3 2.3 0 1 1-1.5-2.15V12.5l5.5-1.5v2.2z"/></svg>',
  playing: '<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z"/><path class="stroke" d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12"/></svg>',
  chevron: '<svg viewBox="0 0 24 24"><path class="stroke" d="M9 5l7 7-7 7"/></svg>',
};

// A track's icon is its file type, set diagonally.
function typeIcon(type) {
  const fit = type.length > 3 ? ' textLength="30" lengthAdjust="spacingAndGlyphs"' : '';
  return `<svg class="type" viewBox="0 0 24 24"><text x="12" y="15.2" transform="rotate(-45 12 12)"${fit}>` +
    `${type.toUpperCase()}</text></svg>`;
}

// ---- the start screen

const HOME_SCREEN = navigator.standalone;

// From the Home Screen app, the link has to open in Safari, or it would replace the player with no
// way back. x-safari-https: does that. It is undocumented, and has worked since iOS 17.
const aboutLink = () => el('a', {
  className: 'about', target: '_blank', rel: 'noopener', textContent: 'What is Attacca?',
  href: `${HOME_SCREEN ? 'x-safari-https' : 'https'}://jagmsingh.com/Attacca/Attacca.html`,
});

export function drawStart({ version, last, pick }) {
  const tip = (how, why) => el('li', {}, el('b', { textContent: how }), `, ${why}`);
  $('#list').replaceChildren(
    el('div', { className: 'start' },
      el('button', { className: 'open', onclick: pick },
        el('span', { className: 'cta', textContent: 'Open Folder in the Files App to Play' }),
        el('span', { className: 'hint', textContent: last
          ? `The previous folder was ${last}. Tap Open to continue where you left off.`
          : 'Pick a folder in iCloud Drive or On My iPhone, then tap Open.' })),
      el('section', { className: 'install' },
        el('h2', { textContent: HOME_SCREEN ? 'Play music offline' : 'Install on the iPhone' }),
        el('ul', {},
          !HOME_SCREEN && tip('Share → Add to Home Screen', 'to make the app available offline.'),
          tip('In the Files app, long-press the music folder → Keep Downloaded',
            'to keep the music available offline.'))),
      aboutLink()),
    el('div', { className: 'version', textContent: `Attacca ${version}` }));
}

export function drawUnsupported({ version, message }) {
  $('#list').replaceChildren(
    el('div', { className: 'start unsupported' }, el('p', { textContent: message }), aboutLink()),
    el('div', { className: 'version', textContent: `Attacca ${version}` }));
}

// ---- a folder, or a playlist, which looks like a folder with only tracks

let here = null;                                           // the folder or playlist on screen

// open(item) is called for a tapped folder or playlist, play(index) for a track, and up(levels) for
// a folder name in the path at the top.
export function drawFolder(item, root, { open, play, up }) {
  here = item;
  const { playlists = [], folders = [], tracks } = item;

  const path = trail(item);
  $('#brand').hidden = true;
  $('#pick').hidden = $('#path').hidden = false;
  $('#path').replaceChildren(...path.flatMap(({ title }, i) => {
    const levels = path.length - 1 - i;
    return [i > 0 && el('span', { className: 'separator', textContent: ':' }),
      levels ? el('button', { textContent: title, onclick: () => up(levels) })
        : el('span', { className: 'current', textContent: title })];
  }).filter(Boolean));
  $('#count').textContent = !tracks.length ? '' : tracks.length === 1 ? '1 track' : `${tracks.length} tracks`;
  document.title = item === root ? 'Attacca' : `${item.title} - Attacca`;

  const group = (items, onTap) => items.length > 0 && el('div', { className: 'group' }, ...items.map((it, i) => {
    const row = el('button', { className: `row ${it.kind}`, onclick: () => onTap(it, i) });
    row.innerHTML = `<span class="icon">${ICONS[it.kind] ?? typeIcon(it.type)}</span><span class="name"></span>` +
      (it.kind === 'track' ? '' : `<span class="chevron">${ICONS.chevron}</span>`);
    return row;
  }));
  const groups = [group(playlists, open), group(folders, open), group(tracks, (_, i) => play(i))].filter(Boolean);
  const note = item.missing ? missingText(item, root)
    : groups.length ? '' : item.kind === 'playlist' ? 'This playlist is empty.' : 'No subfolders or audio files here.';
  $('#list').replaceChildren(...groups,
    ...(note ? [el('p', { className: groups.length ? 'note' : 'empty', textContent: note })] : []));

  document.querySelectorAll('.row').forEach((row, i) => {
    row.item = [...playlists, ...folders, ...tracks][i];
  });
  scrollTo(0, 0);
  fitNames();
  drawPlayer();
}

// Shortens long names in the middle, like the Files app, so both ends can be read. All rows are
// measured before any is changed, because measuring after a change makes Safari lay out the page
// again, once per row.
const pen = document.createElement('canvas').getContext('2d');
export function fitNames(rows = [...document.querySelectorAll('.row')]) {
  const names = rows.map(row => row.querySelector('.name'));
  const sizes = names.map(name => [name.clientWidth, getComputedStyle(name).font]);
  names.forEach((name, i) => { name.textContent = shorten(rows[i].item.title, ...sizes[i]); });
}
function shorten(text, width, font) {
  if (pen.font !== font) pen.font = font;
  const fits = s => pen.measureText(s).width <= width;
  if (!width || fits(text)) return text;
  const keep = n => `${text.slice(0, Math.ceil(n / 2)).trimEnd()}…${text.slice(text.length - Math.floor(n / 2)).trimStart()}`;
  let low = 1, high = text.length - 1;                     // the most characters that still fit
  while (low < high) {
    const middle = (low + high + 1) >> 1;
    if (fits(keep(middle))) low = middle; else high = middle - 1;
  }
  return keep(low);
}

// ---- the player bar, shown once a folder is open

export function drawPlayer() {
  if (!here) return;
  const { track } = player;
  $('#player').hidden = false;
  document.body.classList.add('with-player');
  $('#player').classList.toggle('idle', !track);
  $('#playing').textContent = track ? track.name
    : here.tracks.length ? 'Tap a track in the list above to start playing the music.'
    : here.folders?.length || here.playlists?.length ? 'Open a folder or playlist above to see its tracks.' : '';
  $('#index').textContent = track ? `${player.index + 1} of ${player.source.tracks.length}` : '';
  $('#starting').hidden = !player.check;
  for (const button of ['#previous', '#play', '#next']) $(button).disabled = !track;
  $('#play').classList.toggle('on', player.playing);
  $('#play').ariaLabel = player.playing ? 'Pause' : 'Play';
  markPlaying();
  drawTime();
}

// The playing track has a speaker for an icon, and its name in bold, which has to be fitted again.
function markPlaying() {
  const tracks = [...document.querySelectorAll('.row.track')];
  const changed = tracks.filter((row, i) => {
    // By position in the list being played, as a playlist can hold a track twice. Otherwise by key.
    const on = !!player.url && (here === player.source ? i === player.index : row.item.key === player.track.key);
    if (row.classList.contains('playing') === on) return false;
    row.classList.toggle('playing', on);
    row.querySelector('.icon').innerHTML = on ? ICONS.playing : typeIcon(row.item.type);
    return true;
  });
  fitNames(changed);
}

let drawnSecond = -1, dragging = false;

export function drawTime() {
  if (dragging) return;
  const { duration, position } = player, bar = $('#seek');
  drawnSecond = Math.floor(position);
  bar.disabled = !duration;
  bar.max = duration || 1;
  bar.value = duration ? position : 0;
  bar.style.setProperty('--fill', `${duration ? position / duration * 100 : 0}%`);
  $('#elapsed').textContent = clock(duration ? position : 0);
  $('#total').textContent = duration ? clock(duration) : '-:--';
}

// As the time moves: once a second, and not at all while the screen is off.
export function tick() {
  if (!document.hidden && Math.floor(player.position) !== drawnSecond) drawTime();
}

// While the bar is dragged, only the bar and the elapsed time follow the finger.
$('#seek').oninput = ({ target }) => {
  dragging = true;
  target.style.setProperty('--fill', `${target.value / target.max * 100}%`);
  $('#elapsed').textContent = clock(target.value);
};
$('#seek').onchange = ({ target }) => {
  dragging = false;
  player.seek(+target.value);
};

// ---- messages

export function showReading(on) {
  $('#reading').hidden = !on;
  $('#count').hidden = on;
}

let messageTimer = 0;
export function showMessage(text) {
  const box = $('#message');
  box.textContent = text;
  box.hidden = false;
  clearTimeout(messageTimer);
  messageTimer = setTimeout(() => { box.hidden = true; }, 6000);
}
$('#message').onclick = () => { $('#message').hidden = true; };
