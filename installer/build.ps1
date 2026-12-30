# Build the Bomb Defuse Windows installer with Inno Setup 6 (ISCC.exe).
# Usage: powershell -ExecutionPolicy Bypass -File installer\build.ps1
$ErrorActionPreference = 'Stop'

$candidates = @(
    "${env:ProgramFiles(x86)}\Inno Setup 6\ISCC.exe",
    "$env:ProgramFiles\Inno Setup 6\ISCC.exe",
    "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe",
    "C:\Program Files (x86)\Inno Setup 6\ISCC.exe"
)
$iscc = $candidates | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
if (-not $iscc) {
    throw 'ISCC.exe not found. Install Inno Setup 6 first: winget install JRSoftware.InnoSetup'
}

$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$repoRoot = Split-Path -Parent $scriptDir
$portable = Join-Path $repoRoot 'BombDefuse-Setup.exe'
if (-not (Test-Path -LiteralPath $portable)) {
    throw "Missing portable executable: $portable"
}

& $iscc (Join-Path $scriptDir 'bomb-defuse.iss')
if ($LASTEXITCODE -ne 0) {
    throw "ISCC failed with exit code $LASTEXITCODE"
}

$out = Join-Path $scriptDir 'BombDefuse-Installer.exe'
$item = Get-Item -LiteralPath $out
Write-Host ("Built: {0} ({1:N2} MB)" -f $item.FullName, ($item.Length / 1MB))
