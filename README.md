# Attacca

*attacca* (It.): go straight into the next movement without a pause.

An iPhone web app that plays every audio file in a folder, in file-name order, without gaps
between tracks. Files stay on the phone; nothing is uploaded.

Plain HTML, CSS and JavaScript. No build step, no dependencies.

## Requirements
- iPhone with iOS 18.4 or later, in Safari. On anything else Attacca shows a message instead of
  the app (checked from the browser's user agent).
- Music in a folder in **iCloud Drive** or **On My iPhone**. iOS does not allow picking whole
  folders from Google Drive, Dropbox or OneDrive; copy the music into iCloud Drive in the Files app.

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
1. In Safari, open the app at **https://jagsingh.github.io/Attacca/**. This is the GitHub Pages
   site for this repository (https://github.com/JagSingh/Attacca), built from its `main`
   branch; the repository URL itself shows the source, not the app.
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

**Gapless playback.** Web Audio. Each track is decoded to an `AudioBuffer`, and the next track
is scheduled to start on the exact sample the current one ends. Only the current and next
buffers are kept in memory. The audio session is set to `playback`, so music keeps going when
the phone is locked and ignores the silent switch.

**No stutter when switching.** Decoding on the iPhone is heavy enough to make a starting track
stutter. So the next track is decoded a few seconds into the current one, a new track waits
for any decode still running, and the old track fades out over 40 ms instead of being cut.

**Lock screen.** iOS only sends previous/next/scrub to a page with a playing `<audio>`
element, and shows that element's time. So a silent clip as long as the current track plays
alongside the music, kept at the same position and play state.

**Saved state.** In `localStorage`: the picked folder's name, the subfolder being viewed, and
the playing track and position (saved every 2 s and on pause). Picking the same folder again
restores both; picking a different folder clears them.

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
MP3, AAC/M4A, ALAC, FLAC, Opus, Ogg Vorbis, WAV, AIFF, CAF. Files Safari cannot decode are
skipped with a message.

## Limits
- The playing track and the next one are fully decoded in memory, about 10 MB per minute of
  stereo. Fine for albums and movements; a single file hours long may fail.
- MP3 and AAC are gapless only when the encoder wrote padding information (LAME/Xing, iTunes).
  FLAC, WAV, ALAC and Opus are always exact.
