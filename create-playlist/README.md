# create-playlist

Creates and edits `.m3u8` playlists for [Attacca](../README.md) from music in iCloud Drive. A Linux
terminal tool: iCloud Drive as a folder tree on the left, the selected tracks on the right,
reading and writing through rclone.

A playlist is saved in the top-level folder that holds its tracks (`/Music/Evening.m3u8` for
tracks anywhere under `/Music`), with paths relative to it (`Classical/Bach/01 - Prelude.flac`).
Attacca lists it in that folder, next to its subfolders. Tracks from different top-level folders
can't share a playlist.

## Install
**Download** the self-contained build: one file with Textual inside, needing only Python 3.9 or
later and rclone (below). It is rebuilt and released whenever `create-playlist/` changes on `main`.

```
curl -LO https://github.com/JagSingh/Attacca/releases/latest/download/create-playlist.pyz
chmod +x create-playlist.pyz
./create-playlist.pyz ["Playlist name"] [remote:]
```

**Or run from the repo**, to work on the code. Set up the venv once (Ubuntu needs
`sudo apt install python3-venv` first):

```
cd create-playlist
python3 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -r requirements.txt
```

Then, from the repo root: `create-playlist/create-playlist ["Playlist name"] [remote:]`.
After `requirements.txt` changes, run the last line again; to start over, delete `.venv/`.

Either way: the name is optional (it is asked for when saving), the remote defaults to
`$ATTACCA_REMOTE` or `icloud:`, and `--version` prints the version.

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
5. **Protect the settings file**, which holds the Apple ID password in a reversible form and the
   session: `chmod 600 ~/.config/rclone/rclone.conf`. For more, encrypt it: `rclone config`, then
   `s` (Set configuration password); rclone then asks for that password on each run.

**Every 30 days** the sign-in expires and rclone fails with a sign-in error. Renew it with a new
code: `rclone config reconnect icloud:`

A different remote, or a local folder, works too: pass it as the second argument or set
`ATTACCA_REMOTE`, e.g. `ATTACCA_REMOTE=/home/jag/Music`. A local path needs no `rclone config`.

## Use
Two panes: the folder tree on the left, **Selected tracks** on the right. Tab moves between them;
the keys for the focused pane show at the bottom.

**Folder tree.** Folders are listed from iCloud Drive as you open them, so only the first open of
each is slow. Hidden folders are not shown; of files, only audio files are. A folder shows how
many of its tracks are selected, e.g. `Bach/  3 ticked`.

| Key | Does |
|---|---|
| Up / Down | Move |
| Enter or Right | Open or close a folder |
| Space | Tick or untick a track, then move down. On a folder: add every track under it in file-name order, or remove them all if all are in |
| Left | Close the folder, or go up a level |
| Esc | Same as Left; at the top it quits |

**Selected tracks.** The playlist, in the order tracks were ticked. Its title shows the open
playlist's name, the track count, and `(not saved)` when there are changes.

| Key | Does |
|---|---|
| Up / Down | Choose a track |
| Shift-Up / Shift-Down | Move it |
| Delete or Backspace | Remove it |
| s | Sort all by file name (numbers compared as numbers) |
| Esc | Back to the tree |

**Anywhere.**

| Key | Does |
|---|---|
| Ctrl-S | Save. Asks for the name and shows where it goes, e.g. `/Music/Evening.m3u8`; asks before replacing a different playlist of the same name |
| Ctrl-O | Open a saved playlist to edit: every `.m3u8` directly in a top-level folder |
| Ctrl-N | Start a new, empty playlist |
| q or Ctrl-C | Quit; press twice if the playlist isn't saved |

Ctrl-O and Ctrl-N ask first if the current playlist has unsaved changes.

**Editing a saved playlist.** Ctrl-O, choose it, Enter: its tracks load on the right in their
order and show as ticked in the tree. Add with Space in the tree, remove or reorder on the right,
then Ctrl-S, Enter to save it back under the same name, or type a new name to save a copy. A track
moved or deleted in iCloud Drive since the playlist was saved still shows; remove it on the right.

**The playlist file.** UTF-8, one track per line, paths relative to the playlist with forward
slashes, so other players such as VLC can read it too:
```
#EXTM3U
#EXTINF:-1,01 - Prelude
Classical/Bach/01 - Prelude.flac
```

## Develop
| Path | What |
|---|---|
| `create-playlist` | Launcher: runs the package with the venv's Python |
| `create_playlist/library.py` | rclone, listing, reading and writing playlists; no Textual |
| `create_playlist/ui.py` | The screens (Textual) |
| `create_playlist/__main__.py` | Command line |
| `create_playlist/__init__.py` | `VERSION` |
| `requirements.txt` | Pinned Python dependency (Textual) |
| `tests/` | Tests for `library.py` against a fake rclone; need no venv |

**Tests:** from this folder, `python3 -m unittest discover tests`.

**Release:** push to `main`. `.github/workflows/create-playlist.yml` runs the tests, builds
`create-playlist.pyz` with Python 3.9 (pure-Python dependencies only, so one file runs everywhere),
checks it starts, and replaces the `create-playlist` release with it.
