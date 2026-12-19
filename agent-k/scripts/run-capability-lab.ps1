[CmdletBinding()]
param(
    [ValidateSet("stub", "real")]
    [string]$ProviderMode = "stub",
    [string]$EnvFile = ".env",
    [string]$MediaUrl = ""
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $projectRoot

$python = Join-Path $projectRoot ".venv\Scripts\python.exe"
if (-not (Test-Path $python)) {
    $python = "python"
}

$arguments = @(
    (Join-Path $projectRoot "scripts\capability_lab.py"),
    "--provider-mode", $ProviderMode,
    "--env-file", (Join-Path $projectRoot $EnvFile)
)
if (-not [string]::IsNullOrWhiteSpace($MediaUrl)) {
    $arguments += @("--media-url", $MediaUrl)
}

& $python @arguments
exit $LASTEXITCODE
