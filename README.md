# Attacca

**[What is Attacca?](https://jagmsingh.com/Attacca/Attacca.html)** - overview, screenshot and install steps.

*attacca* (It.): go straight into the next movement without a pause.

An iPhone web app that plays every audio file in a folder, from iCloud Drive or the phone, start
to finish in file-name order, or the tracks of a playlist in the playlist's order. Files stay on the phone; nothing is uploaded. Plain HTML, CSS and
JavaScript: no build step, no dependencies.

## Requirements
- iPhone with iOS 18.4 or later, in Safari. Anything else gets a message instead of the app
  (checked from the user agent).
- Music in a folder in **iCloud Drive** or **On My iPhone**. iOS does not let a web page pick
  whole folders from Google Drive, Dropbox or OneDrive.

## Use
1. Tap **Open Folder in the Files App to Play**, pick a folder, tap **Open**.
2. Browse subfolders; tap a track to play from there to the end of its folder.
   Playlists show at the top of a folder: tap one to see its tracks, then tap a track to play
   from there to the end of the playlist.
3. Tap the folder name at the top to pick again; tap a parent in the breadcrumb
   (`Music : Bach`) to go up.

Safari cannot keep access to a folder between visits, so each visit starts with that one tap.
The picker opens in the last folder used; Attacca then returns to the subfolder or playlist you
were viewing and resumes the last track where you left it.

Pick an album or a modest collection rather than all of iCloud Drive: Safari lists every file in
the folder before handing anything over, so a very large folder is slow to open.

## Install
1. In Safari, open https://jagmsingh.com/Attacca/, then Share -> **Add to Home Screen**.
2. In the Files app, long-press the music folder -> **Keep Downloaded**.

With both, Attacca works fully offline.

## How it works

**Library.** The folder picker returns every file as a flat list with relative paths.
`buildLibrary()` turns it into a tree once, keeping only files Safari can play and skipping
hidden ones. Folders and tracks sort in natural order ("Track 2" before "Track 10").

**Screen.** One list, like the Files app: names without extensions, long names shortened in the
middle, the file type set diagonally in the icon. Entering a folder pushes a history entry, so
the breadcrumb and the back gesture share one stack.

**Player.** All sound goes through one `<audio>` element, so iOS uses its native media
pipeline: large output buffers, lock-screen controls and Now Playing. Each track plays from its
own file; when it ends, the next one loads, with a short gap. (Web Audio, used before 3.0, cost
about 2.5 times the audio energy per hour: 190 mWh against 75 mWh in iOS PowerLog, locked, same
Opus files. A gapless Opus stream through `ManagedMediaSource` in 3.0 depended on undocumented
Safari limits and could take the page down, so 3.1 dropped it.)

**Starting audio.** Safari lets a page start audio only from a tap. The tap that opens the
folder picker plays a moment of silence, so a resumed track and every later one can start
without another. A tapped track starts inside the tap itself.

**Start check.** Safari sometimes accepts a play and produces nothing: the time stays at 0:00,
with no sound, even after its own `playing` event. This shows up after the app has been closed
for a while, after a Bluetooth route change, and at a track change. So every start is checked,
however it was started (the app, a tap, the lock screen, Bluetooth or car controls, the end of a
call): all of them fire the element's `play` event, which arms the check. Started means the
time has moved forward; the spinner shows until then.
- Started: the spinner stops and the check is done.
- Not started after 4 s: one pause and play.
- Stopped (paused where it is, still loaded, no spinner): still not started 4 s after that,
  Safari refuses to play, or anything pauses it: you, or iOS giving the audio to another app
  (a call, YouTube). When the app stopped it, a message asks for a tap; that
  tap is a new start with its own check, and Safari honours a play from a tap.

**Playlists.** `.m3u8` and `.m3u` files in the picked folder are listed as playlists: in the
folder that holds them, or, for one inside a folder named `Playlists`, in the folder above it
(`Music/Playlists/Evening.m3u8` shows in `Music`). `create-playlist/` makes them in that form.
A playlist is read when first opened (`readPlaylist()`): each line is a path relative to the
playlist file (`../Classical/Bach/01.flac`), matched to a track already in the library, so
nothing extra is read from iCloud. Names are compared in Unicode NFC form, since iCloud can
hand them over decomposed. Lines starting with `#` are skipped; lines that match no track are
counted and reported. A playlist then shows and plays like a folder whose tracks are in the
playlist's order. Its tracks must be inside the picked folder: open the folder that holds the
`Playlists` folder, or one above it.

**Lock screen.** The `<audio>` element gives the lock screen play, pause and the position;
previous, next and scrub go to the player, which moves through the folder or playlist. When a
playlist is playing, the lock screen shows its name where it otherwise shows the folder's. The audio session is
`playback`, so music keeps going when locked and ignores the silent switch.

**Saved state.** In `localStorage`: the picked folder's name, the subfolder or playlist being
viewed, and the track, the playlist it is playing from, and the position (every 15 s, on track change, on pause and when the screen turns off).
The same folder restores both; a different folder clears them.

**Offline.** `sw.js` serves the app's own files from its cache at once, so a launch never waits
on the network, and refreshes them in the background. A new version therefore shows on the
second launch after it is published. Music never passes through it.

**Look.** Black, white and grey only. Dark by default, with pure black that lets OLED pixels
switch off; light when the iPhone is in Light Mode.

## Files
| File | Role |
|---|---|
| `index.html` | Markup and styles |
| `app.js` | Library, navigation, player, start check, lock screen, UI |
| `sw.js` | Offline cache (HTTPS only) |
| `manifest.webmanifest`, `icons/` | Home Screen name and icons |
| `Attacca.html`, `screenshot.webp` | The "What is Attacca?" page |
| `serve.py` | Local test server with caching off |

## Formats
MP3, AAC/M4A, ALAC, FLAC, Opus, Ogg Vorbis, WAV, AIFF, CAF and WebM: whatever Safari can play.
A file it cannot play is skipped with a message.

## Limits
- A short gap between tracks while the next file loads.
- Each visit needs one tap to pick the folder again.

## Testing
On your Wi-Fi: `python3 serve.py 8000`, then open `http://<computer-ip>:8000` on the iPhone.
Offline launch needs HTTPS, so it does not work from there.

Each way a track starts should show the spinner briefly, then the time moving:
1. Opening a folder resumes the saved track
2. Tap a track
3. A track ends and the next one starts
4. Next, Previous, a skipped file
5. Play after a pause, in the app
6. Play from the lock screen, Control Center, Bluetooth or the car
7. Playback resumes after a phone call or Siri
8. A playlist: tap a track in it, let it run into the next one (the next in the playlist, not
   its folder), then close and reopen the folder: the playlist and track come back

## Versions
The version shows at the bottom of the start screen (`VERSION` in `app.js`); changes are in the
commit history.

## create-playlist
`create-playlist/` holds `create-playlist`, a Linux terminal tool that creates and edits `.m3u8`
playlists from music in iCloud Drive, saved in each top-level folder's `Playlists`. See
[create-playlist/README.md](create-playlist/README.md) for setup and keys.
