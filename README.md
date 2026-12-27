# yt-dlp Link Helper

A small browser extension for Chromium-based browsers on Linux and Windows. It spots HLS
streams (`.m3u8`) while a video plays and hands them to
[yt-dlp](https://github.com/yt-dlp/yt-dlp) with the right Referer and
User-Agent. One click opens a terminal and starts the download, or copies the
ready-made command.

<p align="center">
  <img src="docs/screenshot.png" alt="Popup of the extension with a detected stream" width="460">
</p>
<p align="center"><sub>The popup, shown with made-up example data: there is no such video or site.</sub></p>

## Why

Many sites play video as an HLS stream from a CDN that only answers when the
request carries the player's Referer. yt-dlp can download such streams fine,
but only if it gets the playlist URL and those headers. Finding them by hand in
the developer tools is tedious, and some sites hide the player while the
developer tools are open.

Downloading through yt-dlp also keeps memory use low: segments go straight to
disk instead of being collected in a browser tab, which matters on machines
with little RAM.

## Features

- Detects HLS and DASH playlists by address or content type, and video files played directly; master playlists come first; the badge shows how many were found
- Takes the Referer from the player's own request
- Shows language and resolution of each entry, if the site states them
- **Choose language/quality:** lists what a master playlist offers and downloads exactly that version
- **Search again:** searches the current tab once more, e.g. after switching language or quality in the player
- **Open in terminal:** starts yt-dlp in a new terminal window, which stays open afterwards
- **Copy command:** a shell-safe `yt-dlp` command for the clipboard (on Windows for PowerShell)
- Download folder setting, remembered between sessions
- File name from the page title, with common clutter removed (`Watch …`, `… - Watch online`, `.mp4` in the title)
- English and German interface

## Requirements

- Linux with Chrome, Chromium, Brave, Vivaldi or Edge, or Windows 10/11 with
  Chrome or Edge
- `yt-dlp`, Python 3; `ffmpeg` is recommended
- For "Open in terminal" on Linux: one of Konsole, GNOME Terminal, Xfce Terminal,
  MATE Terminal, kitty, Alacritty, WezTerm, foot, Ghostty or xterm

Firefox and macOS are not supported at the moment.

## Installation

### Linux

```sh
git clone https://github.com/GGGrim/ytdlp-link-helper.git
cd ytdlp-link-helper
./install.sh
```

`install.sh` copies the helper to `~/.local/share/ytdlp-link-helper/` and
registers it with every supported browser that has a profile in `~/.config`.

### Windows

Install [Python 3](https://www.python.org/downloads/windows/) and `yt-dlp.exe`,
for example with `winget install yt-dlp.yt-dlp`. `yt-dlp.exe` must be in your
`PATH`. Then open PowerShell and run:

```powershell
git clone https://github.com/GGGrim/ytdlp-link-helper.git
cd ytdlp-link-helper
powershell -ExecutionPolicy Bypass -File .\install.ps1
```

`install.ps1` copies the helper to `%LOCALAPPDATA%\ytdlp-link-helper` and
registers it with Chrome and Edge for your user account. It needs no
administrator rights. Without Git, download the project as a ZIP file from GitHub
and run the last command in the unpacked folder.

### Loading the extension

1. Open `chrome://extensions` (`edge://extensions`, `vivaldi://extensions`, …).
2. Turn on **Developer mode**.
3. Click **Load unpacked** and pick the **`extension`** folder inside the
   project, not the project folder itself. Otherwise the browser reports that
   the manifest file is missing or unreadable.
4. Check that the extension ID is `chibhmkhbeccicgbbdnkinhllkmblnnb`.
5. Restart the browser.

The ID is fixed by the `key` in `manifest.json`. The helper only accepts
messages from this ID.

### Choosing the terminal (Linux)

By default the helper uses the terminal of your desktop (Konsole on KDE,
GNOME Terminal on GNOME, …), otherwise the first one it finds. To pick one:

```sh
./install.sh --terminal kitty
```

## Usage

1. Open the page and play the video for a few seconds.
2. Click the extension icon.
3. Adjust the download folder and the file name if needed.
4. Click **Open in terminal**, or **Copy command** and paste it into a terminal.

If you switch the language or quality in the player, let it play for a moment,
open the popup and click **Search again**. The playlist loaded last is at the
top of its group. Many players keep using the same master playlist, though:
then the list does not change. Click **Choose language/quality** on the entry to
pick a version from it. Otherwise yt-dlp takes the best quality and
decides on the language itself. The choice needs the helper; after an update from an older version, run
the install script again.

The playlist URLs usually carry a token that expires after some time and may be
bound to your IP address. If yt-dlp reports `HTTP Error 403`, reload the page
and try again.

## How it works

| File | Role |
|---|---|
| `extension/background.js` | Watches requests (read-only) and stores playlists, video files and their Referer per tab; reads playlists to tell masters from single qualities; searches the page again on request |
| `extension/popup.js` | Lists the streams, builds the command, talks to the helper |
| `native/ytdlp_host.py` | [Native messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging) host that opens the terminal with yt-dlp and lists languages and qualities |

### Security

- The helper never receives a command. It gets plain fields: URL, Referer,
  User-Agent, folder, name, language, height.
- It checks that URL and Referer are `http(s)` and that the folder is an
  absolute path.
- It runs yt-dlp with an argument list. The shell that keeps the terminal open
  receives the arguments as `"$@"` and never parses them. On Windows no shell is
  involved at that point.
- Only the extension with the ID above may call it.
- The extension needs access to all sites to see the stream requests. It only
  reads request URLs, the Referer header and, on **Search again**, the page's list
  of loaded resources and video addresses. When you open the popup, it loads the
  detected playlists once more from the site to sort them and to read languages
  and resolutions. It sends nothing
  anywhere else.
- No cookies are passed to yt-dlp.

## Troubleshooting

| Message | Fix |
|---|---|
| Helper not installed | Run the install script, restart the browser and check the extension ID |
| yt-dlp not found in PATH | Install yt-dlp, then restart the browser |
| No supported terminal found | Install one from the list, or use `--terminal` |
| `HTTP Error 403` in the terminal | Token expired: reload the page and start again |
| Download fails on Windows with a very long folder and file name | Windows limits paths to 260 characters: use a shorter folder or name |
| The page was open before the extension was loaded | Reload the page and play the video again |
| Nothing is detected | The site may use DRM, disguise its playlists or use its own player API, which this extension does not handle |

## Uninstall

Linux:

```sh
./uninstall.sh
```

Windows:

```powershell
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
```

Then remove the extension on the browser's extensions page.

## Legal

This tool does not bypass encryption or DRM. Only download content you have the
right to download, and respect the terms of the sites you use.

## License

Public domain, via [The Unlicense](LICENSE). Do whatever you want with it:
no permission needed, no attribution required.

---

<sub>Written almost entirely by an AI (Claude), directed and tried out by the author.<br>
Tested with Vivaldi and Konsole on Arch Linux, and with Chrome and Edge on Windows 11; other browsers and terminals are untested.<br>
Read the code before you rely on it, and please open an issue if something does not work.</sub>
