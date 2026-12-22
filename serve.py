# Serves the web app (web/) on your Wi-Fi for testing on the iPhone, with caching turned off so
# every reload picks up changes.
# Usage: python3 serve.py [port]    (from any folder)
import functools
import http.server
import pathlib
import sys


class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
web = pathlib.Path(__file__).resolve().parent / 'web'
handler = functools.partial(NoCache, directory=str(web))
print(f'Attacca on port {port}. On the iPhone, open http://<this-computer-ip>:{port}')
http.server.ThreadingHTTPServer(('', port), handler).serve_forever()
