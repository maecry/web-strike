[CmdletBinding()]
param(
  [string]$SourceDir,
  [switch]$SkipImport,
  [switch]$SkipTests,
  [switch]$SkipE2E
)

# One-shot Windows build: prepare assets/client -> tests -> size report -> dist\webstrike.exe.
# -SkipImport uses the existing generated\ snapshot as-is (for machines without the reference game).

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot

if (-not $SkipImport) {
  if (-not $SourceDir) {
    throw 'SourceDir is required unless -SkipImport is passed. Example: powershell -ExecutionPolicy Bypass -File scripts\build.ps1 -SourceDir "C:\path\to\csgo"'
  }
  if (-not (Test-Path -LiteralPath $SourceDir -PathType Container)) {
    throw "Reference game directory not found: '$SourceDir'. Pass the folder that contains pak01_dir.vpk and scripts\items\items_game.txt."
  }
  $SourceDir = (Resolve-Path -LiteralPath $SourceDir).Path
} else {
  foreach ($rel in @('generated\webroot\index.html', 'generated\data\weapons.json', 'generated\assets\manifest.json')) {
    if (-not (Test-Path -LiteralPath (Join-Path $root $rel))) {
      throw "Missing $rel. Run scripts\prepare.ps1 -SourceDir <csgo folder> once, or copy the snapshot's assets\, data\ and webroot\ folders into generated\."
    }
  }
}

$needed = @('go', 'node')
if (-not $SkipImport -or -not $SkipTests) { $needed += 'npm' }
foreach ($tool in $needed) {
  if (-not (Get-Command $tool -ErrorAction SilentlyContinue)) {
    throw "Required tool '$tool' was not found on PATH."
  }
}

Push-Location -LiteralPath $root
try {
  if (-not $SkipImport) {
    Write-Host '==> [1/5] Preparing reference assets and web client'
    & (Join-Path $PSScriptRoot 'prepare.ps1') -SourceDir $SourceDir
    if (-not $?) { throw 'prepare.ps1 failed.' }
  } else {
    Write-Host '==> [1/5] Skipping import; using the existing generated\ snapshot as-is'
  }

  if (-not $SkipTests) {
    Write-Host '==> [2/5] Go tests (go test ./...)'
    & go test ./...
    if ($LASTEXITCODE -ne 0) { throw "go test ./... failed (exit code $LASTEXITCODE)." }

    Write-Host '==> [3/5] Client unit tests'
    & npm --prefix client test -- --run
    if ($LASTEXITCODE -ne 0) { throw "Client unit tests failed (exit code $LASTEXITCODE)." }
  } else {
    Write-Host '==> [2-3/5] Skipping Go and client unit tests (-SkipTests)'
  }

  if (-not $SkipTests -and -not $SkipE2E) {
    Write-Host '==> [4/5] Client e2e tests (serial)'
    & npm --prefix client run test:e2e -- --workers=1
    if ($LASTEXITCODE -ne 0) { throw "Client e2e tests failed (exit code $LASTEXITCODE)." }
  } else {
    Write-Host '==> [4/5] Skipping e2e tests'
  }

  Write-Host '==> Served asset sizes (generated/webroot + generated/assets)'
  & node (Join-Path $PSScriptRoot 'sizes.mjs') $root
  if ($LASTEXITCODE -ne 0) { throw "Size report failed (exit code $LASTEXITCODE)." }

  $dist = Join-Path $root 'dist'
  if (-not (Test-Path -LiteralPath $dist)) {
    New-Item -ItemType Directory -Path $dist | Out-Null
  }
  $exe = Join-Path $dist 'webstrike.exe'
  Write-Host "==> [5/5] Building $exe"
  & go build -trimpath -ldflags '-s -w' -o $exe ./cmd/server
  if ($LASTEXITCODE -ne 0) { throw "go build failed (exit code $LASTEXITCODE)." }
  if (-not (Test-Path -LiteralPath $exe)) { throw "go build reported success but $exe is missing." }

  $size = (Get-Item -LiteralPath $exe).Length
  Write-Host ''
  Write-Host 'Build complete'
  Write-Host ('  exe:  {0} ({1:N1} MB)' -f $exe, ($size / 1MB))
  Write-Host ('  run:  "{0}" -addr :8080' -f $exe)
} finally {
  Pop-Location
}
