#!/usr/bin/env python3
"""Native messaging host for the yt-dlp Link Helper extension.

Receives plain fields (url, referer, user agent, folder, name, language,
height) and runs yt-dlp with them in a terminal window, or lists the languages
and heights of a playlist. It never receives or runs a shell
command: the arguments go to yt-dlp as a list.
"""
import json
import os
import re
import shutil
import struct
import subprocess
import sys
from urllib.parse import urlparse

WINDOWS = os.name == "nt"
LANG = re.compile(r"[A-Za-z0-9-]{1,35}")
CONFIG = os.path.expanduser("~/.config/ytdlp-link-helper/terminal")

# How to run a command (given as argv) in each terminal.
TERMINALS = {
    "konsole": ["konsole", "-e"],
    "gnome-terminal": ["gnome-terminal", "--"],
    "xfce4-terminal": ["xfce4-terminal", "-x"],
    "mate-terminal": ["mate-terminal", "-x"],
    "kitty": ["kitty"],
    "alacritty": ["alacritty", "-e"],
    "wezterm": ["wezterm", "start", "--"],
    "foot": ["foot"],
    "ghostty": ["ghostty", "-e"],
    "xterm": ["xterm", "-e"],
    "x-terminal-emulator": ["x-terminal-emulator", "-e"],
}
DESKTOP_DEFAULT = {"KDE": "konsole", "GNOME": "gnome-terminal", "XFCE": "xfce4-terminal", "MATE": "mate-terminal"}

# Keeps the window open after yt-dlp ends. The yt-dlp arguments arrive as
# "$@", so they are never parsed by the shell.
HOLD = ('"$@"; s=$?; echo; '
        'if [ "$s" -eq 0 ]; then echo "Done."; else echo "yt-dlp exited with code $s."; fi; '
        'printf "Press Enter to close... "; read -r _')


def read_msg():
    raw = sys.stdin.buffer.read(4)
    if len(raw) < 4:
        sys.exit(0)
    length = struct.unpack("<I", raw)[0]
    if length > 1_000_000:
        sys.exit(1)
    return json.loads(sys.stdin.buffer.read(length))


def send(obj):
    data = json.dumps(obj).encode()
    sys.stdout.buffer.write(struct.pack("<I", len(data)) + data)
    sys.stdout.buffer.flush()


def http_url(value):
    u = urlparse(value or "")
    return u.scheme in ("http", "https") and bool(u.netloc)


def pick_terminal():
    candidates = []
    try:
        with open(CONFIG) as f:
            candidates.append(f.read().strip())
    except OSError:
        pass
    desktop = os.environ.get("XDG_CURRENT_DESKTOP", "").upper()
    for name, term in DESKTOP_DEFAULT.items():
        if name in desktop:
            candidates.append(term)
    candidates += list(TERMINALS)
    for name in candidates:
        if name in TERMINALS and shutil.which(TERMINALS[name][0]):
            return TERMINALS[name]
    return None


def windows_name(name):
    """Make a file name valid on Windows."""
    name = re.sub(r'[<>:"/\\|?*\x00-\x1f]', "_", name).rstrip(" .")
    if re.match(r"(con|prn|aux|nul|com\d|lpt\d)(\.|$)", name, re.I):
        name = "_" + name
    return name


def windows_template(name):
    """Output template for a literal file name.

    yt-dlp expands "$NAME" and a leading "~" in templates. Pass these characters
    as the default of an empty field, which is taken literally. yt-dlp also
    expands %NAME%, so every replacement needs an even number of "%": hence the
    second, empty field.
    """
    return re.sub(r"^~|\$", lambda m: f"%(_|{m[0]})s%(_|)s", name.replace("%", "%%")) + ".%(ext)s"


def open_console(args):
    """Windows: run this script again in a new console window, see hold()."""
    cmd = [sys.executable, os.path.abspath(__file__), "--run", *args]
    # The browser may keep its helpers in a job object that ends with them, so
    # leave the job if that is allowed.
    try:
        subprocess.Popen(cmd, creationflags=subprocess.CREATE_NEW_CONSOLE | subprocess.CREATE_BREAKAWAY_FROM_JOB)
    except PermissionError:
        subprocess.Popen(cmd, creationflags=subprocess.CREATE_NEW_CONSOLE)


def hold(args):
    """Windows: run yt-dlp in this console and keep the window open afterwards.

    No cmd.exe or PowerShell is involved, so nothing parses the arguments.
    """
    with open("CONIN$") as con_in, open("CONOUT$", "w") as con_out:
        try:
            code = subprocess.run(args, stdin=con_in, stdout=con_out, stderr=con_out).returncode
            text = "Done." if code == 0 else f"yt-dlp exited with code {code}."
        except KeyboardInterrupt:
            text = "Cancelled."
        except OSError as e:
            text = f"Could not start yt-dlp: {e}"
        try:
            print(f"\n{text}\nPress Enter to close... ", end="", file=con_out, flush=True)
            con_in.readline()
        except KeyboardInterrupt:
            pass


def clean_env():
    # Some browsers (e.g. Vivaldi) LD_PRELOAD their own libffmpeg.so; inherited
    # by yt-dlp's ffmpeg it overrides the system libav* and makes ffmpeg crash.
    return {k: v for k, v in os.environ.items()
            if k not in ("LD_PRELOAD", "LD_LIBRARY_PATH", "VIVALDI_PRELOADS")}


def find_ytdlp():
    # On Windows only the .exe: a .bat or .cmd would run through cmd.exe.
    return shutil.which("yt-dlp.exe" if WINDOWS else "yt-dlp")


def format_selector(lang, height):
    """yt-dlp format selector for the chosen language and height, None if nothing is chosen.

    No fallback to another language or height: an error is better than
    silently downloading the wrong version. Keep in step with popup.js.
    """
    if not lang and not height:
        return None
    h = f"[height={height}]" if height else ""
    la = f"[language={lang}]" if lang else ""
    selector = f"bv{h}+ba{la}/b{h}{la}"
    return selector if lang else f"{selector}/bv{h}"


def list_formats(msg):
    """Ask yt-dlp which languages and heights a playlist offers."""
    # The field is not called "url", so that helpers without this function
    # reject the message instead of starting a download.
    url, referer = msg.get("formatsUrl", ""), msg.get("referer", "")
    ua = str(msg.get("userAgent", ""))[:500]
    if not http_url(url):
        return send({"ok": False, "error": "Invalid stream URL"})
    if referer and not http_url(referer):
        return send({"ok": False, "error": "Invalid Referer"})
    ytdlp = find_ytdlp()
    if not ytdlp:
        return send({"ok": False, "error": "yt-dlp not found in PATH"})
    args = [ytdlp, "-J", "--no-warnings"]
    if referer:
        args += ["--referer", referer]
    if ua:
        args += ["--user-agent", ua]
    try:
        res = subprocess.run([*args, "--", url], stdin=subprocess.DEVNULL, capture_output=True, timeout=45,
                             env=clean_env(), creationflags=subprocess.CREATE_NO_WINDOW if WINDOWS else 0)
    except subprocess.TimeoutExpired:
        return send({"ok": False, "error": "yt-dlp did not answer in time"})
    if res.returncode:
        lines = res.stderr.decode(errors="replace").strip().splitlines()
        return send({"ok": False, "error": (lines or ["yt-dlp failed"])[-1][:300]})
    try:
        formats = json.loads(res.stdout).get("formats") or []
    except ValueError:
        return send({"ok": False, "error": "Unexpected answer from yt-dlp"})
    langs = {f["language"] for f in formats if LANG.fullmatch(f.get("language") or "")}
    heights = {f["height"] for f in formats if isinstance(f.get("height"), int)}
    send({"ok": True, "languages": sorted(langs), "heights": sorted(heights, reverse=True)})


def main():
    msg = read_msg()
    if msg.get("action") == "formats":
        return list_formats(msg)
    url, referer = msg.get("url", ""), msg.get("referer", "")
    ua = str(msg.get("userAgent", ""))[:500]
    name = str(msg.get("name", "video")).replace("/", "_").strip() or "video"
    if WINDOWS:
        name = windows_name(name) or "video"
    folder = os.path.expanduser(str(msg.get("dir", "")).strip() or "~/Downloads")

    if not http_url(url):
        return send({"ok": False, "error": "Invalid stream URL"})
    if referer and not http_url(referer):
        return send({"ok": False, "error": "Invalid Referer"})
    if not os.path.isabs(folder):
        start = "a drive such as C:\\" if WINDOWS else "/"
        return send({"ok": False, "error": f"Download folder must start with {start} or ~"})
    lang, height = msg.get("language") or "", msg.get("height") or 0
    if lang and not (isinstance(lang, str) and LANG.fullmatch(lang)):
        return send({"ok": False, "error": "Invalid language"})
    if type(height) is not int or not 0 <= height <= 20000:
        return send({"ok": False, "error": "Invalid quality"})
    ytdlp = find_ytdlp()
    if not ytdlp:
        return send({"ok": False, "error": "yt-dlp not found in PATH"})
    terminal = None if WINDOWS else pick_terminal()
    if not terminal and not WINDOWS:
        return send({"ok": False, "error": "No supported terminal found, see README"})

    template = windows_template(name) if WINDOWS else name.replace("%", "%%") + ".%(ext)s"
    args = [ytdlp, "-N", "4", "-P", folder, "-o", template]
    selector = format_selector(lang, height)
    if selector:
        args += ["-f", selector]
    if referer:
        args += ["--referer", referer]
    if ua:
        args += ["--user-agent", ua]
    args += ["--", url]

    if WINDOWS:
        open_console(args)
        return send({"ok": True})

    subprocess.Popen(
        [*terminal, "sh", "-c", HOLD, "sh", *args],
        stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        start_new_session=True, env=clean_env(),
    )
    send({"ok": True})


if __name__ == "__main__":
    if WINDOWS and sys.argv[1:2] == ["--run"]:
        hold(sys.argv[2:])
    else:
        main()
