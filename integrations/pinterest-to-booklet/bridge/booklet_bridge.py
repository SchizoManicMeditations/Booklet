#!/usr/bin/env python3
"""Booklet bridge: Firefox native-messaging host for "Pinterest → Booklet moodboard".

1. Downloads the image, trying the full-resolution candidates the extension sends, in order.
2. Writes it into Booklet Builder's inbox (`~/.config/booklet-builder/inbox/`), then a sidecar
   `<id>.json` with the title, pin page and alt text. The sidecar is written last: it marks the
   entry complete.
3. The running app watches the inbox and imports each entry into the moodboard of the booklet
   that is open. With no booklet open, entries wait until one is. If the app isn't running, the
   bridge starts it (the launcher path is set by install.sh).

Also usable from a terminal for testing:  booklet_bridge.py --send <image-url> [title]
"""

from __future__ import annotations

import json
import os
import re
import struct
import subprocess
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

MAX_BYTES = 60 * 1024 * 1024  # the app refuses larger images
USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64; rv:128.0) Gecko/20100101 Firefox/128.0"
HOME = Path.home()
HERE = Path(__file__).resolve().parent
WAIT_FOR_IMPORT = 4.0  # seconds to wait for the app to take the entry, to report what happened


# --------------------------------------------------------------------------- locations

def inbox_dir() -> Path:
    """Booklet Builder's userData/inbox (Electron puts userData in $XDG_CONFIG_HOME on Linux)."""
    xdg = Path(os.environ.get("XDG_CONFIG_HOME") or HOME / ".config")
    return xdg / "booklet-builder" / "inbox"


def launcher() -> str | None:
    if os.environ.get("BOOKLET_BIN"):
        return os.environ["BOOKLET_BIN"]
    try:
        path = json.loads((HERE / "config.json").read_text()).get("launcher")
    except (OSError, ValueError):
        return None
    return path if path and Path(path).is_file() else None


# --------------------------------------------------------------------------- download

EXT_BY_TYPE = {
    "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif",
    "image/avif": "avif", "image/bmp": "bmp",
}


def download(urls: list[str], referer: str) -> tuple[bytes, str, str]:
    """Bytes, extension and URL of the first candidate that is an image the app can read."""
    errors = []
    for url in urls:
        if urllib.parse.urlparse(url).scheme not in ("http", "https"):
            errors.append(f"{url}: not http(s)")
            continue
        req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT, "Referer": referer, "Accept": "image/*"})
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                ctype = resp.headers.get_content_type()
                if ctype not in EXT_BY_TYPE:
                    errors.append(f"{url}: {ctype}")
                    continue
                data = resp.read(MAX_BYTES + 1)
        except Exception as e:  # noqa: BLE001 - every failure just moves to the next candidate
            errors.append(f"{url}: {e}")
            continue
        if len(data) > MAX_BYTES:
            errors.append(f"{url}: larger than {MAX_BYTES >> 20} MiB")
            continue
        return data, EXT_BY_TYPE[ctype], url
    raise RuntimeError("no image could be downloaded:\n" + "\n".join(errors[-4:]))


def slug(title: str, url: str) -> str:
    stem = Path(urllib.parse.urlparse(url).path).stem or "pin"
    words = re.sub(r"[^A-Za-z0-9]+", "-", title).strip("-").lower()[:40].strip("-")
    return re.sub(r"[^A-Za-z0-9_-]+", "", f"{words}-{stem[:12]}" if words else stem[:24]) or "pin"


def write_atomic(path: Path, data: bytes) -> None:
    tmp = path.with_name("." + path.name + ".part")  # dot-names are ignored by the app
    tmp.write_bytes(data)
    tmp.replace(path)


def enqueue(data: bytes, ext: str, url: str, req: dict) -> Path:
    folder = inbox_dir()
    folder.mkdir(parents=True, exist_ok=True)
    entry_id = f"{int(time.time() * 1000)}-{slug(req.get('title') or '', url)}"
    image = folder / f"{entry_id}.{ext}"
    write_atomic(image, data)
    meta = {
        "file": image.name,
        "title": (req.get("title") or "").strip()[:200],
        "url": url,
        "page": req.get("page") or req.get("referer") or "",
        "site": "pinterest" if "pinimg.com" in url or "pinterest." in (req.get("page") or "") else "",
        "alt": (req.get("alt") or "").strip()[:2000],
        "receivedAt": int(time.time() * 1000),
    }
    sidecar = folder / f"{entry_id}.json"
    write_atomic(sidecar, json.dumps(meta, indent=2).encode())
    return sidecar


# --------------------------------------------------------------------------- the app

def app_status() -> dict | None:
    """The running app's .app.json, or None when it isn't running."""
    try:
        st = json.loads((inbox_dir() / ".app.json").read_text())
        pid = int(st["pid"])
        exe = os.readlink(f"/proc/{pid}/exe")
    except (OSError, ValueError, KeyError):
        return None
    # the pid could have been reused by another program since the app last ran
    return st if os.path.realpath(st.get("exe") or "") == os.path.realpath(exe) else None


def launch() -> bool:
    exe = launcher()
    if not exe:
        return False
    log = open(inbox_dir() / ".launch.log", "ab")  # noqa: SIM115 - handed to the child
    subprocess.Popen([exe], stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True, cwd=str(Path(exe).parent))
    return True


# --------------------------------------------------------------------------- request handling

def handle(req: dict) -> dict:
    if req.get("action") == "ping":
        return {"ok": True, "inbox": str(inbox_dir()), "app": app_status()}
    urls = [u for u in req.get("urls") or [] if isinstance(u, str)]
    if not urls:
        return {"ok": False, "error": "no image URL"}
    data, ext, url = download(urls, req.get("referer") or "https://www.pinterest.com/")
    sidecar = enqueue(data, ext, url, req)

    st = app_status()
    if st is None:
        if launch():
            return {"ok": True, "via": "launch", "short": "✓ Opening Booklet",
                    "message": "Starting Booklet Builder. Open a booklet and the image goes onto its moodboard."}
        return {"ok": True, "via": "queued", "short": "✓ Queued",
                "message": "Booklet Builder isn't running. The image goes onto the moodboard when you open a booklet."}
    if not st.get("project"):
        return {"ok": True, "via": "queued", "short": "✓ Queued",
                "message": "No booklet is open. The image goes onto the moodboard when you open one."}
    name = st.get("name") or Path(st["project"]).name
    deadline = time.monotonic() + WAIT_FOR_IMPORT
    result = sidecar.with_name(f".{sidecar.stem}.result.json")
    while time.monotonic() < deadline:
        # the app claims the entry (sidecar renamed away), imports it, then writes the result
        try:
            r = json.loads(result.read_text())
            result.unlink(missing_ok=True)
        except (OSError, ValueError):
            time.sleep(0.15)
            continue
        if r.get("status") == "failed":
            return {"ok": False, "error": f"Booklet Builder could not import it: {r.get('message')}"}
        short = "✓ Already on board" if r.get("status") == "duplicate" else "✓ Added"
        return {"ok": True, "via": "app", "status": r.get("status"), "short": short, "message": r.get("message") or ""}
    if not sidecar.exists():
        return {"ok": True, "via": "app", "short": "✓ Sent", "message": f"Booklet Builder is importing it into {name}."}
    return {"ok": True, "via": "queued", "short": "✓ Queued", "message": f"Waiting in the inbox for {name}."}


def read_message():
    raw = sys.stdin.buffer.read(4)
    if len(raw) < 4:
        return None
    (n,) = struct.unpack("<I", raw)
    return json.loads(sys.stdin.buffer.read(n))


def write_message(msg: dict) -> None:
    data = json.dumps(msg).encode()
    sys.stdout.buffer.write(struct.pack("<I", len(data)) + data)
    sys.stdout.buffer.flush()


def main() -> None:
    if len(sys.argv) >= 3 and sys.argv[1] == "--send":
        print(json.dumps(handle({"urls": [sys.argv[2]], "title": " ".join(sys.argv[3:])}), indent=2))
        return
    # Native messaging: Firefox starts us per sendNativeMessage and passes its manifest path.
    msg = read_message()
    if msg is None:
        return
    try:
        reply = handle(msg)
    except Exception as e:  # noqa: BLE001 - report every failure to the extension
        reply = {"ok": False, "error": str(e)}
    write_message(reply)


if __name__ == "__main__":
    main()
