"""Build (and optionally install) the WTF Deadlock Stream Deck plugin.

    python streamdeck/build.py            # build into streamdeck/com.deadlocktrainer.remote.sdPlugin
    python streamdeck/build.py --install  # build, copy into Stream Deck's plugin folder, restart Stream Deck
    python streamdeck/build.py --open-installer  # build and open the .streamDeckPlugin installer (adds the page too)

Writes manifest.json, key/list icons and the premade two-page "WTF Deadlock" profile for a 15-key Stream Deck
(MK.2 / original, 5x3), then bundles src/ with esbuild (npm install first).
"""

import base64
import json
import os
import shutil
import subprocess
import sys
import time
import uuid
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
UUID = "com.deadlocktrainer.remote"
PLUGIN = HERE / f"{UUID}.sdPlugin"
PROFILE_NAME = "WTF Deadlock"
DEVICE_MODEL = "20GBA9901"   # Stream Deck MK.2 (15 keys); profiles are tied to a device model
VERSION = "0.2.0.0"
ROOT = HERE.parent
ASSETS = HERE / "assets"

# The timer keys: kind, list name, tooltip, picture (from app/ui/img/map, or None for one drawn in keys.js)
ACTIONS = [
    ("small", "Small camp", "Press when you clear a small camp; counts down its respawn. Press again to reset.", "camp_small"),
    ("medium", "Medium camp", "Press when you clear a medium camp; counts down its respawn. Press again to reset.", "camp_medium"),
    ("large", "Large camp", "Press when you clear a large camp; counts down its respawn. Press again to reset.", "camp_large"),
    ("midboss", "Mid Boss", "Press when the Mid Boss dies; counts down its respawn. Press again to reset.", "rejuvenator"),
    ("rift", "Unstable Rift", "Press when you see an Unstable Rift; counts down to the next one. Press again to reset.", None),
]
TIMER_ROW = 1   # the timers sit on the middle row of page 2


def icon_svg(text, size, bg="#15120f", fg="#dd6638"):
    font = size * (0.42 if len(text) <= 2 else 0.3 if len(text) <= 3 else 0.24)
    return (f'<svg xmlns="http://www.w3.org/2000/svg" width="{size}" height="{size}" viewBox="0 0 {size} {size}">'
            f'<rect width="{size}" height="{size}" rx="{size * 0.18:.1f}" fill="{bg}"/>'
            f'<text x="50%" y="50%" dy="{font * 0.35:.1f}" text-anchor="middle" font-family="Segoe UI, Arial" '
            f'font-weight="800" font-size="{font:.1f}" fill="{fg}">{text}</text></svg>')


def write_icons():
    imgs = PLUGIN / "imgs"
    for sub in ("actions", "keys"):          # start clean so old keys don't linger
        shutil.rmtree(imgs / sub, ignore_errors=True)
        (imgs / sub).mkdir(parents=True)
    (imgs / "plugin").mkdir(parents=True, exist_ok=True)
    (imgs / "plugin" / "icon.svg").write_text(icon_svg("WTF", 288), encoding="utf-8")
    (imgs / "plugin" / "category.svg").write_text(icon_svg("WTF", 28, bg="none", fg="#ffffff"), encoding="utf-8")
    for kind, _, _, picture in ACTIONS:
        if picture:
            shutil.copy2(ROOT / "app" / "ui" / "img" / "map" / f"{picture}.png", imgs / "keys" / f"{picture}.png")
            shutil.copy2(ROOT / "app" / "ui" / "img" / "map" / f"{picture}.png", imgs / "actions" / f"{kind}.png")
        else:
            (imgs / "actions" / f"{kind}.svg").write_text(icon_svg("R", 40, bg="none", fg="#a77bff"), encoding="utf-8")


def write_manifest():
    manifest = {
        "Name": "WTF Deadlock",
        "Version": VERSION,
        "Author": "WTF Deadlock",
        "Description": "Match timer keys for the WTF Deadlock app: camps, the Mid Boss and the Unstable Rift, each with its own picture and countdown.",
        "Category": "WTF Deadlock",
        "CategoryIcon": "imgs/plugin/category",
        "Icon": "imgs/plugin/icon",
        "CodePath": "bin/plugin.js",
        "Nodejs": {"Version": "20"},
        "SDKVersion": 2,
        "Software": {"MinimumVersion": "6.5"},
        "OS": [{"Platform": "windows", "MinimumVersion": "10"}],
        "UUID": UUID,
        "ApplicationsToMonitor": {"windows": ["deadlock.exe"]},
        "Profiles": [{"Name": PROFILE_NAME, "DeviceType": 0, "ReadOnly": False, "DontAutoSwitchWhenInstalled": True}],
        "Actions": [{
            "UUID": f"{UUID}.{kind}",
            "Name": name,
            "Tooltip": tip,
            "Icon": f"imgs/actions/{kind}",
            "Controllers": ["Keypad"],
            "SupportedInMultiActions": False,
            "States": [{"Image": f"imgs/actions/{kind}", "ShowTitle": False}],
        } for kind, name, tip, _ in ACTIONS],
    }
    (PLUGIN / "manifest.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")


def page_folder_name(page_id):
    """Stream Deck names page folders with base32 of the uuid's bytes, plus 'Z'. Its alphabet is
    0-9 A-T V W (no U), so plain base32hex's U and V become V and W. Checked against profiles it made."""
    return base64.b32hexencode(page_id.bytes).decode().rstrip("=").translate(str.maketrans("UV", "VW")) + "Z"


def write_profile():
    """Two pages. Page 1: one Deadlock key in the middle, a Stream Deck folder that opens page 2.
    Page 2 (the folder): Stream Deck's own Back key top-left, the timer keys across the middle row."""
    profile_id, page_id, folder_id = uuid.uuid4(), uuid.uuid4(), uuid.uuid4()
    root = f"{str(profile_id).upper()}.sdProfile"
    page = f"{root}/Profiles/{page_folder_name(page_id)}"
    folder = f"{root}/Profiles/{page_folder_name(folder_id)}"
    top = {
        "Device": {"Model": DEVICE_MODEL, "UUID": ""},
        "InstalledByPluginUUID": UUID,
        "Name": PROFILE_NAME,
        "Pages": {"Current": str(page_id), "Pages": [str(page_id)]},
        "PreconfiguredName": PROFILE_NAME,
        "Version": "2.0",
    }
    image = page_folder_name(uuid.uuid4()) + ".png"
    start = {"2,1": {"ActionID": str(uuid.uuid4()), "LinkedTitle": False, "Name": "Create Folder",
                     "Plugin": {"Name": "Create Folder", "UUID": "com.elgato.streamdeck.profile.openchild", "Version": "1.0"},
                     "Settings": {"ProfileUUID": str(folder_id)}, "State": 0,
                     "States": [{"Image": f"Images/{image}", "ShowTitle": False}],
                     "UUID": "com.elgato.streamdeck.profile.openchild"}}
    timers = {"0,0": {"ActionID": str(uuid.uuid4()), "LinkedTitle": True, "Name": "Parent Folder",
                      "Plugin": {"Name": "Open Parent Folder", "UUID": "com.elgato.streamdeck.profile.backtoparent", "Version": "1.0"},
                      "Settings": {}, "State": 0, "States": [{}], "UUID": "com.elgato.streamdeck.profile.backtoparent"}}
    for col, (kind, name, _, _) in enumerate(ACTIONS):
        timers[f"{col},{TIMER_ROW}"] = {"ActionID": str(uuid.uuid4()), "LinkedTitle": False, "Name": name, "Settings": {}, "State": 0,
                                        "States": [{"Image": "", "ShowTitle": False}], "UUID": f"{UUID}.{kind}"}
    page_manifest = lambda actions: json.dumps({"Controllers": [{"Actions": actions, "Type": "Keypad"}], "Icon": "", "Name": ""})
    # Same entry order as Elgato's own profiles. Stream Deck finds pages through the folder entries,
    # so every folder needs its own entry ("no pages in umbrella" otherwise).
    with zipfile.ZipFile(PLUGIN / f"{PROFILE_NAME}.streamDeckProfile", "w", zipfile.ZIP_DEFLATED) as z:
        z.writestr(f"{root}/", "")
        z.writestr(f"{root}/manifest.json", json.dumps(top))
        z.writestr(f"{root}/Profiles/", "")
        z.writestr(f"{page}/", "")
        z.writestr(f"{page}/Images/", "")
        z.write(ASSETS / "deadlock-key.png", f"{page}/Images/{image}")
        z.writestr(f"{page}/manifest.json", page_manifest(start))
        z.writestr(f"{folder}/", "")
        z.writestr(f"{folder}/Images/", "")
        z.writestr(f"{folder}/manifest.json", page_manifest(timers))


def bundle():
    npm = "npm.cmd" if os.name == "nt" else "npm"
    if not (HERE / "node_modules").exists():
        subprocess.run([npm, "install", "--no-audit", "--no-fund"], cwd=HERE, check=True)
    subprocess.run([npm, "run", "bundle"], cwd=HERE, check=True)


def install():
    target = Path(os.environ["APPDATA"]) / "Elgato" / "StreamDeck" / "Plugins" / PLUGIN.name
    subprocess.run(["taskkill", "/IM", "StreamDeck.exe", "/F"], capture_output=True)
    time.sleep(2)
    if target.exists():
        shutil.rmtree(target)
    shutil.copytree(PLUGIN, target, ignore=shutil.ignore_patterns("logs"))
    exe = Path(os.environ.get("ProgramFiles", r"C:\Program Files")) / "Elgato" / "StreamDeck" / "StreamDeck.exe"
    subprocess.Popen([str(exe)], creationflags=getattr(subprocess, "DETACHED_PROCESS", 0))
    print(f"installed to {target} and restarted Stream Deck")


def package():
    """Make the double-click installer. Installing this way also adds the premade WTF Deadlock page."""
    dist = HERE / "dist"
    dist.mkdir(exist_ok=True)
    out = dist / f"{UUID}.streamDeckPlugin"
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for f in PLUGIN.rglob("*"):
            if f.is_file() and "logs" not in f.relative_to(PLUGIN).parts:
                z.write(f, f"{PLUGIN.name}/{f.relative_to(PLUGIN).as_posix()}")
    print(f"installer: {out}")
    return out


def main():
    PLUGIN.mkdir(exist_ok=True)
    write_icons()
    write_manifest()
    write_profile()
    bundle()
    print(f"built {PLUGIN.name}")
    installer = package()
    if "--install" in sys.argv:
        install()
    if "--open-installer" in sys.argv:
        os.startfile(installer)   # Stream Deck shows its install prompt


if __name__ == "__main__":
    main()
