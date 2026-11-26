"""Serve the app's screens over HTTP: for phones on the home network (and Tailscale), and for testing.

Static files come from app/ui; POST /api/<name> calls the same Api methods the desktop window uses.
With a key, every request must carry it, either once as ?key=... (which sets a cookie) or via that
cookie, so other devices on the network can't open the app without the QR code link.

Websites open in a browser can't use the server either: the Host header must be an IP address or
localhost (blocks DNS rebinding), and API calls must be sent as JSON, which a cross-site page can't
do without a CORS preflight we never approve.
"""

import hmac
import ipaddress
import json
import socket
import threading
import traceback
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse, urlsplit

UI_DIR = Path(__file__).resolve().parent / "ui"
COOKIE = "dt_key"
MAX_BODY = 1_000_000   # API calls are small; refuse anything bigger
LOCKED_PAGE = b"""<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width">
<body style="background:#14110f;color:#ece4d8;font:16px system-ui;padding:24px">
<h2>WTF Deadlock</h2><p>Open this page from the QR code in the WTF Deadlock app on your PC
(sidebar &rarr; <b>Open on phone</b>).</p></body>"""


def direct_host(host):
    """True if the Host header names an IP address or localhost, not a domain name."""
    try:
        name = urlsplit(f"//{host or ''}").hostname or ""
    except ValueError:
        return False
    if name == "localhost":
        return True
    try:
        ipaddress.ip_address(name)
        return True
    except ValueError:
        return False


class Handler(SimpleHTTPRequestHandler):
    api = None
    key = None   # None = no key needed (local testing)

    def _authorized(self):
        if not direct_host(self.headers.get("Host")):
            return False
        if self.key is None:
            return True
        given = parse_qs(urlparse(self.path).query).get("key", [None])[0]
        if given and hmac.compare_digest(given, self.key):
            self._set_cookie = True
            return True
        cookies = dict(c.strip().split("=", 1) for c in (self.headers.get("Cookie") or "").split(";") if "=" in c)
        return hmac.compare_digest(cookies.get(COOKIE, ""), self.key)

    def _locked(self):
        self.send_response(401)
        self.send_header("Content-Type", "text/html; charset=utf-8")
        self.send_header("Content-Length", str(len(LOCKED_PAGE)))
        self.end_headers()
        self.wfile.write(LOCKED_PAGE)

    def do_GET(self):
        if not self._authorized():
            return self._locked()
        super().do_GET()

    def do_POST(self):
        if not self._authorized():
            return self._locked()
        name = urlparse(self.path).path.removeprefix("/api/")
        method = getattr(self.api, name, None)
        if not self.path.startswith("/api/") or name.startswith("_") or not callable(method):
            self.send_error(404)
            return
        if not (self.headers.get("Content-Type") or "").startswith("application/json"):
            self.send_error(415)
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = -1
        if not 0 <= length <= MAX_BODY:
            self.send_error(413)
            return
        try:
            args = json.loads(self.rfile.read(length) or b"[]")
            if not isinstance(args, list):
                raise ValueError("arguments must be a JSON list")
        except ValueError:
            self.send_error(400)
            return
        try:
            body = json.dumps(method(*args)).encode()
        except Exception:   # a bad call (wrong arguments, say): answer with an error instead of dropping the connection
            traceback.print_exc()
            self.send_error(500)
            return
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        if getattr(self, "_set_cookie", False):
            self.send_header("Set-Cookie", f"{COOKIE}={self.key}; Path=/; Max-Age=31536000; SameSite=Strict; HttpOnly")
        super().end_headers()

    def log_message(self, *args):
        pass


def serve(api, host, port, key=None, background=False):
    handler = type("BoundHandler", (Handler,), {"api": api, "key": key})
    try:
        server = ThreadingHTTPServer((host, port), partial(handler, directory=str(UI_DIR)))
    except OSError as exc:
        print(f"web server: can't listen on {host}:{port} ({exc})")
        return None
    if background:
        threading.Thread(target=server.serve_forever, name=f"web-{port}", daemon=True).start()
    else:
        server.serve_forever()
    return server


def local_addresses():
    """This PC's addresses a phone could use: home network (192.168.x / 10.x) and Tailscale (100.x)."""
    found = set()
    try:
        found.update(ip for *_, (ip, *_) in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET))
    except OSError:
        pass
    try:   # the address used for the default route, in case the hostname lookup misses it
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.168.0.1", 9))
            found.add(s.getsockname()[0])
    except OSError:
        pass
    home = sorted(ip for ip in found if ipaddress.ip_address(ip).is_private and not ip.startswith(("127.", "169.254.")))
    tailscale = sorted(ip for ip in found if ipaddress.ip_address(ip) in ipaddress.ip_network("100.64.0.0/10"))
    return {"home": home, "tailscale": tailscale}
