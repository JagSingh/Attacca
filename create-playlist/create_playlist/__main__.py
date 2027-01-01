"""create-playlist ["Playlist name"] [remote:]      (--version prints the version)

The remote defaults to $ATTACCA_REMOTE, or icloud:. The name is asked for when saving.
If rclone's config is encrypted, its password is asked for once, at the start.
Keys are listed in ui.py and README.md.
"""
import os
import shutil
import sys
from getpass import getpass

from . import VERSION, library

try:
    from .ui import PlaylistMaker
except ImportError:
    sys.exit("Textual is not installed. Set up the venv: see create-playlist/README.md")


def ask_password(again):
    return getpass("Wrong password, try again: " if again else "rclone config password: ")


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
    # Before the full-screen view opens, which would hide the question
    try:
        if not library.unlock(ask_password):
            sys.exit("Wrong password. rclone's config is still locked")
    except (KeyboardInterrupt, EOFError):
        sys.exit("\nCancelled")
    PlaylistMaker(remote, name).run()


if __name__ == "__main__":
    main()
