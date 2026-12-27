[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)]
  [string]$SourceDir
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

if (-not (Test-Path -LiteralPath $SourceDir -PathType Container)) {
  throw "Reference game directory not found: '$SourceDir'. Pass the folder that contains pak01_dir.vpk and scripts\items\items_game.txt."
}
$SourceDir = (Resolve-Path -LiteralPath $SourceDir).Path
$missing = @('pak01_dir.vpk', 'scripts\items\items_game.txt') | Where-Object {
  -not (Test-Path -LiteralPath (Join-Path $SourceDir $_))
}
if ($missing.Count -gt 0) {
  throw "Invalid reference game directory '$SourceDir': missing $($missing -join ', '). Pass the local csgo folder that contains pak01_dir.vpk and scripts\items\items_game.txt."
}
foreach ($tool in @('npm', 'node')) {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
    throw "Required tool '$tool' was not found on PATH. Install Node.js 26 (it includes npm) and reopen the terminal."
  }
}
$deps = @(
  @{ Name = 'importer'; Dir = 'tools\importer' },
  @{ Name = 'client'; Dir = 'client' }
)
foreach ($dep in $deps) {
  if (-not (Test-Path -LiteralPath (Join-Path $root "$($dep.Dir)\node_modules"))) {
    Write-Host "==> Installing $($dep.Name) dependencies (npm ci)"
    Push-Location -LiteralPath $root
    try {
      & npm --prefix $dep.Dir ci
      if ($LASTEXITCODE -ne 0) { throw "npm --prefix $($dep.Dir) ci failed." }
    } finally {
      Pop-Location
    }
  }
}

Push-Location -LiteralPath $root
try {
  Write-Host '==> Importing reference assets and game data'
  & npm --prefix tools/importer run import -- "$SourceDir" "$root"
  if ($LASTEXITCODE -ne 0) {
    throw "Asset import failed (exit code $LASTEXITCODE). Read the importer error above, fix the source path or missing file, and re-run."
  }

  Write-Host '==> Building web client'
  & npm --prefix client run build
  if ($LASTEXITCODE -ne 0) {
    throw "Client build failed (exit code $LASTEXITCODE)."
  }

  $dist = Join-Path $root 'client\dist'
  if (-not (Test-Path -LiteralPath (Join-Path $dist 'index.html'))) {
    throw "Client build produced no $dist\index.html."
  }
  $webroot = Join-Path $root 'generated\webroot'
  if (-not (Test-Path -LiteralPath $webroot)) {
    New-Item -ItemType Directory -Path $webroot | Out-Null
  }
  Get-ChildItem -LiteralPath $webroot -Force | Where-Object { $_.Name -ne '.keep' } | Remove-Item -Recurse -Force
  Copy-Item -Path (Join-Path $dist '*') -Destination $webroot -Recurse -Force

  Write-Host '==> Served asset sizes (generated/webroot + generated/assets)'
  & node (Join-Path $PSScriptRoot 'sizes.mjs') $root
  if ($LASTEXITCODE -ne 0) {
    throw "Size report failed (exit code $LASTEXITCODE)."
  }
  Write-Host "Prepared generated assets, data and webroot in $root"
} finally {
  Pop-Location
}
