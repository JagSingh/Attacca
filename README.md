# Attacca

**attacca** (It.): go straight into the next movement without a pause.

An iPhone web app that plays every audio file in a folder, from iCloud Drive or the phone, start to finish in file-name order, or the tracks of a playlist in its order. Files stay on the phone; nothing is uploaded. Plain HTML, CSS and JavaScript: no build step, no dependencies.

[Open Attacca](https://jagmsingh.com/Attacca/) or read [What is Attacca?](https://jagmsingh.com/Attacca/Attacca.html)

This repository also contains create-playlist, a terminal program for Linux that makes the
playlists. It has its own [README](create-playlist/README.md).

## What's in the repository

| Path | Contents |
|---|---|
| `web/` | The web app. Everything in this folder is published to https://jagmsingh.com/Attacca/ |
| `web/js/` | The app's code. `main.js` connects the other modules: `library.js` turns the picked files into folders, tracks and playlists, `store.js` saves where you left off, `player.js` plays the audio and handles the lock screen, `view.js` handles moving between folders, `ui.js` draws the screen, and `version.js` holds the version number |
| `web/index.html`, `web/style.css` | The app's page and its styles |
| `web/sw.js` | The service worker that lets the app open offline |
| `web/manifest.webmanifest`, `web/icons/` | The app's name and icons for the Home Screen |
| `web/Attacca.html`, `web/screenshot.webp` | The "What is Attacca?" page |
| `tests/` | Unit tests for `web/js/library.js`, and checks on `web/sw.js`, run with Node |
| `serve.py` | A small web server for trying the app on your iPhone over Wi-Fi |
| `create-playlist/` | The playlist tool, with its own README and tests |
| `.github/workflows/` | `web.yml` tests and publishes the web app, and `create-playlist.yml` tests and releases the playlist tool |

## Using Attacca

You need an iPhone with iOS 18.4 or later, and Safari. On any other device the app shows a short
message instead.

1. Tap **Open Folder in the Files App to Play**. Choose a folder in **iCloud Drive** or **On My
   iPhone**, and tap **Open**. iOS doesn't let web pages open whole folders from Google Drive,
   Dropbox or OneDrive.
2. Open subfolders by tapping them. Tap a track to play from there to the end of its folder.
3. Playlists (`.m3u8` and `.m3u` files) appear at the top of the folder they are in. Tap a
   playlist, then tap a track to play from there to the end of the playlist.
4. To go back up, tap a folder name in the path at the top (for example `Music : Bach`). To choose
   a different folder, tap the folder name at the top.

Safari can't keep access to a folder after you leave the page, so every visit starts with that
tap. The Files picker opens where you last were, and Attacca takes you back to the subfolder or
playlist you were in and carries on playing the track where you stopped.

Open an album or a modest collection rather than the whole of iCloud Drive. Safari reads the name
of every file in a folder before it hands any of them over, so a very large folder takes a long
time to open.

To install it, open https://jagmsingh.com/Attacca/ in Safari, tap Share, then **Add to Home
Screen**. In the Files app, long-press your music folder and choose **Keep Downloaded**. With both
done, Attacca works without a network connection.

Attacca plays any format Safari can play: MP3, AAC and M4A, ALAC, FLAC, Opus, Ogg Vorbis, WAV,
AIFF, CAF and WebM. If a file can't be played, Attacca skips it and tells you.

There are two limitations. There's a short gap between tracks while the next file loads, and you
have to tap once on each visit to choose the folder.

## How it works

### Reading the folder

When you pick a folder, Safari gives the app a flat list of every file in it, with each file's
path. `library.js` turns that list into a tree of folders once. It keeps only the files Safari can
play, leaves out hidden files, and sorts names the way the Files app does, so "Track 2" comes
before "Track 10". Each folder, track and playlist is identified by its path inside the picked
folder, which is how the app finds it again on your next visit.

### Playlists

A playlist file is read the first time you open it. Each line in it is the path of a track,
relative to the playlist file (for example `Classical/Bach/01.flac`). Attacca matches each line to
a track it already knows about, so nothing extra has to be read from iCloud. Names are compared
in a standard Unicode form, because iCloud sometimes stores accented letters such as é as two
characters. If some lines don't match any track, Attacca tells you how many. If those tracks are
outside the folder you opened, it tells you to open a folder higher up. Once it's read, a playlist
looks and plays like a folder whose tracks are in the playlist's order.

### The screen

The screen is a single list, like the Files app. Names are shown without their extensions, long
names are shortened in the middle, and each track's icon shows its file type. Every folder or
playlist you open adds an entry to the browser history, so swiping back and tapping the path at
the top do the same thing.

### Playing audio

All sound goes through a single `<audio>` element, which means iOS uses its own media system for
it. That gives larger audio buffers, lock-screen controls and Now Playing. Each track plays from
its own file, and when it finishes the next one loads.

Every track except the last has the audio element's `loop` setting on, although no track repeats.
When a track ends, Safari closes the app's audio session. The next track then has to open it again,
and iOS refuses if another app is on screen, so the next track would load and stay paused. With
`loop` on, a finished track jumps back to 0:00 instead of ending, which keeps the session open.
Attacca treats that jump as the end of the track and loads the next one. The last track ends
normally, which releases the audio.

For Opus files, Attacca reads the track's length from the end of the file. Safari only estimates it
from the bitrate of the first few seconds, and a track that starts with silence can show 14 minutes
instead of 3. Most of the progress bar would then lie past the end of the music. The lock screen
still shows Safari's estimate.

Earlier versions worked differently. Before version 3.0, Attacca used Web Audio, which used about
two and a half times as much energy for audio: 190 mWh an hour against 75 mWh, measured with iOS
PowerLog while locked, playing the same Opus files. Version 3.0 played Opus without gaps through
`ManagedMediaSource`, but that depended on undocumented limits in Safari and could crash the
page, so version 3.1 removed it.

Safari only lets a page start audio in response to a tap. The tap that opens the Files picker
also plays a moment of silence, and after that Attacca can resume your track and start the
following ones without another tap.

### Checking that playback really started

Sometimes Safari accepts a request to play but nothing happens: the time doesn't move and there's
no sound, even though Safari reports that it is playing. So Attacca checks every start, however
it was triggered. That includes the app's own buttons, tapping a track, the lock screen,
Bluetooth or car controls, and the end of a phone call, because all of them trigger the audio
element's `play` event. Playback counts as started once the time moves forward, and a spinner
shows until then. If it hasn't started after 4 seconds, Attacca pauses and plays once more. If it
still hasn't started 4 seconds later, or Safari refuses to play, Attacca stops and asks you to tap
Play. If you pause, or iOS gives the audio to a phone call or another app, the check stops. That
way Attacca never takes the audio back from something else.

### The lock screen

Play, pause and the position on the lock screen come straight from the audio element. Previous,
next and scrubbing are handled by Attacca's player. The album line shows the playlist's name when
a playlist is playing, and otherwise the track's folder. The audio session is set to `playback`,
so music keeps playing when the phone is locked and isn't muted by the silent switch.

### Remembering where you were

`store.js` keeps a few things in the browser's local storage: the name of the folder you picked,
the subfolder or playlist you were viewing, and the track, its playlist and the position in it.
The position is saved every 15 seconds, when the track changes, when you pause, and when the
screen turns off. If you pick the same folder next time, Attacca restores all of this. If you
pick a different folder, it starts fresh.

### Working offline

The service worker (`sw.js`) saves all of the app's own files the first time you open the app
online. It serves the app from that copy straight away, so the app opens without waiting for the
network. Music never passes through the service worker.

Each version is saved as one complete set. When a new version has been published, the service worker
downloads all of its files in the background while the current version keeps running. If any
download fails, it drops the new set and tries again at a later launch, so files from two versions
never mix. Once the new set is complete, the app reloads itself to show it, a few seconds after you
open or refresh it. If you have already tapped the button to open a folder by then, the app leaves
you alone, and the new version appears the next time you open or refresh it. Your saved place is
kept, and there's no need to delete the app to update it.

### Appearance

The app uses only black, white and grey. It's dark by default, using pure black so that OLED
screens switch those pixels off, and light when the iPhone is set to Light Mode.

## Development

To try the app on your iPhone, run `python3 serve.py 8000` on your computer and open
`http://<your-computer's-ip>:8000` in Safari on the phone. The offline mode needs HTTPS, so it
won't work this way. Each time a track starts, you should see the spinner briefly and then the
time start to move. These are the cases worth checking:

1. Opening a folder resumes the saved track.
2. Tapping a track plays it, and when it ends the next one starts: with Attacca on screen, with the
   phone locked, and with another app (such as Safari) on screen. The last track stops at its end.
3. Next, Previous, dragging the position to the start and to the end, and skipping a file that
   can't be played.
4. Playing after a pause from the app, the lock screen, Control Center, Bluetooth and the car.
5. Playback resumes after a phone call or Siri.
6. In a playlist, a track is followed by the next track in the playlist, not in its folder. After
   closing and reopening the folder, the playlist and track come back.

To run the unit tests, use `node --test tests/*.test.mjs`. They need Node 22.

To publish, push to `main`. The `web.yml` workflow runs the tests and then publishes `web/` to
GitHub Pages. For this to work, the repository's Pages source must be set to **GitHub Actions**
(under Settings, then Pages).

The version number is `VERSION` in `web/js/version.js`, and again in `web/sw.js`. Every change to
the app needs a new number in both, because phones only fetch the new files when `sw.js` changes. A
new file in `web/` also has to be added to `FILES` in `sw.js`. The tests check both, and nothing is
published if they fail. The number is shown at the bottom of the start screen. The list of changes
is the commit history.
