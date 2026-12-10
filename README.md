# Attacca

**[What is Attacca?](https://jagmsingh.com/Attacca/Attacca.html)** - overview, screenshot and install steps.

*attacca* (It.): go straight into the next movement without a pause.

An iPhone web app that plays every audio file in a folder, from iCloud Drive or the phone,
start to finish in file-name order. Files stay on the phone; nothing is uploaded.

Plain HTML, CSS and JavaScript. No build step, no dependencies.

## Requirements
- iPhone with iOS 18.4 or later, in Safari. On anything else Attacca shows a message instead of
  the app (checked from the browser's user agent).
- Music in a folder in **iCloud Drive** or **On My iPhone**. iOS does not allow picking whole
  folders from Google Drive, Dropbox or OneDrive.

## Use
1. Tap **Open Folder in the Files App to Play**, pick a folder, tap **Open**.
2. Browse subfolders; tap a track to play from there to the end of the folder.
3. Tap the folder name at the top to pick a folder again. Tap a parent in the breadcrumb
   (`Music : Bach`) to go up.

Safari cannot keep access to a folder between visits, so each visit starts with one tap on
that button. The picker opens in the last folder used. Attacca then returns to the
subfolder you were viewing and resumes the last track where you left it.

Pick an album or a modest collection rather than all of iCloud Drive: Safari hands over every
file in the folder at once, so a very large folder is slow to open.

## Install on the iPhone
1. In Safari, open the app at https://jagmsingh.com/Attacca/.
2. Share -> **Add to Home Screen**. Because the site is HTTPS, the app also opens offline.
3. In the Files app, long-press the music folder -> **Keep Downloaded**, so every track stays
   on the phone.

With both, Attacca works fully offline: open it from the Home Screen, pick the folder, play.

## Run elsewhere
Any static HTTPS host works (GitHub Pages, Netlify, a path on your own site).

For testing on your Wi-Fi:

```bash
python3 serve.py 8000      # then open http://<computer-ip>:8000 on the iPhone
```

`serve.py` turns caching off so every reload picks up changes. Offline launch needs HTTPS, so
it does not work from a plain `http://` address.

## Design

**Library.** Safari's folder picker returns every file in the folder as a flat list with
relative paths. `buildLibrary()` turns it into a tree of folders and tracks once, keeping only
files Safari can decode and skipping hidden files. Folders and tracks are sorted in natural
order ("Track 2" before "Track 10").

**File list.** Like the Files app: names without extensions, and long names shortened in the
middle so the start and end stay visible. Each file's type shows as its extension, set
diagonally in the icon. The player bar shows the full file name.

**Navigation.** One screen. Entering a folder pushes a browser history entry, so the
breadcrumb and the back gesture share one stack.

**One audio element.** All sound plays through a single `<audio>` element, so iOS uses its
native media pipeline: large output buffers, lock-screen controls and Now Playing. Versions
before 3.0 used Web Audio, which keeps the audio hardware in a low-latency mode (about 18 ms
of output buffer). Measured with iOS PowerLog over an hour of locked playback through the
speaker, the audio codec used about 190 mWh with Web Audio and about 75 mWh with `<audio>`,
for the same Opus files.

**File by file.** Each track plays from its own file. When it ends, the next one is loaded,
so there is a short gap between tracks. Version 3.0 also streamed Opus tracks gaplessly
through `ManagedMediaSource`, rewrapping each Ogg file as WebM. That depended on
undocumented Safari limits (a single 6 MB append failed, and 8 MB took the page down), so
3.1 dropped it in favour of the simplest path Safari has.

**Lock screen.** The `<audio>` element gives the lock screen its controls and position.
Previous, next and scrub are routed to Attacca's player, which moves through the folder. The
audio session is set to `playback`, so music keeps going when the phone is locked and ignores
the silent switch.

**Starting audio.** Safari lets a page start audio only from a tap. The tap that opens the
folder picker plays a moment of silence on the element, so the resumed track and every later
one can start without another tap.

**Saved state.** In `localStorage`: the picked folder's name, the subfolder being viewed, and
the playing track and position (saved every 15 s, on track change, on pause and when the
screen turns off). Picking the same folder again restores both; picking a different folder
clears them.

**Look.** Black, white and grey only. Dark by default, with a pure black background that lets
OLED pixels switch off; light when the iPhone is in Light Mode (including Automatic appearance
during the day).

## Files
| File | Role |
|---|---|
| `index.html` | Markup and styles |
| `app.js` | Library, navigation, player, lock screen, UI |
| `sw.js` | Caches the app's files for offline launch (HTTPS only) |
| `manifest.webmanifest`, `icons/` | Home Screen app name and icons |
| `serve.py` | Local test server with caching off |


## Formats
MP3, AAC/M4A, ALAC, FLAC, Opus, Ogg Vorbis, WAV, AIFF, CAF and WebM: whatever Safari can play.
Files it cannot play are skipped with a message.

## Limits
- A short gap between tracks, while the next file loads.
