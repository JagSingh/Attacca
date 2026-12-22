"""The screens (Textual).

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

rclone runs in worker threads, so the screen never waits on iCloud.
"""
import posixpath
from dataclasses import dataclass

from rich.text import Text
from textual import work
from textual.app import App, ComposeResult
from textual.binding import Binding
from textual.containers import Horizontal, Vertical
from textual.screen import ModalScreen
from textual.widgets import Footer, Input, Label, OptionList, Tree

from . import VERSION
from .library import (exists, find_playlists, list_folder, list_tracks, natural, read_playlist,
                      save_folder, write_playlist)


def plural(n, word):
    return f"{n} {word}{'' if n == 1 else 's'}"


@dataclass
class Entry:
    path: str          # from the top of the remote; "" is the top
    is_dir: bool
    loaded: bool = False


# ---------------------------------------------------------------- widgets and dialogs

class FolderTree(Tree):
    BINDINGS = [
        Binding("space", "app.tick", "Tick"),
        Binding("right", "app.open", "Open", show=False),
        Binding("left", "app.up(False)", "Up", show=False),
        Binding("escape", "app.up(True)", "Up"),
    ]


class TrackList(OptionList):
    BINDINGS = [
        Binding("shift+up", "app.move(-1)", "Move up"),
        Binding("shift+down", "app.move(1)", "Move down"),
        Binding("delete,backspace", "app.drop", "Remove"),
        Binding("s", "app.sort_tracks", "Sort"),
        Binding("escape", "app.focus('tree')", "Back", show=False),
    ]


class Dialog(ModalScreen):
    """A box in the middle of the screen. Esc closes it with no answer."""
    BINDINGS = [Binding("escape", "cancel", "Cancel")]

    def action_cancel(self):
        self.dismiss(None)


class SaveDialog(Dialog):
    """Asks for the name; shows where the playlist will go. Answers (name, folder)."""

    def __init__(self, name, folder):
        super().__init__()
        self.initial, self.folder = name, folder

    def compose(self) -> ComposeResult:
        with Vertical(id="dialog"):
            yield Label("Playlist name")
            yield Input(self.initial, id="name")
            yield Label(self.where(self.initial), id="where", classes="hint")
            yield Label("Enter: save   Esc: cancel", classes="hint")

    def where(self, name):
        return f"Saves to /{self.folder}/{name.strip() or '<name>'}.m3u8"

    def on_mount(self):
        self.query_one("#name", Input).focus()

    def on_input_changed(self, event):
        self.query_one("#where", Label).update(Text(self.where(event.value)))

    def on_input_submitted(self, event):
        name = event.value.strip()
        if not name or "/" in name:
            self.notify("Give a name without /", severity="error")
            return
        self.dismiss((name, self.folder))


class OpenDialog(Dialog):
    """Lists saved playlists. Answers the chosen (folder, name)."""

    def __init__(self, playlists):
        super().__init__()
        self.playlists = playlists

    def compose(self) -> ComposeResult:
        with Vertical(id="dialog"):
            yield Label("Open a playlist")
            yield OptionList(*[Text(f"/{f}/{n}.m3u8") for f, n in self.playlists], id="pick")
            yield Label("Up/Down: choose   Enter: open   Esc: cancel", classes="hint")

    def on_mount(self):
        pick = self.query_one("#pick", OptionList)
        pick.highlighted = 0
        pick.focus()

    def on_option_list_option_selected(self, event):
        self.dismiss(self.playlists[event.option_index])


class Confirm(Dialog):
    """A yes/no question. Answers True or False (Esc is no)."""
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


# ---------------------------------------------------------------- the app

class PlaylistMaker(App):
    CSS = """
    #tree, #tracks { width: 1fr; border: round $accent; }
    Dialog { align: center middle; }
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
        self.chosen = set()     # the same tracks, for lookups
        self.cache = {}         # folder -> every track under it
        self.busy = set()       # ("ls", folder) while listing one level, ("all", folder) while ticking it
        self.dirty = False
        self.quit_armed = False
        self.opened = None      # (folder, name) of the saved playlist being edited, if any

    def compose(self) -> ComposeResult:
        with Horizontal():
            yield FolderTree(Text("/"), data=Entry("", True), id="tree")
            yield TrackList(id="tracks")
        yield Footer()

    def on_mount(self):
        tree = self.query_one(FolderTree)
        tree.border_title = f"{self.remote}  -  create-playlist {VERSION}"
        tree.focus()
        self.start_listing(tree.root)
        self.redraw()

    def in_dialog(self):
        return isinstance(self.screen, ModalScreen)

    def failed(self, title, err):
        self.notify(str(err), title=title, severity="error", timeout=10)

    # ---- drawing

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

    def redraw(self, keep=None):
        """Every label in the tree, and the selected tracks; keep: the row to highlight."""
        self.chosen = set(self.tracks)
        stack = [self.query_one(FolderTree).root]
        while stack:
            node = stack.pop()
            if node.data:
                node.set_label(self.label(node.data))
            stack.extend(node.children)

        view = self.query_one(TrackList)
        old = view.highlighted
        view.clear_options()
        view.add_options([Text.assemble(posixpath.basename(t), ("  " + posixpath.dirname(t), "dim"))
                          for t in self.tracks])
        if self.tracks:
            view.highlighted = min(keep if keep is not None else (old or 0), len(self.tracks) - 1)
        name = f"{self.opened[1]} - " if self.opened else ""
        view.border_title = f"Selected tracks - {name}{plural(len(self.tracks), 'track')}" + \
            ("  (not saved)" if self.dirty else "")
        view.border_subtitle = "Shift-Up/Down: move   Del: remove   s: sort"

    def changed(self, keep=None):
        self.dirty, self.quit_armed = True, False
        self.redraw(keep)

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
            folders, files = list_folder(self.remote, node.data.path)
        except Exception as err:
            self.call_from_thread(self.listing_failed, node, err)
            return
        self.call_from_thread(self.listed, node, folders, files)

    def listed(self, node, folders, files):
        e = node.data
        self.busy.discard(("ls", e.path))
        e.loaded = True
        for path in folders:
            node.add(self.label(Entry(path, True)), data=Entry(path, True))
        for path in files:
            node.add_leaf(self.label(Entry(path, False)), data=Entry(path, False))
        if not folders and not files:
            node.add_leaf(Text("(no folders or audio)", style="dim"))
        node.set_label(self.label(e))
        node.expand()

    def listing_failed(self, node, err):
        self.busy.discard(("ls", node.data.path))
        node.set_label(self.label(node.data))
        node.collapse()                                    # opening it again retries
        self.failed("rclone", err)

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
            self.redraw()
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
        self.redraw()
        self.failed("rclone", err)

    def tick_folder(self, path):
        """Adds the folder's missing tracks in file-name order; if all are in, removes them."""
        found = self.cache[path]
        if not found:
            self.redraw()
            self.notify(f"No audio under /{path}")
        elif all(t in self.chosen for t in found):
            gone = set(found)
            self.tracks = [t for t in self.tracks if t not in gone]
            self.changed()
        else:
            self.tracks += [t for t in found if t not in self.chosen]
            self.changed()

    # ---- selected-tracks keys

    def action_move(self, step):
        i = self.query_one(TrackList).highlighted
        if i is not None and 0 <= i + step < len(self.tracks):
            self.tracks[i], self.tracks[i + step] = self.tracks[i + step], self.tracks[i]
            self.changed(keep=i + step)

    def action_drop(self):
        i = self.query_one(TrackList).highlighted
        if i is not None and self.tracks:
            del self.tracks[i]
            self.changed(keep=i)

    def action_sort_tracks(self):
        self.tracks.sort(key=natural)
        self.changed()

    # ---- save

    def action_save(self):
        if self.in_dialog():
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
        self.push_screen(SaveDialog(self.default_name, folder),
                         lambda answer: answer and self.check_worker(*answer, tracks))

    @work(thread=True)
    def check_worker(self, name, folder, tracks):
        """Asks before replacing a playlist, unless it is the one opened for editing."""
        if self.opened != (folder, name) and exists(self.remote, f"{folder}/{name}.m3u8"):
            self.call_from_thread(self.push_screen, Confirm(f"/{folder}/{name}.m3u8 already exists. Replace it?"),
                                  lambda yes: yes and self.write_worker(name, folder, tracks))
        else:
            self.call_from_thread(self.write_worker, name, folder, tracks)

    @work(thread=True)
    def write_worker(self, name, folder, tracks):
        try:
            write_playlist(self.remote, folder, name, tracks)
        except Exception as err:
            self.call_from_thread(self.failed, "Not saved", err)
            return
        self.call_from_thread(self.saved, name, folder, tracks)

    def saved(self, name, folder, tracks):
        self.default_name, self.opened = name, (folder, name)
        self.dirty = tracks != self.tracks                 # changed while it was being written
        self.redraw()
        self.notify(f"Saved /{folder}/{name}.m3u8 ({plural(len(tracks), 'track')})")

    # ---- open, new, quit

    def unless_unsaved(self, then):
        """Runs then(), first asking to discard the current playlist if it isn't saved."""
        if self.in_dialog():
            return
        if self.dirty and self.tracks:
            self.push_screen(Confirm("The current playlist isn't saved. Discard it?"),
                             lambda yes: yes and then())
        else:
            then()

    def action_new_playlist(self):
        def new():
            self.tracks, self.opened, self.default_name, self.dirty = [], None, "", False
            self.redraw()
        self.unless_unsaved(new)

    def action_open_playlist(self):
        root = self.query_one(FolderTree).root
        if not root.data.loaded:
            self.notify("Still listing the top folder; try again in a moment.")
            return
        tops = [c.data.path for c in root.children if c.data and c.data.is_dir]

        def find():
            self.notify("Looking for playlists ...")
            self.find_worker(tops)
        self.unless_unsaved(find)

    @work(thread=True)
    def find_worker(self, tops):
        found = find_playlists(self.remote, tops)
        if not found:
            self.call_from_thread(self.notify, "No playlists found in any top-level folder.")
            return
        self.call_from_thread(self.push_screen, OpenDialog(found),
                              lambda pick: pick and self.read_worker(*pick))

    @work(thread=True)
    def read_worker(self, folder, name):
        try:
            tracks = read_playlist(self.remote, folder, name)
        except Exception as err:
            self.call_from_thread(self.failed, "Not opened", err)
            return
        self.call_from_thread(self.opened_playlist, folder, name, tracks)

    def opened_playlist(self, folder, name, tracks):
        self.tracks, self.opened, self.default_name, self.dirty = tracks, (folder, name), name, False
        self.redraw(keep=0)
        self.query_one(TrackList).focus()
        self.notify(f"Opened /{folder}/{name}.m3u8 ({plural(len(tracks), 'track')})")

    def action_quit(self):
        if self.dirty and self.tracks and not self.quit_armed:
            self.quit_armed = True
            self.notify("The playlist isn't saved. Press again to quit, or Ctrl-S to save.",
                        severity="warning")
            self.set_timer(4, lambda: setattr(self, "quit_armed", False))
            return
        self.exit()
