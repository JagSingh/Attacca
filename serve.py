# Serves Attacca on your Wi-Fi for testing on the iPhone, with caching turned off so every
# reload picks up changes.
# Usage, from this folder: python3 serve.py [port]
import http.server
import sys


class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()


port = int(sys.argv[1]) if len(sys.argv) > 1 else 8000
print(f'Attacca on port {port}. On the iPhone, open http://<this-computer-ip>:{port}')
http.server.ThreadingHTTPServer(('', port), NoCache).serve_forever()
