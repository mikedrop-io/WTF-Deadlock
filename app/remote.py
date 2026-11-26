"""Local control channel for the Stream Deck plugin (and anything else on this PC).

GET  /state                  -> live timer state as JSON (from Remote.state() in app/ui/remote.js)
POST /action/<name>[?arg=x]  -> runs Remote.run(name, arg) in the app window

Listens on 127.0.0.1 only. Every request must carry the X-Deadlock-Trainer header, which a web page
can't add to a cross-site request without a CORS preflight we never approve, and the Host header must
be 127.0.0.1/localhost (blocks DNS rebinding), so websites can't drive the timer.
"""

import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlparse

from app.webserver import direct_host

PORT = 8770
HEADER = "X-Deadlock-Trainer"
ACTIONS = {"toggle", "reset", "nudge", "clear", "undo", "midboss", "rift", "rift_reset", "alerts", "voice", "view"}


class Handler(BaseHTTPRequestHandler):
    window = None   # set by start()

    def _send(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def _allowed(self):
        if self.headers.get(HEADER) != "1" or not direct_host(self.headers.get("Host")):
            self._send(403, {"error": f"missing {HEADER} header"})
            return False
        if self.window is None:
            self._send(503, {"error": "app window not ready"})
            return False
        return True

    def _js(self, code):
        result = self.window.evaluate_js(code)
        if result is None:
            raise RuntimeError("app UI not ready")
        return json.loads(result)

    def do_GET(self):
        if urlparse(self.path).path != "/state":
            return self._send(404, {"error": "not found"})
        if not self._allowed():
            return
        try:
            self._send(200, self._js('JSON.stringify(typeof Remote === "undefined" ? {ready: false} : Remote.state())'))
        except Exception as exc:
            self._send(503, {"error": str(exc)})

    def do_POST(self):
        url = urlparse(self.path)
        name = url.path.removeprefix("/action/")
        if not url.path.startswith("/action/") or name not in ACTIONS:
            return self._send(404, {"error": "unknown action"})
        if not self._allowed():
            return
        arg = parse_qs(url.query).get("arg", [None])[0]
        try:
            self._send(200, self._js(f"JSON.stringify(Remote.run({json.dumps(name)}, {json.dumps(arg)}))"))
        except Exception as exc:
            self._send(503, {"error": str(exc)})

    def log_message(self, *args):   # keep the console quiet; the plugin polls twice a second
        pass


_server = None
_lock = threading.Lock()


def start(window=None):
    """Serve the control channel in a background thread. Returns False if the port is taken.

    The Stream Deck is an optional add-on: this only runs once it's turned on in Match settings."""
    global _server
    with _lock:
        if window is not None:
            Handler.window = window
        if _server:
            return True
        try:
            _server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
        except OSError:
            print(f"Stream Deck control channel: port {PORT} is busy (is the app already open?)")
            return False
        threading.Thread(target=_server.serve_forever, name="remote", daemon=True).start()
        return True


def stop():
    global _server
    with _lock:
        if _server:
            _server.shutdown()
            _server.server_close()
            _server = None


def running():
    return _server is not None
