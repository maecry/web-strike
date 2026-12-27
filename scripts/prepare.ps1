param(
  [Parameter(Mandatory = $true)]
  [string]$SourceDir
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

& npm --prefix tools/importer run import -- "$SourceDir" "$root"
if ($LASTEXITCODE -ne 0) { throw "Importer failed with exit code $LASTEXITCODE" }

& npm --prefix client run build
if ($LASTEXITCODE -ne 0) { throw "Client build failed with exit code $LASTEXITCODE" }

$webroot = Join-Path $root 'generated\webroot'
if (-not (Test-Path $webroot)) { New-Item -ItemType Directory -Path $webroot | Out-Null }
Get-ChildItem -Path $webroot -Force | Where-Object { $_.Name -ne '.keep' } | Remove-Item -Recurse -Force
Copy-Item -Path (Join-Path $root 'client\dist\*') -Destination $webroot -Recurse -Force
Write-Host "Prepared generated assets and webroot in $root"
