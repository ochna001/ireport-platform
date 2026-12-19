#Requires -RunAsAdministrator

$ErrorActionPreference = "Stop"
$ruleName = "iReport Agent K Local Dev 8011"
$existing = Get-NetFirewallRule -DisplayName $ruleName -ErrorAction SilentlyContinue
if ($null -eq $existing) {
    New-NetFirewallRule `
        -DisplayName $ruleName `
        -Direction Inbound `
        -Action Allow `
        -Protocol TCP `
        -LocalPort 8011 `
        -Profile Any `
        -RemoteAddress LocalSubnet | Out-Null
}
Write-Host "Agent K port 8011 is allowed from the local subnet."
