#!/usr/bin/env python3
"""Pornește aplicația pe calculatorul tău: python3 porneste.py"""
import functools
import os
import sys
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8080


class Handler(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript"}

    def end_headers(self):
        # Permit folosirea mai multor nuclee ale procesorului (SharedArrayBuffer).
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *args):
        pass


here = os.path.dirname(os.path.abspath(__file__))
server = ThreadingHTTPServer(("127.0.0.1", PORT), functools.partial(Handler, directory=here))
url = f"http://localhost:{PORT}"
print(f"Aplicația rulează la {url}  (Ctrl+C ca să o oprești)")
webbrowser.open(url)
try:
    server.serve_forever()
except KeyboardInterrupt:
    pass
