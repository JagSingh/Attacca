// Navigation: the picked folder (root) and the path of folders below it, maybe ending in a
// playlist, which is viewed like a folder. Each step down pushes a history entry, so the
// breadcrumb and the back gesture share one stack.
import { store } from './store.js';
import { player } from './player.js';
import { readPlaylist, followPath, findSaved, missingText } from './library.js';

// Set by main.js: navigated() after the viewed folder changes, toast(message).
const hooks = { navigated() {}, toast() {} };
export const onView = h => Object.assign(hooks, h);

export const view = {
  root: null,
  path: [],

  get folder() { return this.path.at(-1) ?? this.root; },

  // A newly picked folder. The same folder as last time returns to the subfolder or playlist
  // that was being viewed, and resumes the saved track if nothing is playing. A different folder
  // starts clean.
  open(root) {
    const saved = store.get();
    const same = saved.root === root.name;
    if (!same) player.reset();
    this.root = root;
    this.path = same ? followPath(root, saved.path) : [];
    history.replaceState({ depth: 0 }, '');
    this.path.forEach((_, i) => history.pushState({ depth: i + 1 }, ''));
    store.set({ root: root.name, playing: same ? saved.playing : null });
    this.save();
    hooks.navigated();

    const list = same && saved.list && root.lists.get(saved.list);
    if (list) this.openPlaylist(list, { quiet: true });
    if (same && saved.playing && !player.track) this.resume(saved.playing);
  },

  async resume(playing) {
    const root = this.root;
    const found = await findSaved(root, playing);
    if (found && this.root === root && !player.track) player.play(found.tracks, found.index, playing.pos, found.list);
  },

  enter(folder) {
    this.path.push(folder);
    history.pushState({ depth: this.path.length }, '');
    this.save();
    hooks.navigated();
  },

  // Reads the playlist if needed, then shows it. Quiet: on return to it, without the toast.
  async openPlaylist(list, { quiet = false } = {}) {
    const root = this.root;
    try {
      await readPlaylist(list, root);
    } catch {
      hooks.toast(`Could not read the playlist "${list.title}". If it is in iCloud Drive, try again in a moment.`);
      return;
    }
    if (this.root !== root || this.folder.kind === 'playlist') return;   // picked again meanwhile
    this.enter(list);
    if (list.missing && list.tracks.length && !quiet) hooks.toast(missingText(list, root.name));
  },

  // A tap on a breadcrumb: back through history, so the back gesture stays in step.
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
    hooks.navigated();
  },

  save() {
    const list = this.folder.kind === 'playlist' ? this.folder : null;
    store.set({ path: this.path.filter(f => f.kind === 'folder').map(f => f.name), list: list?.key ?? null });
  },
};
