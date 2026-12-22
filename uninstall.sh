#!/bin/sh
# Removes the native helper of the yt-dlp Link Helper extension.
set -eu
CONF_DIR="${XDG_CONFIG_HOME:-$HOME/.config}"
rm -f "$CONF_DIR"/*/NativeMessagingHosts/ytdlp_link_helper.json \
      "$CONF_DIR"/*/*/NativeMessagingHosts/ytdlp_link_helper.json
rm -rf "${XDG_DATA_HOME:-$HOME/.local/share}/ytdlp-link-helper" "$CONF_DIR/ytdlp-link-helper"
echo "Helper removed. Remove the extension itself in your browser's extension page."
