"""Serve the UI in a normal browser for testing: python -m app.devserver  ->  http://127.0.0.1:8765

Same screens as the desktop window; POST /api/<name> calls the same Api methods.
Binds to 127.0.0.1 only, no key. Phones use the app's own server (see app/webserver.py).
"""

from app import webserver
from app.main import Api

PORT = 8765


def main():
    print(f"WTF Deadlock UI at http://127.0.0.1:{PORT}")
    webserver.serve(Api(), "127.0.0.1", PORT)


if __name__ == "__main__":
    main()
