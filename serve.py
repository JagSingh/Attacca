"""Serves web/ on your Wi-Fi, to try changes on the iPhone: python3 serve.py [port]"""
import sys
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class Handler(SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")      # so every reload shows the latest files
        super().end_headers()


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
web = Path(__file__).resolve().parent / "web"
print(f"In Safari on the iPhone, open http://<this-computer's-address>:{port}")
ThreadingHTTPServer(("", port), partial(Handler, directory=web)).serve_forever()
