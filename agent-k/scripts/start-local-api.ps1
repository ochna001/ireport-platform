# Start the local Agent K v2 API for resident-app development.
#
# Loads variables from a local .env file (never printed), verifies the required
# names are present, and serves the FastAPI app on a host/port the Android
# emulator can reach through 10.0.2.2.
#
#   .\scripts\start-local-api.ps1
#   .\scripts\start-local-api.ps1 -Port 8011 -EnvFile .env
#
# No credential is hardcoded here and no value is echoed to the console.

[CmdletBinding()]
param(
    [string]$EnvFile = ".env",
    [int]$Port = 0,
    [string]$Python = ""
)

$ErrorActionPreference = "Stop"
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location $projectRoot

$envPath = Join-Path $projectRoot $EnvFile
if (-not (Test-Path $envPath)) {
    Write-Error "$EnvFile not found. Copy .env.example to .env and fill it in locally."
}

# Load KEY=VALUE lines into the process environment only. Values are never shown.
Get-Content $envPath | ForEach-Object {
    $line = $_.Trim()
    if ($line.Length -eq 0) { return }
    if ($line.StartsWith("#")) { return }
    $split = $line.IndexOf("=")
    if ($split -lt 1) { return }
    $name = $line.Substring(0, $split).Trim()
    $value = $line.Substring($split + 1).Trim()
    if ($value.StartsWith('"') -and $value.EndsWith('"') -and $value.Length -ge 2) {
        $value = $value.Substring(1, $value.Length - 2)
    }
    Set-Item -Path ("Env:" + $name) -Value $value
}

$required = @(
    "AGENT_K_VERSION",
    "IREPORT_ENV",
    "AGENT_K_QUEUE_OWNER",
    "AGENT_K_QUEUE_WRITES_ENABLED",
    "AGENT_K_SCHEDULER_ENABLED",
    "AI_WORKER_PULL_MODE",
    "AI_WORKER_ID",
    "AGENT_K_CLOUD_WORKER_IDS",
    "AGENT_K_API_KEY",
    "SUPABASE_URL",
    "SUPABASE_ANON_KEY"
)
$missing = @()
foreach ($name in $required) {
    # Read directly from the process environment. PowerShell's Env: provider
    # can fail before returning any value when a parent process supplies both
    # `Path` and `PATH`, even though neither key is relevant to this check.
    $value = [Environment]::GetEnvironmentVariable($name, "Process")
    if ([string]::IsNullOrWhiteSpace($value)) { $missing += $name }
}
if ($missing.Count -gt 0) {
    Write-Error ("Missing required variables in " + $EnvFile + ": " + ($missing -join ", "))
}

if ($Port -gt 0) { $env:AGENT_K_PORT = "$Port" }
if ([string]::IsNullOrWhiteSpace($env:AGENT_K_HOST)) { $env:AGENT_K_HOST = "0.0.0.0" }
if ([string]::IsNullOrWhiteSpace($env:AGENT_K_PORT)) { $env:AGENT_K_PORT = "8011" }
$defaultProviderConfig = Join-Path $projectRoot "config\providers.local.json"
if ([string]::IsNullOrWhiteSpace($env:AGENT_K_PROVIDER_CONFIG) -and (Test-Path $defaultProviderConfig)) {
    $env:AGENT_K_PROVIDER_CONFIG = $defaultProviderConfig
}

# Keep src/ importable without installing the package.
$srcPath = Join-Path $projectRoot "src"
if ([string]::IsNullOrWhiteSpace($env:PYTHONPATH)) {
    $env:PYTHONPATH = $srcPath
} elseif (-not $env:PYTHONPATH.Contains($srcPath)) {
    $env:PYTHONPATH = "$srcPath;$($env:PYTHONPATH)"
}

if ([string]::IsNullOrWhiteSpace($Python)) {
    $Python = "python"
    if (Test-Path (Join-Path $projectRoot ".venv\Scripts\python.exe")) {
        $Python = Join-Path $projectRoot ".venv\Scripts\python.exe"
    }
}

# Run the same fail-closed deployment gate used by the API before claiming the
# local runtime is ready. The validator names invalid variables but never
# prints their values.
& $Python -c "from agent_k_api.server import deployment_settings; deployment_settings()"
if ($LASTEXITCODE -ne 0) {
    Write-Error "Agent K v2 startup gate failed."
}

$repoMode = "in-memory (no shared-database writes)"
if (-not [string]::IsNullOrWhiteSpace($env:SUPABASE_SERVICE_ROLE_KEY)) {
    $repoMode = "shared Supabase"
}
$workerMode = "deterministic stubs"
if ($env:AGENT_K_REAL_WORKERS -eq "1") { $workerMode = "real providers" }

Write-Host "Agent K v2 local API"
Write-Host ("  backend     : " + $env:AGENT_K_VERSION)
Write-Host ("  environment : " + $env:IREPORT_ENV)
Write-Host ("  queue owner : " + $env:AGENT_K_QUEUE_OWNER)
Write-Host "  queue writes: disabled (0)"
Write-Host "  scheduler   : disabled (0)"
Write-Host "  pull mode   : disabled (0)"
Write-Host ("  worker id    : " + $env:AI_WORKER_ID)
Write-Host ("  bind        : " + $env:AGENT_K_HOST + ":" + $env:AGENT_K_PORT)
Write-Host ("  emulator URL: http://10.0.2.2:" + $env:AGENT_K_PORT)
Write-Host ("  repository  : " + $repoMode)
Write-Host ("  workers     : " + $workerMode)
Write-Host "  (no secret values are printed)"

& $Python -m agent_k_api.server
