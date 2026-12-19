# Run from PowerShell: .\scripts\setup-resend-smtp.ps1
# The key stays in process memory; it is never saved in the app or repository.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
$projectRef = 'agghqjkyzpkxvlvurjpj'
$previousKey = $env:RESEND_API_KEY
$secret = $null
$secretPointer = [IntPtr]::Zero

if (-not (Get-Command supabase -ErrorAction SilentlyContinue)) {
    throw 'Supabase CLI is missing. Install it with: scoop install supabase'
}

try {
    if ([string]::IsNullOrWhiteSpace($env:RESEND_API_KEY)) {
        $secret = Read-Host 'Resend API key (input hidden)' -AsSecureString
        $secretPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
        $env:RESEND_API_KEY = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($secretPointer)
    }
    if ($env:RESEND_API_KEY -notmatch '^re_\S+$') {
        throw 'Enter a valid Resend API key starting with re_.'
    }

    # Capture CLI output because a config diff can contain the SMTP password.
    $result = & supabase config push --workdir $projectRoot --project-ref $projectRef --yes --output-format json 2>&1
    $pushExitCode = $LASTEXITCODE
    $safeOutput = ($result | Out-String).Replace($env:RESEND_API_KEY, '[REDACTED]')
    if ($pushExitCode -ne 0) {
        Write-Host $safeOutput
        throw 'Supabase SMTP configuration failed.'
    }
    Write-Host 'Supabase SMTP configured: iReport <no-reply@auth.example.com>, 30 Auth emails/hour.'
    Write-Host 'Try a signup or OTP request in the resident app and check the Resend email log.'
}
finally {
    $env:RESEND_API_KEY = $previousKey
    if ($secretPointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($secretPointer)
    }
    if ($null -ne $secret) { $secret.Dispose() }
}
