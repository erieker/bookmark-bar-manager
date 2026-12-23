# Creates a clean Chrome Web Store upload ZIP containing only runtime extension files.
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$manifestPath = Join-Path $root 'manifest.json'
$manifest = Get-Content -LiteralPath $manifestPath -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $manifest.version

$distDir = Join-Path $root 'dist'
if (-not (Test-Path -LiteralPath $distDir)) {
  New-Item -ItemType Directory -Path $distDir | Out-Null
}

$zipPath = Join-Path $distDir "bookmark-bar-manager-v$version.zip"
if (Test-Path -LiteralPath $zipPath) {
  Remove-Item -LiteralPath $zipPath -Force
}

$includeFiles = @(
  'manifest.json',
  'background.js',
  'options.html',
  'options.js',
  'popup.html',
  'popup.js',
  'separator.html',
  'separator-close.js'
)

$staging = Join-Path ([System.IO.Path]::GetTempPath()) ("bbm-pkg-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $staging | Out-Null

try {
  foreach ($file in $includeFiles) {
    $src = Join-Path $root $file
    if (-not (Test-Path -LiteralPath $src)) {
      throw "Missing required extension file: $file"
    }
    Copy-Item -LiteralPath $src -Destination (Join-Path $staging $file)
  }

  $iconsDest = Join-Path $staging 'icons'
  New-Item -ItemType Directory -Path $iconsDest | Out-Null
  foreach ($icon in @('icon16.png', 'icon48.png', 'icon128.png')) {
    $srcIcon = Join-Path (Join-Path $root 'icons') $icon
    if (-not (Test-Path -LiteralPath $srcIcon)) {
      throw "Missing required icon file: icons/$icon"
    }
    Copy-Item -LiteralPath $srcIcon -Destination (Join-Path $iconsDest $icon)
  }

  foreach ($lang in @('en', 'de')) {
    $srcMsg = Join-Path (Join-Path (Join-Path $root '_locales') $lang) 'messages.json'
    if (-not (Test-Path -LiteralPath $srcMsg)) {
      throw "Missing required locale file: _locales/$lang/messages.json"
    }
    $destLangDir = Join-Path (Join-Path $staging '_locales') $lang
    New-Item -ItemType Directory -Path $destLangDir | Out-Null
    Copy-Item -LiteralPath $srcMsg -Destination (Join-Path $destLangDir 'messages.json')
  }

  Add-Type -AssemblyName System.IO.Compression
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $zip = [System.IO.Compression.ZipFile]::Open($zipPath, [System.IO.Compression.ZipArchiveMode]::Create)
  try {
    Get-ChildItem -LiteralPath $staging -Recurse -File | ForEach-Object {
      $rel = $_.FullName.Substring($staging.Length + 1).Replace('\', '/')
      [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
        $zip,
        $_.FullName,
        $rel,
        [System.IO.Compression.CompressionLevel]::Optimal
      ) | Out-Null
    }
  } finally {
    $zip.Dispose()
  }
  $sizeKB = [Math]::Round((Get-Item -LiteralPath $zipPath).Length / 1KB, 1)
  Write-Host "Packaged: $zipPath ($sizeKB KB)"
} finally {
  if (Test-Path -LiteralPath $staging) {
    Remove-Item -LiteralPath $staging -Recurse -Force
  }
}
