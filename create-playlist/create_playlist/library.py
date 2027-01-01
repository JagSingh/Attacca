"""Everything below the screens: reading iCloud Drive through rclone, and reading and writing
playlists. No Textual here, so the tests can run it without the venv.

Paths are from the top of the remote, with forward slashes and no leading slash:
"Music/Classical/Bach/01.flac". A playlist goes in the top-level folder that holds all its
tracks (Music/Evening.m3u8), with each track's path relative to it (Classical/Bach/01.flac).
"""
import json
import os
import posixpath
import re
import subprocess

# The same file types Attacca lists.
AUDIO = {".mp3", ".m4a", ".m4b", ".mp4", ".aac", ".flac", ".ogg", ".oga", ".opus",
         ".wav", ".aif", ".aiff", ".caf", ".webm"}


def natural(s):
    """Sort key that compares numbers as numbers, so Track 2 comes before Track 10."""
    return [(0, int(p), "") if p.isdigit() else (1, 0, p.casefold()) for p in re.split(r"(\d+)", s)]


def is_audio(name):
    return posixpath.splitext(name)[1].lower() in AUDIO


def visible(path):
    """Hidden files and folders are left out everywhere."""
    return not any(part.startswith(".") for part in path.split("/"))


def join(folder, rel):
    return f"{folder}/{rel}" if folder else rel


# ---------------------------------------------------------------- rclone

def at(remote, path):
    """The rclone address of a path: "icloud:" + "Music" -> "icloud:Music"."""
    if not path:
        return remote
    return remote + path if remote.endswith(":") else remote.rstrip("/") + "/" + path


def rclone(*args, stdin=None):
    """Runs rclone and returns its output. On failure, raises with rclone's last error line.
    rclone may not ask for its config password here: nobody would see the question."""
    r = subprocess.run(["rclone", "--ask-password=false", *args],
                       input=stdin, capture_output=True, text=True)
    if r.returncode:
        lines = r.stderr.strip().splitlines()
        raise RuntimeError(lines[-1] if lines else f"rclone exited with {r.returncode}")
    return r.stdout


def locked():
    """True if rclone's config is encrypted and RCLONE_CONFIG_PASS does not open it."""
    try:
        rclone("listremotes")
    except RuntimeError as err:
        return "unable to decrypt configuration" in str(err)
    return False


def unlock(ask, tries=3):
    """Opens an encrypted rclone config: calls ask(again) for the password until one works, and
    returns whether one did. Does not ask if the config is open already. The password is kept only
    in this program's environment, where each rclone it runs finds it. It is never saved."""
    for attempt in range(tries):
        if not locked():
            return True
        os.environ["RCLONE_CONFIG_PASS"] = ask(attempt > 0)
    return not locked()


def list_folder(remote, path):
    """One level of a folder: (subfolders, audio files), in natural order."""
    items = json.loads(rclone("lsjson", "--no-modtime", "--no-mimetype", at(remote, path)) or "[]")
    items = [i for i in items if visible(i["Name"])]
    folders = [join(path, i["Name"]) for i in items if i["IsDir"]]
    files = [join(path, i["Name"]) for i in items if not i["IsDir"] and is_audio(i["Name"])]
    return sorted(folders, key=natural), sorted(files, key=natural)


def list_tracks(remote, path):
    """Every audio file under a folder, at any depth, in natural order."""
    items = json.loads(rclone("lsjson", "-R", "--files-only", "--no-modtime", "--no-mimetype",
                              at(remote, path)) or "[]")
    rels = [i["Path"] for i in items if visible(i["Path"]) and is_audio(i["Path"])]
    return [join(path, r) for r in sorted(rels, key=natural)]


def exists(remote, path):
    try:
        return bool(rclone("lsf", at(remote, path)).strip())
    except RuntimeError:
        return False


def find_playlists(remote, folders):
    """(folder, name) of every .m3u8 directly in the given folders, in natural order."""
    found = []
    for folder in folders:
        try:
            names = rclone("lsf", "--files-only", at(remote, folder)).splitlines()
        except RuntimeError:
            continue
        found += [(folder, n[:-5]) for n in names if n.lower().endswith(".m3u8") and visible(n)]
    return sorted(found, key=lambda f: (natural(f[0]), natural(f[1])))


def read_playlist(remote, folder, name):
    return parse_playlist(rclone("cat", at(remote, f"{folder}/{name}.m3u8")), folder)


def write_playlist(remote, folder, name, tracks):
    rclone("rcat", at(remote, f"{folder}/{name}.m3u8"), stdin=playlist_text(tracks, folder))


# ---------------------------------------------------------------- playlists

def save_folder(tracks):
    """The top-level folder that holds every track, where their playlist goes. None if there is
    none: tracks from different top-level folders, or a file at the very top."""
    tops = {t.split("/")[0] if "/" in t else "" for t in tracks}
    return tops.pop() if len(tops) == 1 and "" not in tops else None


def playlist_text(tracks, folder):
    """The .m3u8 for tracks saved in folder: each path relative to it, titled by file name."""
    lines = ["#EXTM3U"]
    for t in tracks:
        title = posixpath.splitext(posixpath.basename(t))[0]
        lines += [f"#EXTINF:-1,{title}", t[len(folder) + 1:]]
    return "\n".join(lines) + "\n"


def parse_playlist(text, folder):
    """Track paths listed in a playlist saved in folder, in order, without duplicates. Handles
    what other players write too: a BOM, Windows line endings, backslashes, and paths from the top
    (leading /). Lines starting with # are skipped, as are paths that climb above the top."""
    out = []
    for line in text.lstrip("\ufeff").splitlines():
        line = line.strip().replace("\\", "/")
        if not line or line.startswith("#"):
            continue
        if line.startswith("/"):
            path = posixpath.normpath(line.lstrip("/"))
        else:
            path = posixpath.normpath(posixpath.join(folder, line))
        if not path.startswith("..") and path not in out:
            out.append(path)
    return out
