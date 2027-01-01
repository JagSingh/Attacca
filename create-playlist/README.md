# create-playlist

create-playlist makes and edits playlists for [Attacca](../README.md) from the music in your
iCloud Drive. It's a terminal program for Linux. It shows your iCloud Drive as a folder tree on
the left and the tracks you've chosen on the right, and it uses rclone to read from and write to
iCloud Drive.

Each playlist is saved in the top-level folder that holds its tracks. For example, a playlist of
tracks from anywhere inside `/Music` is saved as `/Music/Evening.m3u8`, and the track paths in it
are relative to that folder (`Classical/Bach/01 - Prelude.flac`). Attacca shows the playlist in
that folder, alongside the subfolders. A single playlist can't mix tracks from different
top-level folders.

## Installing

The easiest way is to download the ready-made version. It's a single file with everything it
needs built in, and it only needs Python 3.9 or later and rclone (see below). A new version is
built and released automatically whenever the `create-playlist/` folder changes on `main`.

```
curl -LO https://github.com/JagSingh/Attacca/releases/latest/download/create-playlist.pyz
chmod +x create-playlist.pyz
./create-playlist.pyz ["Playlist name"] [remote:]
```

If you want to work on the code, you can run it straight from the repository instead. First set
up a Python virtual environment, which only needs doing once. On Ubuntu you need to run
`sudo apt install python3-venv` before this.

```
cd create-playlist
python3 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -r requirements.txt
```

Then run it from the top of the repository with
`create-playlist/create-playlist ["Playlist name"] [remote:]`. Whenever `requirements.txt`
changes, run the last of the commands above again. To start over, delete the `.venv` folder.

The playlist name is optional, since the program asks for it when you save. The remote is
`icloud:` unless you pass a different one or set `ATTACCA_REMOTE`. To see which version you have,
run it with `--version`.

## Setting up rclone

You only need to do this once. rclone is the program that connects to iCloud Drive from Linux,
because Apple doesn't make an iCloud Drive client for Linux.

1. Install rclone using its own installer. Ubuntu's package is too old, because iCloud Drive
   support was added in rclone 1.69.
   ```
   sudo -v ; curl https://rclone.org/install.sh | sudo bash
   rclone version
   ```
2. On your iPhone, go to Settings, tap your name, then iCloud, and turn on **Access iCloud Data on
   the Web**. rclone signs in the same way the iCloud website does, so it needs this setting.
3. Run `rclone config` and give these answers:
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
   If you have Advanced Data Protection turned on, you may also need to approve the sign-in on
   one of your devices.
4. Check that it works by running `rclone lsf --dirs-only icloud:`. It should list the folders at
   the top of your iCloud Drive.
5. Protect rclone's settings file, because it holds your Apple ID password (stored in a way that
   can be reversed) and your sign-in. Run `chmod 600 ~/.config/rclone/rclone.conf` so that only
   you can read it. For extra protection you can encrypt it: run `rclone config`, choose `s` (Set
   configuration password), and rclone will ask for that password each time it runs.
   create-playlist asks for it once, when it starts, and never saves it. If you set
   `RCLONE_CONFIG_PASS`, it uses that and doesn't ask.

The sign-in lasts 30 days. After that, rclone fails with a sign-in error, and you renew it with
`rclone config reconnect icloud:` and a new code.

You can also use a different rclone remote, or a folder on your computer. Pass it as the second
argument or set `ATTACCA_REMOTE`, for example `ATTACCA_REMOTE=/home/jag/Music`. A folder on your
computer doesn't need any rclone setup.

## Using it

The screen has two panes: your folders on the left and **Selected tracks** on the right. Press
Tab to move between them. The keys you can use in the current pane are shown at the bottom.

### The folder tree

Each folder is read from iCloud Drive when you first open it, so only that first opening is slow.
Hidden folders aren't shown, and the only files shown are audio files. A folder shows how many of
its tracks you've selected, for example `Bach/  3 ticked`.

| Key | What it does |
|---|---|
| Up / Down | Move up and down |
| Enter or Right | Open or close a folder |
| Space | Tick or untick a track and move to the next one. On a folder, it adds every track inside it in file-name order, or removes them all if they're all already selected |
| Left | Close the folder, or go up a level |
| Esc | The same as Left. At the top, it quits |

### Selected tracks

This is the playlist itself, in the order you ticked the tracks. The title shows the name of the
playlist you have open, how many tracks it has, and `(not saved)` if you've made changes.

| Key | What it does |
|---|---|
| Up / Down | Choose a track |
| Shift-Up / Shift-Down | Move the track up or down |
| Delete or Backspace | Remove the track |
| s | Sort all tracks by file name, with numbers in numeric order |
| Esc | Go back to the folder tree |

### Keys that work everywhere

| Key | What it does |
|---|---|
| Ctrl-S | Save. It asks for a name and shows where the playlist will be saved, for example `/Music/Evening.m3u8`. If a different playlist with that name already exists, it asks before replacing it |
| Ctrl-O | Open a saved playlist to edit it. It lists the playlists in each top-level folder |
| Ctrl-N | Start a new, empty playlist |
| q or Ctrl-C | Quit. If the playlist isn't saved, press it twice |

If you have unsaved changes, Ctrl-O and Ctrl-N ask before discarding them.

### Editing a saved playlist

Press Ctrl-O, choose the playlist and press Enter. Its tracks appear on the right in their saved
order, and they're shown as ticked in the folder tree. Add tracks with Space in the tree, and
remove or move them on the right. Then press Ctrl-S and Enter to save it under the same name, or
type a new name to save a copy and keep the original. If a track has been moved or deleted in
iCloud Drive since the playlist was saved, it still appears in the list, and you can remove it on
the right.

### The playlist file

A playlist is a plain text file in UTF-8, with one track per line. Each path is relative to the
playlist and uses forward slashes, so other players such as VLC can read it too. For example:

```
#EXTM3U
#EXTINF:-1,01 - Prelude
Classical/Bach/01 - Prelude.flac
```

## Development

| Path | Contents |
|---|---|
| `create-playlist` | The script that runs the program with the virtual environment's Python |
| `create_playlist/library.py` | Everything except the screens: talking to rclone, listing folders, and reading and writing playlists. It doesn't use Textual |
| `create_playlist/ui.py` | The screens, built with Textual |
| `create_playlist/__main__.py` | Handles the command line |
| `create_playlist/__init__.py` | Holds the version number, `VERSION` |
| `requirements.txt` | The exact version of Textual to install |
| `tests/` | Tests for `library.py`, which use a fake rclone and don't need the virtual environment |

To run the tests, go to this folder and run `python3 -m unittest discover tests`.

To release a new version, push to `main`. The `create-playlist.yml` workflow runs the tests and
builds `create-playlist.pyz`, choosing the dependencies so that the file works with Python 3.9 and
later. It then checks that the file starts and replaces the `create-playlist` release with it.
