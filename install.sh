#!/bin/sh
# Installs the native helper for the yt-dlp Link Helper extension (Linux).
# Usage: ./install.sh [--terminal NAME]
set -eu

HOST_NAME="ytdlp_link_helper"
EXT_ID="chibhmkhbeccicgbbdnkinhllkmblnnb"
SRC_DIR=$(cd "$(dirname "$0")" && pwd)
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/ytdlp-link-helper"
CONF_DIR="${XDG_CONFIG_HOME:-$HOME/.config}"

if [ "${1:-}" = "--terminal" ] && [ -n "${2:-}" ]; then
  mkdir -p "$CONF_DIR/ytdlp-link-helper"
  printf '%s\n' "$2" > "$CONF_DIR/ytdlp-link-helper/terminal"
  echo "Terminal set to: $2"
fi

command -v python3 >/dev/null || { echo "Error: python3 is required." >&2; exit 1; }
command -v yt-dlp >/dev/null || echo "Warning: yt-dlp not found in PATH. Install it before using the extension."
command -v ffmpeg >/dev/null || echo "Note: ffmpeg not found. yt-dlp needs it to merge separate audio and video."

mkdir -p "$DATA_DIR"
install -m 755 "$SRC_DIR/native/ytdlp_host.py" "$DATA_DIR/ytdlp_host.py"

# Chromium-based browsers and where they look for native messaging hosts
found=0
for dir in \
  "$CONF_DIR/google-chrome" \
  "$CONF_DIR/google-chrome-beta" \
  "$CONF_DIR/chromium" \
  "$CONF_DIR/BraveSoftware/Brave-Browser" \
  "$CONF_DIR/vivaldi" \
  "$CONF_DIR/microsoft-edge"
do
  [ -d "$dir" ] || continue
  mkdir -p "$dir/NativeMessagingHosts"
  cat > "$dir/NativeMessagingHosts/$HOST_NAME.json" <<JSON
{
  "name": "$HOST_NAME",
  "description": "yt-dlp Link Helper: runs yt-dlp in a terminal",
  "path": "$DATA_DIR/ytdlp_host.py",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://$EXT_ID/"]
}
JSON
  echo "Registered for: $dir"
  found=1
done

[ "$found" = 1 ] || { echo "Error: no supported browser profile found in $CONF_DIR." >&2; exit 1; }
echo
echo "Done. Now load the 'extension' folder as an unpacked extension"
echo "(see README) and restart the browser. Extension ID: $EXT_ID"
