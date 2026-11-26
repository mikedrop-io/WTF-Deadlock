"""The keys you press in Deadlock, for showing combos with your own keys.

Starts from the game's default keyboard binds and applies any you changed in the game's settings
(game/citadel/cfg/user_keys_0_slot0.vcfg only lists the keys you rebound). Read-only.
"""

import re

from app import live

# Combo step -> default key. Steps are what data/curated/combos.json uses.
DEFAULTS = {
    "1": "1", "2": "2", "3": "3", "4": "4",
    "item1": "Z", "item2": "X", "item3": "C", "item4": "V",
    "shoot": "M1", "alt_fire": "M2", "reload": "R",
    "melee": "Q", "heavy_melee": "Hold Q", "parry": "F",
    "dash": "Shift", "jump": "Space", "crouch": "Ctrl", "slide": "Ctrl", "mantle": "Space",
}
# The game's command for a step, to pick up a key you rebound.
COMMANDS = {
    "+in_ability1": "1", "+in_ability2": "2", "+in_ability3": "3", "+in_ability4": "4",
    "+in_item1": "item1", "+in_item2": "item2", "+in_item3": "item3", "+in_item4": "item4",
    "+attack": "shoot", "+attack2": "alt_fire", "+reload": "reload", "+in_weapon1": "melee",
    "+in_parry": "parry", "+jump": "jump", "+duck": "crouch",
}
NAMES = {"MOUSE1": "M1", "MOUSE2": "M2", "MOUSE3": "M3", "MOUSE4": "M4", "MOUSE5": "M5",
         "SHIFT": "Shift", "LSHIFT": "Shift", "RSHIFT": "Shift", "CTRL": "Ctrl", "LCTRL": "Ctrl",
         "RCTRL": "Ctrl", "ALT": "Alt", "LALT": "Alt", "SPACE": "Space", "TAB": "Tab",
         "MWHEELUP": "Wheel up", "MWHEELDOWN": "Wheel down"}


def _label(key):
    return NAMES.get(key.upper(), key.upper() if len(key) == 1 else key.title())


def keys():
    """{step: key label} with your rebinds applied."""
    out = dict(DEFAULTS)
    game = live.find_game_folder()
    path = game / "game" / "citadel" / "cfg" / "user_keys_0_slot0.vcfg" if game else None
    try:
        text = path.read_text(encoding="utf-8", errors="replace") if path else ""
    except OSError:
        text = ""
    for key, cmd in re.findall(r'^\s*"([^"]+)"\s+"([^"]*)"', text, re.M):
        step = COMMANDS.get(cmd.strip())
        if step and key.upper() not in ("CONFIG", "BINDINGS"):
            out[step] = _label(key)
            if step == "melee":
                out["heavy_melee"] = "Hold " + out["melee"]
            if step == "crouch":
                out["slide"] = out["crouch"]
            if step == "jump":
                out["mantle"] = out["jump"]
    return out
