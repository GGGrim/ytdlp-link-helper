# Installs the native helper for the yt-dlp Link Helper extension (Windows, Chrome and Edge).
# Usage: powershell -ExecutionPolicy Bypass -File .\install.ps1
$ErrorActionPreference = 'Stop'

$HostName = 'ytdlp_link_helper'
$ExtId = 'chibhmkhbeccicgbbdnkinhllkmblnnb'
$DataDir = Join-Path $env:LOCALAPPDATA 'ytdlp-link-helper'

# Ask each candidate for its real path. This also skips the Microsoft Store
# placeholder, a python.exe that only opens the Store.
function Find-Python {
    $code = 'import sys; print(sys.executable if sys.version_info >= (3, 8) else str())'
    foreach ($candidate in @(@('py', '-3'), @('python'), @('python3'))) {
        if (-not (Get-Command $candidate[0] -CommandType Application -ErrorAction SilentlyContinue)) { continue }
        $prefix = @($candidate | Select-Object -Skip 1)
        try { $path = & $candidate[0] @prefix -X utf8 -c $code 2>$null | Select-Object -Last 1 } catch { continue }
        if ($path -and (Test-Path -LiteralPath $path)) { return $path }
    }
}

$oldEncoding = [Console]::OutputEncoding
try {
    [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
    $python = Find-Python
} finally {
    [Console]::OutputEncoding = $oldEncoding
}
if (-not $python) {
    Write-Host 'Error: Python 3.8 or newer is required: https://www.python.org/downloads/windows/'
    exit 1
}
if (-not (Get-Command yt-dlp.exe -ErrorAction SilentlyContinue)) {
    Write-Host 'Warning: yt-dlp.exe not found in PATH. Install it before using the extension.'
}
if (-not (Get-Command ffmpeg -ErrorAction SilentlyContinue)) {
    Write-Host 'Note: ffmpeg not found. yt-dlp needs it to merge separate audio and video.'
}

New-Item -ItemType Directory -Force -Path $DataDir | Out-Null
Copy-Item -LiteralPath (Join-Path (Join-Path $PSScriptRoot 'native') 'ytdlp_host.py') -Destination $DataDir -Force

# Browsers cannot start a .py file, so a small batch file does it. Batch files
# are read in the OEM code page: keep the user name out of it where possible.
$launch = $python.Replace('%', '%%')
$local = $env:LOCALAPPDATA.TrimEnd('\') + '\'
if ($python.StartsWith($local, [StringComparison]::OrdinalIgnoreCase)) {
    $launch = '%LOCALAPPDATA%\' + $python.Substring($local.Length).Replace('%', '%%')
}
$batch = "@echo off`r`n`"$launch`" `"%~dp0ytdlp_host.py`"`r`n"
Set-Content -LiteralPath (Join-Path $DataDir 'ytdlp_host.bat') -Value $batch -Encoding Oem -NoNewline

# On Windows the path may be relative to the manifest.
$manifest = Join-Path $DataDir "$HostName.json"
$json = [ordered]@{
    name            = $HostName
    description     = 'yt-dlp Link Helper: runs yt-dlp in a terminal'
    path            = 'ytdlp_host.bat'
    type            = 'stdio'
    allowed_origins = @("chrome-extension://$ExtId/")
} | ConvertTo-Json
Set-Content -LiteralPath $manifest -Value $json -Encoding Ascii

foreach ($browser in 'Google\Chrome', 'Microsoft\Edge') {
    New-Item -Path "HKCU:\Software\$browser\NativeMessagingHosts\$HostName" -Value $manifest -Force | Out-Null
    Write-Host "Registered for: $browser"
}

Write-Host ''
Write-Host "Done. Now load the 'extension' folder as an unpacked extension"
Write-Host "(see README) and restart the browser. Extension ID: $ExtId"
