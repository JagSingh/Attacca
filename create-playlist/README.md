# create-playlist

`create-playlist` creates and edits `.m3u8` playlists for Attacca from music in iCloud Drive. It
runs on Linux in a terminal, shows iCloud Drive as a folder tree (Textual), and reads and writes
playlists with rclone. A playlist goes in the `Playlists` folder of the top-level folder that holds its tracks,
e.g. `/Music/Playlists/<name>.m3u8` for tracks anywhere under `/Music`, with paths relative to the
playlist (`../Classical/Bach/01 - Prelude.flac`). Open that top-level folder in Attacca to see it.
Tracks from different top-level folders can't share a playlist.

Attacca 3.3.0 and later lists these playlists and plays them; see the Attacca README.

## Requirements
- Python 3.9 or later with `venv` (Ubuntu: `sudo apt install python3-venv`)
- rclone 1.69 or later with an iCloud Drive remote named `icloud` (see below)

## Set up rclone (once)
rclone is what reaches iCloud Drive from Linux; Apple has no iCloud Drive client for it.

1. **Install** from rclone's installer. Ubuntu's apt package is too old: iCloud Drive support
   arrived in rclone 1.69.
   ```
   sudo -v ; curl https://rclone.org/install.sh | sudo bash
   rclone version
   ```
2. **On the iPhone:** Settings > your name > iCloud, turn on **Access iCloud Data on the Web**.
   rclone signs in the same way the iCloud website does.
3. **Create the remote:** run `rclone config` and answer:
   ```
   n                      # New remote
   icloud                 # name (create-playlist uses icloud: by default)
   iclouddrive            # Storage (type the name; no need to find its number)
   you@example.com        # apple_id - your Apple ID email
   y                      # enter a password
   <Apple ID password>    # the regular password; app-specific passwords are not accepted
   n                      # advanced config
   <6-digit code>         # approve the sign-in on the iPhone, then type the code
   y                      # keep the remote
   q                      # quit
   ```
   With Advanced Data Protection on, approve the sign-in on a trusted device if asked.
4. **Check it:** `rclone lsf --dirs-only icloud:` should list the top-level iCloud Drive folders.
5. **Protect the settings file.** `~/.config/rclone/rclone.conf` holds the Apple ID password in a
   reversible form and the session. Make it readable only by you:
   ```
   chmod 600 ~/.config/rclone/rclone.conf
   ```
   For more protection, encrypt the whole file: `rclone config`, then `s` (Set configuration
   password). rclone then asks for that password on each run.

**Every 30 days** the sign-in expires and rclone fails with a sign-in error. Renew it with a new
code:
```
rclone config reconnect icloud:
```

To use a different remote or a local folder instead, pass it as the second argument or set
`ATTACCA_REMOTE`, e.g. `ATTACCA_REMOTE=/home/jag/Music`. A local path needs no `rclone config`.

## Set up the venv (once)
From the repo root:

```
cd create-playlist
python3 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -r requirements.txt
cd ..
```

`.venv/` is in `.gitignore`, so it stays on this machine and is never committed.

## Run
From the repo root:

```
create-playlist/create-playlist ["Playlist name"] [remote:]
create-playlist/create-playlist --version
```

The name is optional; it is asked for when saving. The remote defaults to `$ATTACCA_REMOTE`, or
`icloud:`.

## Use
The screen has two panes: the iCloud Drive folder tree on the left, and **Selected tracks** on the
right. Tab moves between them. The keys for the focused pane show at the bottom of the screen.

### Folder tree (left)
Folders are listed from iCloud Drive when you open them, so only the first open of each is slow.
Hidden folders and `Playlists` folders are not shown; only audio files are.

| Key | Does |
|---|---|
| Up / Down | Move |
| Enter or Right | Open or close a folder |
| Space | Tick or untick a track, then move down. On a folder: add every track under it, in file-name order, or remove them all if all are already selected |
| Left | Close the folder, or go up a level |
| Esc | Same as Left; at the top it quits |

A folder shows how many of its tracks are selected, e.g. `Bach/  3 ticked`.

### Selected tracks (right)
The playlist, in the order tracks were ticked. Its title shows the open playlist's name, the track
count and `(not saved)` when there are changes.

| Key | Does |
|---|---|
| Up / Down | Choose a track |
| Shift-Up / Shift-Down | Move it up or down |
| Delete or Backspace | Remove it |
| s | Sort all tracks by file name (numbers compared as numbers) |
| Esc | Back to the tree |

### Anywhere
| Key | Does |
|---|---|
| Ctrl-S | Save. Asks for the name and shows where it will go, e.g. `/Music/Playlists/Evening.m3u8`. Asks before replacing a different playlist with the same name |
| Ctrl-O | Open a saved playlist to edit. Lists every `.m3u8` in each top-level folder's `Playlists` |
| Ctrl-N | Start a new, empty playlist |
| q or Ctrl-C | Quit. Press twice if the playlist isn't saved |

Ctrl-O and Ctrl-N ask first if the current playlist has unsaved changes.

### Edit a saved playlist
1. **Ctrl-O**, choose the playlist, Enter. Its tracks load on the right in their saved order and
   show as ticked in the tree.
2. Add tracks with Space in the tree. Remove or reorder them on the right.
3. **Ctrl-S**, Enter. It saves back under the same name without asking. Type a new name to save a
   copy instead; the original stays as it was.

A track that has been moved or deleted in iCloud Drive since the playlist was saved still shows in
the list and is saved back. Remove it on the right.

### The playlist file
```
#EXTM3U
#EXTINF:-1,01 - Prelude
../Classical/Bach/01 - Prelude.flac
```
UTF-8, one track per line, paths relative to the playlist with forward slashes. Other players
such as VLC can read it too.

## Update the venv
After `requirements.txt` changes (for example after a `git pull`, or to move to a newer Textual):

```
create-playlist/.venv/bin/python -m pip install -r create-playlist/requirements.txt
```

To start over: `rm -rf create-playlist/.venv`, then set it up again.

## Files
| File | Purpose |
|---|---|
| `create-playlist` | Launcher: runs `create-playlist.py` with the venv's Python |
| `create-playlist.py` | The tool; `VERSION` at the top |
| `requirements.txt` | Pinned Python dependency (Textual) |
