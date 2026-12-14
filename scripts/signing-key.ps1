param([switch]$Initialize, [switch]$Publish)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$directory = Join-Path $env:LOCALAPPDATA 'OK-AP-Workshop'
$path = Join-Path $directory 'signing.dpapi'
$scope = [Security.Cryptography.DataProtectionScope]::CurrentUser
if ($Initialize -and !(Test-Path -LiteralPath $path)) {
    [IO.Directory]::CreateDirectory($directory) | Out-Null
    $json = node -e "const c=require('node:crypto'), k=c.generateKeyPairSync('ed25519'); process.stdout.write(JSON.stringify({SIGNING_KEY:k.privateKey.export({format:'der',type:'pkcs8'}).toString('base64'),PUBLIC_KEY:k.publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('base64')}))"
    if ($LASTEXITCODE -ne 0) { throw 'Key generation failed' }
    $protected = [Security.Cryptography.ProtectedData]::Protect([Text.Encoding]::UTF8.GetBytes($json), $null, $scope)
    $stream = [IO.File]::Open($path, 'CreateNew', 'Write', 'None')
    try { $stream.Write($protected, 0, $protected.Length) } finally { $stream.Dispose() }
}
if (!(Test-Path -LiteralPath $path)) { throw 'Initialize the signing key on the deployment machine first.' }
$bytes = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($path), $null, $scope)
$keys = [Text.Encoding]::UTF8.GetString($bytes) | ConvertFrom-Json
Write-Output "Public signing key: $($keys.PUBLIC_KEY)"
if ($Publish) {
    $payload = @{
        SIGNING_KEY = $keys.SIGNING_KEY
        PUBLIC_KEY = $keys.PUBLIC_KEY
    }
    Push-Location (Split-Path -Parent $PSScriptRoot)
    try {
        $payload | ConvertTo-Json -Compress | & .\node_modules\.bin\wrangler.cmd secret bulk
        if ($LASTEXITCODE -ne 0) { throw 'Worker secret upload failed.' }
    } finally {
        $payload.Clear()
        Pop-Location
    }
}
