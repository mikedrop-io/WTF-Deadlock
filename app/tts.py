"""Natural voice for the match reminders: Kokoro, a free open-source speech model that runs on this PC.

The model (about 115 MB) is downloaded once, when the player asks for it in Alert settings, into the
user folder. Every phrase is made once and kept in cache/tts/, so repeated reminders play instantly.
Without the model the reminders keep the Windows voice.
"""

import base64
import hashlib
import io
import threading
import traceback
import urllib.request
import wave

from app import data

BASE = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/"
FILES = {"kokoro-v1.0.int8.onnx": 92_361_271, "voices-v1.0.bin": 28_214_398}
FOLDER = data.USER / "voices" / "kokoro"
CACHE = data.USER / "cache" / "tts"

# English voices that read the reminders well, best first (a = American, b = British; f/m = female/male).
VOICES = [
    ("af_heart", "Heart (US, female)"), ("af_bella", "Bella (US, female)"), ("af_nicole", "Nicole (US, female)"),
    ("am_michael", "Michael (US, male)"), ("am_fenrir", "Fenrir (US, male)"), ("am_puck", "Puck (US, male)"),
    ("bf_emma", "Emma (UK, female)"), ("bm_george", "George (UK, male)"), ("bm_fable", "Fable (UK, male)"),
]
DEFAULT_VOICE = "af_heart"

_lock = threading.Lock()
_model = None
_download = {"running": False, "done": 0, "total": sum(FILES.values()), "error": None}


def installed():
    return all((FOLDER / name).is_file() and (FOLDER / name).stat().st_size == size for name, size in FILES.items())


def engine_available():
    try:
        import kokoro_onnx  # noqa: F401
        return True
    except ImportError:
        return False


def status():
    if _model is None and installed() and engine_available():   # load it now so the first reminder isn't late
        threading.Thread(target=_kokoro, daemon=True).start()
    return {"engine": engine_available(), "installed": installed(), "voices": VOICES,
            "default_voice": DEFAULT_VOICE, "download": dict(_download)}


def _fetch():
    try:
        FOLDER.mkdir(parents=True, exist_ok=True)
        done = 0
        for name, size in FILES.items():
            path = FOLDER / name
            if path.is_file() and path.stat().st_size == size:
                done += size
                _download["done"] = done
                continue
            part = path.with_suffix(path.suffix + ".part")
            req = urllib.request.Request(BASE + name, headers={"User-Agent": "wtf-deadlock/0.1"})
            with urllib.request.urlopen(req, timeout=30) as resp, part.open("wb") as out:
                while chunk := resp.read(1 << 16):
                    out.write(chunk)
                    done += len(chunk)
                    _download["done"] = done
            if part.stat().st_size != size:
                part.unlink(missing_ok=True)
                raise OSError(f"{name} didn't download completely")
            part.replace(path)
    except Exception as exc:
        traceback.print_exc()
        _download["error"] = f"Couldn't download the voice ({type(exc).__name__})."
    finally:
        _download["running"] = False


def start_download():
    """Fetch the model in the background; poll status() for progress."""
    with _lock:
        if _download["running"] or installed():
            return status()
        _download.update(running=True, done=0, error=None)
        threading.Thread(target=_fetch, daemon=True).start()
    return status()


def _kokoro():
    global _model
    with _lock:
        if _model is None:
            from kokoro_onnx import Kokoro
            _model = Kokoro(str(FOLDER / "kokoro-v1.0.int8.onnx"), str(FOLDER / "voices-v1.0.bin"))
        return _model


def _wav(samples, rate):
    import numpy as np
    pcm = (np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    return buf.getvalue()


def say(text, voice=DEFAULT_VOICE, speed=1.0):
    """The phrase as a playable data: URL (made once, then read from the cache), or None without the model."""
    if not installed() or not engine_available():
        return None
    voice = voice if voice in dict(VOICES) else DEFAULT_VOICE
    speed = min(max(float(speed or 1.0), 0.6), 1.6)
    key = hashlib.sha1(f"{voice}|{speed:.2f}|{text}".encode()).hexdigest()
    path = CACHE / f"{key}.wav"
    if not path.is_file():
        samples, rate = _kokoro().create(text, voice=voice, speed=speed, lang="en-us" if voice[0] == "a" else "en-gb")
        CACHE.mkdir(parents=True, exist_ok=True)
        path.write_bytes(_wav(samples, rate))
    return "data:audio/wav;base64," + base64.b64encode(path.read_bytes()).decode()
