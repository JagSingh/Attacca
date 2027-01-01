#!/usr/bin/env python3
"""A stand-in for rclone, for the tests: the remote "icloud:" is the folder in $FAKE_REMOTE.
Handles only what create-playlist uses: listremotes, lsjson [-R --files-only], lsf [--files-only],
cat, rcat. If $FAKE_PASSWORD is set, its config is encrypted with that password."""
import json
import os
import sys

args = [a for a in sys.argv[1:] if a not in ("--ask-password=false", "--no-modtime", "--no-mimetype")]
command, target = args[0], args[-1]


def fail(message):
    print(f"ERROR : {message}", file=sys.stderr)
    sys.exit(3)


if "--ask-password=false" not in sys.argv:
    fail("create-playlist must never let rclone ask for the password")
password, given = os.environ.get("FAKE_PASSWORD"), os.environ.get("RCLONE_CONFIG_PASS")
if password and given != password:      # the real rclone's messages
    fail("Failed to load config file: " + (
        "using RCLONE_CONFIG_PASS env password, unable to decrypt configuration" if given else
        "unable to decrypt configuration and not allowed to ask for password - "
        "set RCLONE_CONFIG_PASS to your configuration password"))
if command == "listremotes":
    print("icloud:")
    sys.exit()

path = os.path.join(os.environ["FAKE_REMOTE"], target.split(":", 1)[1])
if command == "lsjson":
    if not os.path.isdir(path):
        fail("directory not found")
    out = []
    for folder, dirs, files in os.walk(path):
        rel = os.path.relpath(folder, path)
        rel = "" if rel == "." else rel + "/"
        if "--files-only" not in args:
            out += [{"Path": rel + d, "Name": d, "IsDir": True} for d in dirs]
        out += [{"Path": rel + f, "Name": f, "IsDir": False} for f in files]
        if "-R" not in args:
            break
    print(json.dumps(out))
elif command == "lsf" and "--files-only" in args:
    if not os.path.isdir(path):
        fail("directory not found")
    print("\n".join(sorted(f for f in os.listdir(path) if os.path.isfile(os.path.join(path, f)))))
elif command == "lsf":
    if not os.path.isfile(path):
        fail("object not found")
    print(os.path.basename(path))
elif command == "cat":
    if not os.path.isfile(path):
        fail("object not found")
    sys.stdout.write(open(path, encoding="utf-8").read())
elif command == "rcat":
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as f:
        f.write(sys.stdin.read())
else:
    fail(f"fake rclone does not handle {command}")
