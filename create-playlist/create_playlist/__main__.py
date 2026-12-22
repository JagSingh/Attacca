"""create-playlist ["Playlist name"] [remote:]      (--version prints the version)

The remote defaults to $ATTACCA_REMOTE, or icloud:. The name is asked for when saving.
Keys are listed in ui.py and README.md.
"""
import os
import shutil
import sys

from . import VERSION

try:
    from .ui import PlaylistMaker
except ImportError:
    sys.exit("Textual is not installed. Set up the venv: see create-playlist/README.md")


def main():
    args = sys.argv[1:]
    if args == ["--version"]:
        print(f"create-playlist {VERSION}")
        return
    name = args[0] if args else ""
    remote = args[1] if len(args) > 1 else os.environ.get("ATTACCA_REMOTE", "icloud:")
    if "/" in name:
        sys.exit("The playlist name cannot contain /")
    if not shutil.which("rclone"):
        sys.exit("rclone is not installed")
    PlaylistMaker(remote, name).run()


if __name__ == "__main__":
    main()
