// Saved state, in localStorage 'attacca':
//   { root: picked folder's name, path: [subfolder names], list: viewed playlist's key or null,
//     playing: { key, pos, list: playlist key or null } or null }
// Storage can be unavailable or full; then nothing is remembered, and nothing breaks.
const KEY = 'attacca';

export const store = {
  get() {
    try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; }
  },
  set(patch) {
    try { localStorage.setItem(KEY, JSON.stringify({ ...this.get(), ...patch })); } catch {}
  },
};
