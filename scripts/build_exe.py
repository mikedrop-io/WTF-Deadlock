"""Build dist/WTFDeadlock.exe: one file players double-click, with Python and the game data inside.

    .venv\\Scripts\\python -m pip install -r requirements-dev.txt     (once)
    .venv\\Scripts\\python scripts\\build_exe.py

Upload the .exe to a GitHub Release. Players' own files live in %APPDATA%\\WTF Deadlock, not in
the .exe, so a new version keeps their settings.
"""

import shutil
import sys
from pathlib import Path

import PyInstaller.__main__

ROOT = Path(__file__).resolve().parent.parent
BUILD = ROOT / "build"

# What the app reads at runtime, placed in the .exe at the same paths as in the project.
FILES = [
    "app/ui",
    "data/game",
    "data/curated",
    "data/raw/deadlock-api/items.json",
    "data/raw/deadlock-api/heroes.json",
    "data/raw/deadlock-api/patches.json",
]


def main():
    shutil.rmtree(BUILD, ignore_errors=True)
    BUILD.mkdir()
    # Start through `app.main` as a module, so its files are found next to it inside the .exe.
    entry = BUILD / "WTFDeadlock.py"
    entry.write_text("from app.main import main\n\nmain()\n", encoding="utf-8")
    sep = ";" if sys.platform == "win32" else ":"
    datas = []
    for f in FILES:
        src = ROOT / f
        datas += ["--add-data", f"{src}{sep}{f if src.is_dir() else Path(f).parent.as_posix()}"]
    PyInstaller.__main__.run([
        str(entry),
        "--name", "WTFDeadlock",
        "--onefile",
        "--windowed",            # no console window
        "--noconfirm",
        "--paths", str(ROOT),
        "--distpath", str(ROOT / "dist"),
        "--workpath", str(BUILD / "work"),
        "--specpath", str(BUILD),
        # The natural voice engine (app/tts.py) needs its data files: espeak-ng and the phoneme tables.
        *[arg for pkg in ("kokoro_onnx", "espeakng_loader", "phonemizer", "language_tags")
          for arg in ("--collect-all", pkg)],
        *datas,
    ])
    print(f"\nBuilt {ROOT / 'dist' / 'WTFDeadlock.exe'}")


if __name__ == "__main__":
    main()
