# Attacca

**[What is Attacca?](https://jagmsingh.com/Attacca-Doc/Attacca.html)** - overview, screenshot and install steps.

*attacca* (It.): go straight into the next movement without a pause.

An iPhone web app that plays every audio file in a folder, in file-name order. Opus tracks
play with no gap between them. Files stay on the phone; nothing is uploaded.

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

**Gapless Opus.** A run of consecutive Opus tracks plays as one `ManagedMediaSource` stream.
Safari's stream accepts Opus only in WebM, so `opusToWebm()` (`opus.js`) rewraps each Ogg
file as WebM: the Opus packets are copied unchanged, and the encoder's start delay and end
padding are recorded (`CodecDelay`, `DiscardPadding`) so the player can trim them. The
tracks go into one `SourceBuffer` in `sequence` mode, which lays them end to end.

Safari accepts a stream only in small amounts (one 6 MB append failed, and 8 MB brought the
page down), so each track goes in 512 KB chunks (about 25 s of audio). When less than 50 s
is buffered ahead, played audio older than 10 s is removed and chunks are appended until
100 s is ahead: one short burst about every 75 s, with the page and Safari's audio process
idle in between. At most about 3 MB is buffered, whatever the track length.

Measured with PowerLog over an hour of locked playback, the audio codec used about 79 mWh
with the stream, against 191 mWh with Web Audio.

**Other formats.** MP3, AAC, FLAC, WAV and the rest play one file at a time through the same
element, with a short gap between tracks. A stream ends at the first track that is not Opus
(or cannot be read), which then plays as a file; the next Opus track starts a new stream.

**Lock screen.** The `<audio>` element gives the lock screen its controls. In a stream the
element's clock runs across all tracks, so Attacca sets the lock-screen position per track
(`mediaSession.setPositionState`) and routes scrub, previous and next to its own player. For
a stream iOS shows its own 10 s skip back/forward buttons instead of previous/next. Played
audio is kept for at least 10 s, so skipping back always works. The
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
| `opus.js` | Rewraps Ogg Opus as WebM for gapless streaming |
| `sw.js` | Caches the app's files for offline launch (HTTPS only) |
| `manifest.webmanifest`, `icons/` | Home Screen app name and icons |
| `serve.py` | Local test server with caching off |


## Formats
| Format | Playback |
|---|---|
| Opus (`.opus`, or `.ogg` / `.oga` holding Opus) | Gapless, streamed |
| MP3, AAC/M4A, ALAC, FLAC, Ogg Vorbis, WAV, AIFF, CAF, WebM | One file at a time, short gap between tracks |

Files Safari cannot play are skipped with a message.

## Limits
- Gapless only between Opus tracks. A folder that mixes formats has a short gap wherever a
  non-Opus track starts or ends.
- Played audio is removed from the stream. Going back more than about 10 s reloads the track
  from that point, with a brief pause.
- Each Opus file is read and rewrapped whole (compressed size, about 1.2 MB per minute at
  160 kbps) before it is fed to the stream in chunks.
