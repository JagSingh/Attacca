# Attacca

*attacca* (It.): go straight into the next movement without a pause.

An iPhone web app that plays every audio file in a folder, from iCloud Drive or the phone, start
to finish in file-name order, or the tracks of a playlist in its order. Files stay on the phone;
nothing is uploaded. Plain HTML, CSS and JavaScript: no build step, no dependencies.

**[Open Attacca](https://jagmsingh.com/Attacca/)** · **[What is Attacca?](https://jagmsingh.com/Attacca/Attacca.html)**

This repo also holds **create-playlist**, a Linux terminal tool that makes the playlists:
see [create-playlist/README.md](create-playlist/README.md).

## Layout
| Path | What |
|---|---|
| `web/` | The web app, published as is to https://jagmsingh.com/Attacca/ |
| `web/js/` | `main.js` wires the modules: `library` (files to folders, tracks, playlists), `store` (saved state), `player` (audio, start check, lock screen), `view` (navigation), `ui` (drawing), `version` |
| `web/index.html`, `style.css` | Markup and styles |
| `web/sw.js` | Offline cache |
| `web/manifest.webmanifest`, `icons/` | Home Screen name and icons |
| `web/Attacca.html`, `screenshot.webp` | The "What is Attacca?" page |
| `tests/` | Unit tests for `web/js/library.js` (Node) |
| `serve.py` | Serves `web/` on your Wi-Fi for testing, caching off |
| `create-playlist/` | The playlist tool, with its own README and tests |
| `.github/workflows/` | `web.yml` tests and publishes `web/`; `create-playlist.yml` tests and releases the tool |

## Use
Needs an iPhone with iOS 18.4 or later, in Safari; anything else gets a message instead of the app.
1. Tap **Open Folder in the Files App to Play**, pick a folder in **iCloud Drive** or **On My
   iPhone**, tap **Open**. (iOS does not let a web page pick whole folders from Google Drive,
   Dropbox or OneDrive.)
2. Browse subfolders; tap a track to play from there to the end of its folder.
3. Playlists (`.m3u8`, `.m3u`) show at the top of the folder that holds them: tap one, then a
   track, to play from there to the end of the playlist.
4. Tap the folder name at the top to pick again; tap a parent in the breadcrumb
   (`Music : Bach`) to go up.

Safari cannot keep access to a folder between visits, so each visit starts with that one tap. The
picker opens in the last folder used, and Attacca returns to the subfolder or playlist you were
viewing and resumes the last track where you left it.

Pick an album or a modest collection rather than all of iCloud Drive: Safari lists every file in
the folder before handing anything over, so a very large folder is slow to open.

**Install:** in Safari, open https://jagmsingh.com/Attacca/, then Share -> **Add to Home Screen**.
In the Files app, long-press the music folder -> **Keep Downloaded**. With both, Attacca works
fully offline.

**Formats:** whatever Safari can play: MP3, AAC/M4A, ALAC, FLAC, Opus, Ogg Vorbis, WAV, AIFF, CAF,
WebM. A file it cannot play is skipped with a message.

**Limits:** a short gap between tracks while the next file loads; one tap per visit to pick the
folder.

## How it works
**Library** (`library.js`). The folder picker returns every file as a flat list with relative
paths, turned into a tree once: only files Safari can play, no hidden ones, natural order
("Track 2" before "Track 10"). Every folder, track and playlist has a key, its path below the
picked folder, which the saved state uses to find it again.

**Playlists.** A playlist is read when first opened. Each line is a path relative to the playlist
file (`Classical/Bach/01.flac`), matched to a track already in the library, so nothing more is
read from iCloud. Names are compared in Unicode NFC form, since iCloud can hand them over
decomposed. Lines that match no track are counted and reported; if they all climb above the
picked folder, the message says to open a folder higher up. A playlist then shows and plays like
a folder whose tracks are in its order.

**Screen** (`ui.js`, `view.js`). One list, like the Files app: names without extensions, long
names shortened in the middle, the file type set diagonally in the icon. Each step into a folder
or playlist pushes a history entry, so the breadcrumb and the back gesture share one stack.

**Player** (`player.js`). All sound goes through one `<audio>` element, so iOS uses its native
media pipeline: large output buffers, lock-screen controls, Now Playing. Each track plays from its
own file; when it ends, the next one loads. (Web Audio, before 3.0, cost about 2.5 times the audio
energy per hour: 190 mWh against 75 mWh in iOS PowerLog, locked, same Opus files. A gapless Opus
stream through `ManagedMediaSource` in 3.0 depended on undocumented Safari limits and could take
the page down, so 3.1 dropped it.)

**Starting audio.** Safari lets a page start audio only from a tap. The tap that opens the
picker plays a moment of silence, so a resumed track and every later one can start without
another tap.

**Start check.** Safari sometimes accepts a play and produces nothing: the time stays put, with
no sound, even after its own `playing` event. So every start is checked, however it came (the
app, a tap, the lock screen, Bluetooth or car controls, the end of a call): all fire the
element's `play` event. Started means the time has moved; a spinner shows until then. Not
started after 4 s: one pause and play. Still not started 4 s later, or refused by Safari:
stopped where it is, with a message asking for a tap. Any pause, yours or iOS handing the audio
to a call or another app, ends the check, so Attacca never takes the audio back.

**Lock screen.** Play, pause and the position come from the `<audio>` element; previous, next and
scrub go to the player. The album line shows the playlist's name, or the track's folder. The
audio session is `playback`, so music keeps going when locked and ignores the silent switch.

**Saved state** (`store.js`). In `localStorage`: the picked folder's name, the subfolder or
playlist being viewed, and the track, its playlist and the position (every 15 s, on track change,
on pause, and when the screen turns off). The same folder restores both; a different folder
clears them.

**Offline** (`sw.js`). Serves the app's files from its cache at once, so a launch never waits on
the network, and refreshes them in the background, so a new version shows on the second launch
after it is published. Music never passes through it.

**Look.** Black, white and grey only. Dark by default, in pure black so OLED pixels switch off;
light when the iPhone is in Light Mode.

## Develop
**Test on the iPhone:** `python3 serve.py 8000`, then open `http://<computer-ip>:8000` on the
iPhone. Offline launch needs HTTPS, so it does not work from there. Each way a track starts
should show the spinner briefly, then the time moving:
1. Opening a folder resumes the saved track
2. Tap a track; a track ends and the next one starts
3. Next, Previous, a skipped file
4. Play after a pause, in the app, from the lock screen, Control Center, Bluetooth or the car
5. Playback resumes after a phone call or Siri
6. A playlist: a track runs into the next one in the playlist, not its folder; close and reopen
   the folder and the playlist and track come back

**Unit tests:** `node --test tests/*.test.mjs` (Node 22).

**Publish:** push to `main`. `.github/workflows/web.yml` runs the tests, then publishes `web/` to
GitHub Pages (Settings > Pages > Source: **GitHub Actions**).

**Version:** `VERSION` in `web/js/version.js`, shown at the bottom of the start screen; changes
are in the commit history.
