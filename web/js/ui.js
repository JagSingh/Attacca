// Drawing: the header, the start screen, the folder list and the player bar. Reads state from
// view and player; changes nothing but the page.
import { VERSION } from './version.js';
import { store } from './store.js';
import { view } from './view.js';
import { player } from './player.js';
import { extension, folderName, missingText } from './library.js';

const $ = sel => document.querySelector(sel);
const el = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children.filter(c => c != null));
  return node;
};
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const clock = s => {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
};

const ICONS = {
  folder: '<svg viewBox="0 0 24 24"><path d="M3 6.5A1.5 1.5 0 0 1 4.5 5h4.6l2 2h8.4A1.5 1.5 0 0 1 21 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 17.5z"/></svg>',
  playlist: '<svg viewBox="0 0 24 24"><path class="stroke" d="M4 6h11M4 11h11M4 16h6"/><path d="M15 14.5v5.2a2.3 2.3 0 1 1-1.5-2.15V12.5l5.5-1.5v2.2z"/></svg>',
  playing: '<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z"/><path class="stroke" d="M16 8.5a5 5 0 0 1 0 7M18.5 6a8.5 8.5 0 0 1 0 12"/></svg>',
  chevron: '<svg viewBox="0 0 24 24"><path class="stroke" d="M9 5l7 7-7 7"/></svg>',
};

// A track's icon: its file type, set diagonally to use the whole square.
const fileIcon = ext => {
  const label = ext.toUpperCase().slice(0, 4);
  const fit = label.length > 3 ? ' textLength="30" lengthAdjust="spacingAndGlyphs"' : '';
  return `<svg class="ext" viewBox="0 0 24 24"><text x="12" y="15.2" transform="rotate(-45 12 12)"${fit}>${label}</text></svg>`;
};

// Middle truncation, like the Files app: the start and end of a name, "…" between.
const measurer = document.createElement('canvas').getContext('2d');
function fitName(node) {
  const text = node.dataset.full, width = node.clientWidth;
  measurer.font = getComputedStyle(node).font;
  const fits = s => measurer.measureText(s).width <= width;
  if (!width || fits(text)) { node.textContent = text; return; }
  const cut = n => `${text.slice(0, Math.ceil(n / 2)).trimEnd()}…${text.slice(text.length - Math.floor(n / 2)).trimStart()}`;
  let lo = 1, hi = text.length - 1;                        // the most characters that still fit
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (fits(cut(mid))) lo = mid; else hi = mid - 1;
  }
  node.textContent = cut(lo);
}

// In Safari the page opens in a new tab, so the player tab stays. The Home Screen app would open
// it in its own window, replacing the player with no way back; x-safari-https: hands it to Safari
// instead (an undocumented scheme Safari has accepted on iOS since 17).
const ABOUT = 'https://jagmsingh.com/Attacca/Attacca.html';
const aboutLink = () => el('a', {
  className: 'about', href: navigator.standalone ? ABOUT.replace(/^https:/, 'x-safari-https:') : ABOUT,
  target: '_blank', rel: 'noopener', textContent: 'What is Attacca?',
});
const versionLine = () => el('div', { className: 'version', textContent: `Attacca ${VERSION}` });

export const ui = {
  reading: false,        // the folder picker is busy (set by main.js)
  seeking: false,        // the progress bar is being dragged
  shownSecond: -1,
  toastTimer: 0,

  // Before a folder is picked: the app name. After: the folder button, breadcrumb and track
  // count, or "Reading folder" while the picker is busy.
  renderHeader() {
    const inFolder = !!view.root;
    $('#brand').hidden = inFolder;
    $('#pick').hidden = $('#crumbs').hidden = !inFolder;
    $('#count').hidden = !inFolder || this.reading;
    $('#reading').hidden = !this.reading;
  },

  renderUnsupported(minIos) {
    this.renderHeader();
    $('#list').replaceChildren(
      el('div', { className: 'start unsupported' },
        el('p', { textContent: `Attacca has been tested only to work on iPhone with iOS ${minIos} or higher.` }),
        aboutLink()),
      versionLine());
  },

  renderStart(onOpen) {
    const saved = store.get();
    const last = saved.root && [saved.root, ...(saved.path ?? [])].map(folderName).join(' : ');
    const tips = [
      navigator.standalone ? null : ['Share → Add to Home Screen', 'to make the app available offline.'],
      ['In the Files app, long-press the music folder → Keep Downloaded', 'to keep the music available offline.'],
    ].filter(Boolean);
    this.renderHeader();
    $('#list').replaceChildren(
      el('div', { className: 'start' },
        el('button', { className: 'open', onclick: onOpen },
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

  // A folder: its playlists, subfolders, then tracks. A playlist: its tracks in its order, and a
  // note if some of its lines matched no track.
  renderFolder() {
    const folder = view.folder, { playlists, folders, tracks } = folder;
    const list = folder.kind === 'playlist' ? folder : null;
    this.renderHeader();
    this.renderCrumbs();
    $('#count').textContent = tracks.length ? plural(tracks.length, 'track') : '';

    const row = (kind, name, icon, onclick) => {
      const node = el('button', { className: `row ${kind}`, onclick });
      node.innerHTML = `<span class="icon">${icon}</span><span class="name"></span>` +
        (kind === 'track' ? '' : `<span class="chevron">${ICONS.chevron}</span>`);
      node.querySelector('.name').dataset.full = name;
      return node;
    };
    const group = rows => rows.length ? el('div', { className: 'group' }, ...rows) : null;
    const nodes = [
      group(playlists.map(p => row('playlist', p.title, ICONS.playlist, () => view.openPlaylist(p)))),
      group(folders.map(f => row('folder', f.name, ICONS.folder, () => view.enter(f)))),
      group(tracks.map((t, i) => {
        const node = row('track', t.title, '', () => player.play(tracks, i, 0, list));
        node.dataset.key = t.key;
        node.dataset.ext = extension(t.name);
        return node;
      })),
    ].filter(Boolean);
    if (list?.missing) {
      const text = missingText(list, view.root.name);
      nodes.push(el('p', { className: tracks.length ? 'note' : 'empty', textContent: text }));
    } else if (!nodes.length) {
      nodes.push(el('p', { className: 'empty', textContent: list ? 'This playlist is empty.' : 'No subfolders or audio files here.' }));
    }
    $('#list').replaceChildren(...nodes);
    scrollTo(0, 0);
    this.markPlaying(true);
    this.fitNames();
    this.renderPlayer();
  },

  renderCrumbs() {
    const names = [view.root, ...view.path].map(f => f.kind === 'playlist' ? f.title : folderName(f.name));
    $('#crumbs').replaceChildren(...names.flatMap((name, depth) => {
      const crumb = depth === names.length - 1
        ? el('span', { className: 'crumb current', textContent: name })
        : el('button', { className: 'crumb', textContent: name, onclick: () => view.goTo(depth) });
      return depth ? [el('span', { className: 'separator', textContent: ':' }), crumb] : [crumb];
    }));
    document.title = names.length > 1 ? `${names.at(-1)} - Attacca` : 'Attacca';
  },

  fitNames(rows = document.querySelectorAll('.row')) {
    for (const row of rows) fitName(row.querySelector('.name'));
  },

  // The playing track shows a speaker and a bold name (refitted, since bold is wider).
  markPlaying(all = false) {
    const key = player.active ? player.track?.key : null;
    for (const row of document.querySelectorAll('.row.track')) {
      const on = row.dataset.key === key;
      if (!all && row.classList.contains('playing') === on) continue;
      row.classList.toggle('playing', on);
      row.querySelector('.icon').innerHTML = on ? ICONS.playing : fileIcon(row.dataset.ext);
      if (!all) this.fitNames([row]);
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
      : '';                                                // the list itself says why it is empty
    $('#now-name').textContent = t ? t.name : hint;
    $('#now-index').textContent = t ? `${player.index + 1} of ${player.queue.length}` : '';
    $('#starting').hidden = !player.check;
    $('#play').classList.toggle('playing', player.playing);
    $('#play').setAttribute('aria-label', player.playing ? 'Pause' : 'Play');
    this.markPlaying();
    this.renderProgress();
  },

  // Drawn once per second while playing, and not at all while the screen is off.
  tick() {
    const second = Math.floor(player.position);
    if (second === this.shownSecond || document.hidden) return;
    this.shownSecond = second;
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

  // While the bar is dragged, only the bar and the elapsed time follow the finger.
  drag(value, max) {
    this.seeking = true;
    $('#elapsed').textContent = clock(value);
    $('#seek').style.setProperty('--fill', `${(value / max) * 100}%`);
  },

  toast(message) {
    const box = $('#toast');
    box.textContent = message;
    box.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = setTimeout(() => { box.hidden = true; }, 6000);
  },
};
