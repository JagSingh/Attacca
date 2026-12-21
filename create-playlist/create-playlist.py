#!/usr/bin/env python3
"""create-playlist - create an .m3u8 playlist from music in iCloud Drive (or any rclone remote).

Usage:   create-playlist/create-playlist ["Playlist name"] [remote:]      (--version prints the version)
Default: remote = $ATTACCA_REMOTE, or icloud:. The name is asked for when saving.

Left, the folder tree, starting at the top of the remote. A folder is listed when you open it.
  Enter / Right   open or close a folder
  Space           tick or untick a track, or every track under a folder
  Left            close the folder, or go up a level
  Esc             same as Left; at the top it quits
Right, the selected tracks, in the order you ticked. Ticking a folder adds its tracks in
file-name order. Tab moves here; then:
  Up/Down         choose a track   Shift-Up/Down   move it      Delete   remove it
  s               sort all by file name                         Esc      back to the tree
Ctrl-O opens a saved playlist to edit, Ctrl-N starts a new one, Ctrl-S saves.
q or Ctrl-C quits (press twice if the playlist isn't saved).

Saved as <top folder>/Playlists/<name>.m3u8, where <top folder> is the top-level folder that
holds every ticked track (/Music/Playlists/ for tracks anywhere under /Music). Paths are relative
to the playlist (../Classical/Bach/01 - Prelude.flac). Open that top folder in Attacca to see it.
Needs rclone (with the remote set up) and the venv in this folder: see README.md.
"""
import json
import os
import posixpath
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass

try:
    from rich.text import Text
    from textual import work
    from textual.app import App, ComposeResult
    from textual.binding import Binding
    from textual.containers import Horizontal, Vertical
    from textual.screen import ModalScreen
    from textual.widgets import Footer, Input, Label, OptionList, Tree
except ImportError:
    sys.exit("Textual is not installed. Set up the venv: see create-playlist/README.md")

VERSION = "1.2.0"

# Same file types as Attacca
AUDIO = {".mp3", ".m4a", ".m4b", ".mp4", ".aac", ".flac", ".ogg", ".oga", ".opus",
         ".wav", ".aif", ".aiff", ".caf", ".webm"}


# ---------------------------------------------------------------- rclone and playlist logic

def natural(s):
    """Sort key with numbers compared as numbers, so Track 2 comes before Track 10."""
    return [(0, int(p), "") if p.isdigit() else (1, 0, p.casefold()) for p in re.split(r"(\d+)", s)]


def at(remote, path):
    """remote + folder path -> rclone path ("icloud:" + "Music" -> "icloud:Music")."""
    if not path:
        return remote
    return remote + path if remote.endswith(":") else remote.rstrip("/") + "/" + path


def rclone(*args, stdin=None):
    r = subprocess.run(["rclone", *args], input=stdin, capture_output=True, text=True)
    if r.returncode:
        lines = r.stderr.strip().splitlines()
        raise RuntimeError(lines[-1] if lines else f"rclone exited with {r.returncode}")
    return r.stdout


def visible(rel):
    """Hidden files and folders, and Playlists folders, are left out everywhere."""
    return not any(p.startswith(".") or p == "Playlists" for p in rel.split("/"))


def is_audio(name):
    return posixpath.splitext(name)[1].lower() in AUDIO


def join(folder, rel):
    return f"{folder}/{rel}" if folder else rel


def list_folder(remote, path):
    """One level of a folder: (subfolders, audio files), as paths from the top, natural order."""
    items = json.loads(rclone("lsjson", "--no-modtime", "--no-mimetype", at(remote, path)) or "[]")
    shown = [i for i in items if visible(i["Name"])]
    dirs = sorted((join(path, i["Name"]) for i in shown if i["IsDir"]), key=natural)
    files = sorted((join(path, i["Name"]) for i in shown
                    if not i["IsDir"] and is_audio(i["Name"])), key=natural)
    return dirs, files


def list_tracks(remote, path):
    """Every audio file under a folder, at any depth, in file-name order."""
    items = json.loads(rclone("lsjson", "-R", "--files-only", "--no-modtime", "--no-mimetype",
                              at(remote, path)) or "[]")
    rels = [i["Path"] for i in items if visible(i["Path"]) and is_audio(i["Path"])]
    return [join(path, r) for r in sorted(rels, key=natural)]


def save_folder(tracks):
    """The top-level folder holding every track, where the playlist goes. None if there isn't
    one: tracks from different top-level folders, or files sitting at the top itself."""
    tops = {t.split("/")[0] if "/" in t else "" for t in tracks}
    return tops.pop() if len(tops) == 1 and "" not in tops else None


def parse_playlist(text, folder):
    """Track paths (from the top of the remote) listed in <folder>/Playlists/x.m3u8."""
    base = f"{folder}/Playlists"
    out = []
    for line in text.lstrip("\ufeff").splitlines():
        line = line.strip().replace("\\", "/")
        if not line or line.startswith("#"):
            continue
        if line.startswith("/"):              # from the top of the remote
            path = posixpath.normpath(line.lstrip("/"))
        else:                                 # relative to the playlist, as this tool writes
            path = posixpath.normpath(posixpath.join(base, line))
        if not path.startswith("..") and path not in out:      # above the top: skipped
            out.append(path)
    return out


def find_playlists(remote, tops):
    """(folder, name) of every .m3u8 in each top-level folder's Playlists, natural order."""
    found = []
    for top in tops:
        try:
            names = rclone("lsf", "--files-only", at(remote, f"{top}/Playlists")).splitlines()
        except RuntimeError:
            continue                      # no Playlists folder there
        found += [(top, n[:-5]) for n in names if n.lower().endswith(".m3u8") and not n.startswith(".")]
    return sorted(found, key=lambda f: (natural(f[0]), natural(f[1])))


def playlist_text(tracks, folder):
    lines = ["#EXTM3U"]
    for t in tracks:
        title = posixpath.splitext(posixpath.basename(t))[0]
        lines += [f"#EXTINF:-1,{title}", "../" + t[len(folder) + 1:]]
    return "\n".join(lines) + "\n"


# ---------------------------------------------------------------- interface

@dataclass
class Entry:
    path: str          # from the top of the remote; "" is the top
    is_dir: bool
    loaded: bool = False


class FolderTree(Tree):
    BINDINGS = [
        Binding("space", "app.tick", "Tick"),
        Binding("right", "app.open", "Open", show=False),
        Binding("left", "app.up(False)", "Up", show=False),
        Binding("escape", "app.up(True)", "Up"),
    ]


class PlaylistView(OptionList):
    BINDINGS = [
        Binding("shift+up", "app.move(-1)", "Move up"),
        Binding("shift+down", "app.move(1)", "Move down"),
        Binding("delete,backspace", "app.drop", "Remove"),
        Binding("s", "app.sort_tracks", "Sort"),
        Binding("escape", "app.focus('tree')", "Back", show=False),
    ]


class SaveScreen(ModalScreen):
    BINDINGS = [Binding("escape", "cancel", "Cancel")]

    def __init__(self, title, folder):
        super().__init__()
        self.title_text, self.folder = title, folder

    def compose(self) -> ComposeResult:
        with Vertical(id="dialog"):
            yield Label("Playlist name")
            yield Input(self.title_text, id="name")
            yield Label(self.where(self.title_text), id="where", classes="hint")
            yield Label("Enter: save   Esc: cancel", classes="hint")

    def where(self, name):
        return f"Saves to /{self.folder}/Playlists/{name.strip() or '<name>'}.m3u8"

    def on_mount(self):
        self.query_one("#name", Input).focus()

    def on_input_changed(self, event):
        self.query_one("#where", Label).update(Text(self.where(event.value)))

    def action_cancel(self):
        self.dismiss(None)

    def on_input_submitted(self, event):
        name = event.value.strip()
        if not name or "/" in name:
            self.notify("Give a name without /", severity="error")
            return
        self.dismiss((name, self.folder))


class OpenScreen(ModalScreen):
    BINDINGS = [Binding("escape", "cancel", "Cancel")]

    def __init__(self, playlists):
        super().__init__()
        self.playlists = playlists

    def compose(self) -> ComposeResult:
        with Vertical(id="dialog"):
            yield Label("Open a playlist")
            yield OptionList(*[Text(f"/{f}/Playlists/{n}.m3u8") for f, n in self.playlists], id="pick")
            yield Label("Up/Down: choose   Enter: open   Esc: cancel", classes="hint")

    def on_mount(self):
        pick = self.query_one("#pick", OptionList)
        pick.highlighted = 0
        pick.focus()

    def on_option_list_option_selected(self, event):
        self.dismiss(self.playlists[event.option_index])

    def action_cancel(self):
        self.dismiss(None)


class Confirm(ModalScreen):
    BINDINGS = [Binding("y", "answer(True)", "Yes"), Binding("n,escape", "answer(False)", "No")]

    def __init__(self, question):
        super().__init__()
        self.question = question

    def compose(self) -> ComposeResult:
        with Vertical(id="dialog"):
            yield Label(self.question)
            yield Label("y: yes   n: no", classes="hint")

    def action_answer(self, yes):
        self.dismiss(yes)


class PlaylistMaker(App):
    CSS = """
    #tree, #playlist { width: 1fr; border: round $accent; }
    SaveScreen, OpenScreen, Confirm { align: center middle; }
    #pick { height: auto; max-height: 16; }
    #dialog { width: 72; height: auto; border: round $accent; background: $surface; padding: 1 2; }
    .hint { text-style: dim; margin-top: 1; }
    """
    BINDINGS = [
        Binding("ctrl+o", "open_playlist", "Open", priority=True),
        Binding("ctrl+n", "new_playlist", "New", priority=True),
        Binding("ctrl+s", "save", "Save", priority=True),
        Binding("q", "quit", "Quit"),
        Binding("ctrl+c", "quit", "Quit", show=False, priority=True),
    ]

    def __init__(self, remote, name):
        super().__init__()
        self.remote, self.default_name = remote, name
        self.tracks = []        # the playlist, in order
        self.chosen = set()     # same tracks, for lookups
        self.cache = {}         # folder -> every track under it
        self.busy = set()       # ("ls", folder) while listing one level, ("all", folder) while ticking
        self.dirty = False
        self.quit_armed = False
        self.opened = None      # (folder, name) of the saved playlist being edited, if any

    def compose(self) -> ComposeResult:
        with Horizontal():
            yield FolderTree(Text("/"), data=Entry("", True), id="tree")
            yield PlaylistView(id="playlist")
        yield Footer()

    def on_mount(self):
        tree = self.query_one(FolderTree)
        tree.border_title = f"{self.remote}  -  create-playlist {VERSION}"
        tree.focus()
        self.start_listing(tree.root)
        self.refresh_all()

    # ---- labels and the playlist pane

    def label(self, e):
        if not e.path:
            t = Text("/")
        elif e.is_dir:
            t = Text(posixpath.basename(e.path) + "/")
            n = sum(p.startswith(e.path + "/") for p in self.tracks)
            if n:
                t.append(f"  {n} ticked", style="bold")
        else:
            t = Text(("☑ " if e.path in self.chosen else "☐ ") + posixpath.basename(e.path))
        if ("ls", e.path) in self.busy:
            t.append("  listing...", style="dim")
        elif ("all", e.path) in self.busy:
            t.append("  adding...", style="dim")
        return t

    def refresh_all(self, keep=None):
        self.chosen = set(self.tracks)
        stack = [self.query_one(FolderTree).root]
        while stack:
            node = stack.pop()
            if node.data:
                node.set_label(self.label(node.data))
            stack.extend(node.children)
        view = self.query_one(PlaylistView)
        old = view.highlighted
        view.clear_options()
        view.add_options([Text.assemble(posixpath.basename(t), ("  " + posixpath.dirname(t), "dim"))
                          for t in self.tracks])
        if self.tracks:
            view.highlighted = min(keep if keep is not None else (old or 0), len(self.tracks) - 1)
        n = len(self.tracks)
        title = f"{self.opened[1]} - " if self.opened else ""
        view.border_title = f"Selected tracks - {title}{n} track{'' if n == 1 else 's'}" + \
            ("  (not saved)" if self.dirty else "")
        view.border_subtitle = "Shift-Up/Down: move   Del: remove   s: sort"

    def changed(self, keep=None):
        self.dirty, self.quit_armed = True, False
        self.refresh_all(keep)

    # ---- listing folders as they are opened

    def on_tree_node_expanded(self, event):
        if event.node.data and event.node.data.is_dir:
            self.start_listing(event.node)

    def start_listing(self, node):
        e = node.data
        if e.loaded or ("ls", e.path) in self.busy:
            return
        self.busy.add(("ls", e.path))
        node.set_label(self.label(e))
        self.list_worker(node)

    @work(thread=True)
    def list_worker(self, node):
        try:
            dirs, files = list_folder(self.remote, node.data.path)
        except Exception as err:
            self.call_from_thread(self.listing_failed, node, err)
            return
        self.call_from_thread(self.listed, node, dirs, files)

    def listed(self, node, dirs, files):
        e = node.data
        self.busy.discard(("ls", e.path))
        e.loaded = True
        for d in dirs:
            child = Entry(d, True)
            node.add(self.label(child), data=child)
        for f in files:
            child = Entry(f, False)
            node.add_leaf(self.label(child), data=child)
        if not dirs and not files:
            node.add_leaf(Text("(no folders or audio)", style="dim"))
        node.set_label(self.label(e))
        node.expand()

    def listing_failed(self, node, err):
        self.busy.discard(("ls", node.data.path))
        node.set_label(self.label(node.data))
        node.collapse()          # opening it again retries
        self.notify(str(err), title="rclone", severity="error", timeout=10)

    # ---- tree keys

    def action_open(self):
        tree = self.query_one(FolderTree)
        node = tree.cursor_node
        if node and node.data and node.data.is_dir:
            if node.is_expanded:
                tree.action_cursor_down()
            else:
                node.expand()

    def action_up(self, quit_at_top):
        tree = self.query_one(FolderTree)
        node = tree.cursor_node
        if node is None:
            return
        if node.data and node.data.is_dir and node.data.path and node.is_expanded:
            node.collapse()
        elif node.parent is None or node.parent is tree.root:
            if quit_at_top:
                self.action_quit()
        else:
            tree.move_cursor(node.parent)
            node.parent.collapse()

    def action_tick(self):
        tree = self.query_one(FolderTree)
        node = tree.cursor_node
        e = node.data if node else None
        if not e or not e.path:
            self.notify("Tick a folder or a track. The top itself can't be ticked.")
            return
        tree.action_cursor_down()
        if not e.is_dir:
            if e.path in self.chosen:
                self.tracks.remove(e.path)
            else:
                self.tracks.append(e.path)
            self.changed()
        elif e.path in self.cache:
            self.tick_folder(e.path)
        elif ("all", e.path) not in self.busy:
            self.busy.add(("all", e.path))
            self.refresh_all()
            self.tracks_worker(e.path)

    @work(thread=True)
    def tracks_worker(self, path):
        try:
            found = list_tracks(self.remote, path)
        except Exception as err:
            self.call_from_thread(self.tracks_failed, path, err)
            return
        self.call_from_thread(self.tracks_listed, path, found)

    def tracks_listed(self, path, found):
        self.busy.discard(("all", path))
        self.cache[path] = found
        self.tick_folder(path)

    def tracks_failed(self, path, err):
        self.busy.discard(("all", path))
        self.refresh_all()
        self.notify(str(err), title="rclone", severity="error", timeout=10)

    def tick_folder(self, path):
        """Adds the folder's missing tracks in file-name order; if all are in, removes them."""
        found = self.cache[path]
        if not found:
            self.refresh_all()
            self.notify(f"No audio under /{path}")
        elif all(t in self.chosen for t in found):
            gone = set(found)
            self.tracks = [t for t in self.tracks if t not in gone]
            self.changed()
        else:
            self.tracks += [t for t in found if t not in self.chosen]
            self.changed()

    # ---- playlist keys

    def action_move(self, step):
        i = self.query_one(PlaylistView).highlighted
        if i is not None and 0 <= i + step < len(self.tracks):
            self.tracks[i], self.tracks[i + step] = self.tracks[i + step], self.tracks[i]
            self.changed(keep=i + step)

    def action_drop(self):
        i = self.query_one(PlaylistView).highlighted
        if i is not None and self.tracks:
            del self.tracks[i]
            self.changed(keep=i)

    def action_sort_tracks(self):
        self.tracks.sort(key=natural)
        self.changed()

    # ---- save and quit

    def action_save(self):
        if isinstance(self.screen, ModalScreen):
            return
        if not self.tracks:
            self.notify("Tick some tracks first.", severity="warning")
            return
        folder = save_folder(self.tracks)
        if not folder:
            self.notify("These tracks come from different top-level folders, and a playlist "
                        "can't go at the top. Keep them inside one folder.", severity="error")
            return
        tracks = list(self.tracks)
        self.push_screen(SaveScreen(self.default_name, folder),
                         lambda r: r and self.check_worker(r[0], r[1], tracks))

    @work(thread=True)
    def check_worker(self, name, folder, tracks):
        shown = f"/{folder}/Playlists/{name}.m3u8"
        target = at(self.remote, f"{folder}/Playlists/{name}.m3u8")
        found = subprocess.run(["rclone", "lsf", target], capture_output=True, text=True).stdout
        if found.strip() and self.opened != (folder, name):
            self.call_from_thread(self.push_screen, Confirm(f"{shown} already exists. Replace it?"),
                                  lambda yes: yes and self.write_worker(name, folder, tracks))
        else:
            self.call_from_thread(self.write_worker, name, folder, tracks)

    @work(thread=True)
    def write_worker(self, name, folder, tracks):
        try:
            rclone("rcat", at(self.remote, f"{folder}/Playlists/{name}.m3u8"),
                   stdin=playlist_text(tracks, folder))
        except Exception as err:
            self.call_from_thread(self.notify, str(err), title="Not saved", severity="error",
                                  timeout=10)
            return
        self.call_from_thread(self.saved, name, folder, tracks)

    def saved(self, name, folder, tracks):
        self.default_name = name
        self.opened = (folder, name)
        self.dirty = tracks != self.tracks
        self.refresh_all()
        n = len(tracks)
        self.notify(f"Saved /{folder}/Playlists/{name}.m3u8 ({n} track{'' if n == 1 else 's'})")

    def unless_unsaved(self, then):
        """Runs then(), first asking to discard the current playlist if it isn't saved."""
        if self.dirty and self.tracks and not isinstance(self.screen, ModalScreen):
            self.push_screen(Confirm("The current playlist isn't saved. Discard it?"),
                             lambda yes: yes and then())
        elif not isinstance(self.screen, ModalScreen):
            then()

    def action_new_playlist(self):
        def new():
            self.tracks, self.opened, self.default_name, self.dirty = [], None, "", False
            self.refresh_all()
        self.unless_unsaved(new)

    def action_open_playlist(self):
        root = self.query_one(FolderTree).root
        if not root.data.loaded:
            self.notify("Still listing the top folder; try again in a moment.")
            return
        tops = [c.data.path for c in root.children if c.data and c.data.is_dir]
        self.unless_unsaved(lambda: (self.notify("Looking for playlists ..."), self.find_worker(tops)))

    @work(thread=True)
    def find_worker(self, tops):
        found = find_playlists(self.remote, tops)
        if not found:
            self.call_from_thread(self.notify, "No playlists found in any top-level Playlists folder.")
            return
        self.call_from_thread(self.push_screen, OpenScreen(found),
                              lambda pick: pick and self.read_worker(*pick))

    @work(thread=True)
    def read_worker(self, folder, name):
        try:
            text = rclone("cat", at(self.remote, f"{folder}/Playlists/{name}.m3u8"))
        except Exception as err:
            self.call_from_thread(self.notify, str(err), title="Not opened", severity="error",
                                  timeout=10)
            return
        self.call_from_thread(self.opened_playlist, folder, name, parse_playlist(text, folder))

    def opened_playlist(self, folder, name, tracks):
        self.tracks, self.opened, self.default_name, self.dirty = tracks, (folder, name), name, False
        self.refresh_all(keep=0)
        self.query_one(PlaylistView).focus()
        n = len(tracks)
        self.notify(f"Opened /{folder}/Playlists/{name}.m3u8 ({n} track{'' if n == 1 else 's'})")

    def action_quit(self):
        if self.dirty and self.tracks and not self.quit_armed:
            self.quit_armed = True
            self.notify("The playlist isn't saved. Press again to quit, or Ctrl-S to save.",
                        severity="warning")
            self.set_timer(4, lambda: setattr(self, "quit_armed", False))
            return
        self.exit()


def main():
    if sys.argv[1:] == ["--version"]:
        print(f"create-playlist {VERSION}")
        return
    name = sys.argv[1] if len(sys.argv) > 1 else ""
    remote = sys.argv[2] if len(sys.argv) > 2 else os.environ.get("ATTACCA_REMOTE", "icloud:")
    if "/" in name:
        sys.exit("The playlist name cannot contain /")
    if not shutil.which("rclone"):
        sys.exit("rclone is not installed")
    PlaylistMaker(remote, name).run()


if __name__ == "__main__":
    main()
