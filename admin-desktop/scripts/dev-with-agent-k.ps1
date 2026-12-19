[CmdletBinding()]
param([switch]$RoleSwitcher)

$ErrorActionPreference = "Stop"
$env:IREPORT_LOCAL_ROLE_SWITCHER = if ($RoleSwitcher) { "1" } else { "0" }
$adminRoot = Split-Path -Parent $PSScriptRoot
$projectsRoot = Split-Path -Parent $adminRoot
$agentRoot = Join-Path $projectsRoot "ireportAi-agentK-v1"
$agentEnv = Join-Path $agentRoot ".env"
$agentStart = Join-Path $agentRoot "scripts\start-local-api.ps1"
$runtimeDir = Join-Path $agentRoot ".agent_k_runtime"
$stdoutLog = Join-Path $runtimeDir "agent-k.stdout.log"
$stderrLog = Join-Path $runtimeDir "agent-k.stderr.log"

function Get-DotEnvValue {
    param([string]$Path, [string]$Name)

    $prefix = $Name + "="
    $line = Get-Content -LiteralPath $Path | Where-Object {
        $_.TrimStart().StartsWith($prefix, [System.StringComparison]::Ordinal)
    } | Select-Object -Last 1
    if ($null -eq $line) { return "" }
    $value = $line.Substring($line.IndexOf("=") + 1).Trim()
    if ($value.Length -ge 2 -and $value.StartsWith('"') -and $value.EndsWith('"')) {
        return $value.Substring(1, $value.Length - 2)
    }
    return $value
}

function Test-AgentKHealth {
    try {
        $health = Invoke-RestMethod -Uri "http://127.0.0.1:8011/health" -TimeoutSec 1
        return $health.status -eq "ok" -and $health.service -eq "agent-k"
    } catch {
        return $false
    }
}

if (-not (Test-Path -LiteralPath $agentEnv)) {
    throw "Agent K .env is missing at $agentEnv"
}
if (-not (Test-Path -LiteralPath $agentStart)) {
    throw "Agent K start script is missing at $agentStart"
}

$apiKey = Get-DotEnvValue -Path $agentEnv -Name "AGENT_K_API_KEY"
if ([string]::IsNullOrWhiteSpace($apiKey)) {
    throw "AGENT_K_API_KEY is missing from the Agent K .env"
}

# Main-process-only Admin configuration. It is inherited by Electron but never
# written into the Admin .env or exposed to the renderer bundle.
$env:AGENT_K_V2_ADMIN_URL = "http://127.0.0.1:8011"
$env:AGENT_K_V2_ADMIN_API_KEY = $apiKey

$startedAgent = $null
if (-not (Test-AgentKHealth)) {
    New-Item -ItemType Directory -Path $runtimeDir -Force | Out-Null
    $agentArguments = @(
        "-NoProfile",
        "-ExecutionPolicy", "Bypass",
        "-File", $agentStart,
        "-EnvFile", ".env",
        "-Port", "8011"
    )
    $startParameters = @{
        FilePath = "powershell.exe"
        ArgumentList = $agentArguments
        WorkingDirectory = $agentRoot
        RedirectStandardOutput = $stdoutLog
        RedirectStandardError = $stderrLog
        WindowStyle = "Hidden"
        PassThru = $true
    }
    $startedAgent = Start-Process @startParameters

    $deadline = (Get-Date).AddSeconds(45)
    while (-not (Test-AgentKHealth)) {
        if ($startedAgent.HasExited) {
            $details = if (Test-Path $stderrLog) {
                (Get-Content -LiteralPath $stderrLog -Tail 12) -join [Environment]::NewLine
            } else {
                "No Agent K error log was produced."
            }
            throw "Agent K exited before becoming ready.$([Environment]::NewLine)$details"
        }
        if ((Get-Date) -ge $deadline) {
            throw "Agent K did not become ready within 45 seconds. See $stderrLog"
        }
        Start-Sleep -Milliseconds 500
    }
}

Write-Host "Agent K v2: http://127.0.0.1:8011"
Write-Host "Admin v2 adapter: enabled for this dev process"
Write-Host "Resident phone endpoint: http://192.168.0.110:8011"

Set-Location $adminRoot
try {
    & npm.cmd run dev:app
    exit $LASTEXITCODE
} finally {
    if ($null -ne $startedAgent -and -not $startedAgent.HasExited) {
        Stop-Process -Id $startedAgent.Id -Force -ErrorAction SilentlyContinue
    }
}
