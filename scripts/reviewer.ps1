[CmdletBinding()]
param(
    [switch]$Configure,
    [switch]$PublishToken,
    [switch]$Docker,
    [switch]$Once,
    [string]$WorkshopUrl = 'https://ok-ap-workshop.longersausage.com',
    [string]$DesktopRoot = (Join-Path $PSScriptRoot '..\..\OK-AzurPromilia'),
    [string]$ConfigPath = (Join-Path $env:LOCALAPPDATA 'OK-AP-Workshop\reviewer.dpapi')
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
$settings = $null
if (Test-Path -LiteralPath $ConfigPath) {
    $bytes = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($ConfigPath), $null, $scope)
    $settings = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
}
if ($Configure) {
    function New-Secret {
        $random = New-Object byte[] 32
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($random) } finally { $rng.Dispose() }
        return [Convert]::ToBase64String($random)
    }
    if (!$settings) {
        $settings = [pscustomobject]@{ WORKSHOP_URL = $WorkshopUrl; REVIEW_TOKEN = New-Secret }
    }
    if ($PSBoundParameters.ContainsKey('WorkshopUrl')) { $settings.WORKSHOP_URL = $WorkshopUrl }
    if (!$settings.REVIEW_CONFIG_KEY) {
        $settings | Add-Member -NotePropertyName REVIEW_CONFIG_KEY -NotePropertyValue (New-Secret) -Force
    }
    $bytes = [Text.Encoding]::UTF8.GetBytes(($settings | ConvertTo-Json -Compress))
    [IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($ConfigPath))) | Out-Null
    [IO.File]::WriteAllBytes($ConfigPath, [Security.Cryptography.ProtectedData]::Protect($bytes, $null, $scope))
    Write-Host "Saved service credentials for $($settings.WORKSHOP_URL). Manage model settings in /admin?tab=ai."
}
if (!$settings) { throw 'Run this script with -Configure first.' }
if ($PublishToken) {
    Push-Location (Split-Path -Parent $PSScriptRoot)
    try {
        if (!$settings.REVIEW_CONFIG_KEY) { throw 'Run -Configure first. Preserve existing encryption keys on upgrades.' }
        @{ REVIEW_TOKEN = $settings.REVIEW_TOKEN; REVIEW_CONFIG_KEY = $settings.REVIEW_CONFIG_KEY } | ConvertTo-Json -Compress | & .\node_modules\.bin\wrangler.cmd secret bulk
        if ($LASTEXITCODE -ne 0) { throw 'Could not configure the Worker review credential.' }
    } finally { Pop-Location }
}
if ($Docker) {
    if ($Once) { throw 'Use docker compose run --rm reviewer --once for a single poll.' }
    Push-Location (Split-Path -Parent $PSScriptRoot)
    $oldRoot = $env:DESKTOP_ROOT
    $oldEncoding = $OutputEncoding
    try {
        $env:DESKTOP_ROOT = (Resolve-Path -LiteralPath $DesktopRoot).Path
        & docker compose build reviewer
        if ($LASTEXITCODE -ne 0) { throw 'Reviewer image build failed.' }
        & docker volume create ok-ap-workshop-reviewer-credentials | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Reviewer volume creation failed.' }
        $OutputEncoding = [Text.UTF8Encoding]::new($false)
        $settings | Select-Object WORKSHOP_URL,REVIEW_TOKEN | ConvertTo-Json -Compress | & docker run --rm -i --network none --user 0:0 --read-only `
            --mount type=volume,src=ok-ap-workshop-reviewer-credentials,dst=/run/reviewer `
            --entrypoint python ok-ap-workshop-reviewer:local reviewer/install_config.py
        if ($LASTEXITCODE -ne 0) { throw 'Reviewer credential installation failed.' }
        & docker compose up -d --no-build --force-recreate --wait --wait-timeout 150 reviewer
        if ($LASTEXITCODE -ne 0) { throw 'Check docker compose logs reviewer.' }
    } finally {
        $OutputEncoding = $oldEncoding
        $env:DESKTOP_ROOT = $oldRoot
        Pop-Location
    }
    return
}
if ($Configure -or $PublishToken) { return }
$previous = @{}
try {
    foreach ($name in 'WORKSHOP_URL','REVIEW_TOKEN') {
        $previous[$name] = [Environment]::GetEnvironmentVariable($name)
        [Environment]::SetEnvironmentVariable($name, $settings.$name)
    }
    $runner = Join-Path $PSScriptRoot '..\reviewer\review.py'
    $options = @()
    if ($Once) { $options += '--once' }
    & uv run --directory $DesktopRoot --locked --offline --no-sync --no-env-file python -X utf8 $runner @options
    if ($LASTEXITCODE -ne 0) { throw 'Review service stopped with an error.' }
} finally {
    foreach ($name in $previous.Keys) { [Environment]::SetEnvironmentVariable($name, $previous[$name]) }
}
