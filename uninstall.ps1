# Removes the native helper of the yt-dlp Link Helper extension (Windows).
$ErrorActionPreference = 'Stop'

foreach ($browser in 'Google\Chrome', 'Microsoft\Edge') {
    $key = "HKCU:\Software\$browser\NativeMessagingHosts\ytdlp_link_helper"
    if (Test-Path $key) { Remove-Item -Path $key -Recurse }
}
$dataDir = Join-Path $env:LOCALAPPDATA 'ytdlp-link-helper'
if (Test-Path -LiteralPath $dataDir) { Remove-Item -LiteralPath $dataDir -Recurse -Force }
Write-Host "Helper removed. Remove the extension itself in your browser's extension page."
