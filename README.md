# Attacca

**attacca** (It.): go straight into the next movement without a pause.

An iPhone web app that plays a folder of music from start to finish, in file-name order, or a
playlist in its own order. The music comes from iCloud Drive or the phone, and nothing is uploaded.

[Open Attacca](https://jagmsingh.com/Attacca/) or read
[What is Attacca?](https://jagmsingh.com/Attacca/Attacca.html)

This repository also holds [create-playlist](create-playlist/README.md), a Linux terminal program
that makes the playlists.

## Using it

You need an iPhone with iOS 18.4 or later.

1. **Install it.** Open https://jagmsingh.com/Attacca/ in Safari, tap Share, then **Add to Home
   Screen**. In the Files app, long-press your music folder and choose **Keep Downloaded**. After
   that, everything works without a network.
2. **Open a folder.** Tap **Open Folder in the Files App to Play**, choose a folder in iCloud Drive or
   On My iPhone, and tap **Open**. Safari forgets the folder when you leave, so every visit starts
   with this tap. If it's the same folder as last time, Attacca returns to where you were and
   carries on playing.
3. **Play.** Tap a track to play from there to the end of its folder. Playlists (`.m3u8` and `.m3u`
   files) are listed at the top of the folder they are in, and work the same way.
4. **Go back up** by tapping a folder in the path at the top, or by swiping back. Tap the folder icon
   to open a different folder.

It plays what Safari can play: MP3, AAC, ALAC, FLAC, Opus, Ogg Vorbis, WAV, AIFF, CAF and WebM.

**To update,** just open the app while online. A new version downloads in the background, and the app
reloads itself to show it. If you have already tapped the button by then, the new version appears
the next time. You never need to delete the app.

### Limits

- There's a short gap between tracks while the next file loads.
- A very large folder, such as all of iCloud Drive, takes Safari a long time to read. Open an album or
  a modest collection.
- Safari can't open whole folders from Google Drive, Dropbox or OneDrive.
- A file that can't be played is skipped. After three in a row, Attacca stops and keeps your place.
- A track that takes more than 8 seconds to start, such as one still downloading, needs a tap on Play.
- The lock screen shows the wrong length for some Opus tracks, and has 10-second buttons instead of
  previous and next.

## The code

Plain HTML, CSS and JavaScript, with no build step and no dependencies. Everything in `web/` is
published as it is.

| File | What it does |
|---|---|
| `web/app.js` | Picks the folder, moves between folders, remembers your place, updates the app |
| `web/library.js` | Turns the picked files into folders, tracks and playlists |
| `web/player.js` | Plays the tracks and connects to the lock screen |
| `web/ui.js` | Draws the screen |
| `web/sw.js` | Saves the app on the phone so it opens offline |
| `web/index.html`, `style.css`, `manifest.webmanifest`, `icons/` | The page, its look, and its name and icon |
| `web/Attacca.html`, `screenshot.webp` | The "What is Attacca?" page |
| `tests/` | Tests for the library, the player and the offline copy |
| `serve.py` | Serves `web/` on your Wi-Fi, to try changes on the iPhone |

The comments in each file explain the details. These are the decisions behind them:

- **One `<audio>` element plays everything,** so iOS uses its own media system. Up to version 2,
  Attacca used Web Audio, which took two and a half times the energy for sound (190 mWh an hour
  against 75, measured with PowerLog on a locked phone). Version 3.0 joined Opus tracks without gaps
  through `ManagedMediaSource`, but that relied on undocumented limits and could crash the page.
- **Tracks have `loop` on, but never repeat.** When a track ends, Safari closes the audio session, and
  iOS won't reopen it while another app is on screen. With `loop` on, the track jumps back to its
  start instead of ending, and the player takes that jump as the cue for the next track.
- **Every start is checked,** because Safari sometimes accepts a play and stays silent.
- **Attacca never takes the audio back.** When iOS gives it to a call or another app, it stays paused.
- **Each version is saved as a complete set,** so an interrupted update can't mix old and new files.

## Making changes

1. Edit the files in `web/`. To try them, run `python3 serve.py` and open
   `http://<this-computer's-address>:8000` in Safari on the iPhone. Offline use needs HTTPS, so it
   only works on the published site.
2. Run the tests with `node --test tests/*.test.mjs` (Node 22).
3. Give `VERSION` a new number in both `web/app.js` and `web/sw.js`, or phones won't fetch the change.
   A new file in `web/` also goes in the `FILES` list in `web/sw.js`. The tests check both.
4. Push to `main`. GitHub runs the tests and, if they pass, publishes `web/`.

The tests can't show what iOS does with the audio, so check these on the iPhone:

- A track ends and the next one starts: with Attacca on screen, with the phone locked, and with
  another app on screen. The last track stops.
- On the lock screen, -10 in the first seconds of a track goes to its start.
- Pause and play work from the app, the lock screen, headphones and the car.
- Music comes back after a call, and stays paused when another app starts playing.
- With no network, the app opens and plays.
