[CmdletBinding()]
param(
    [Parameter(Mandatory, Position = 0)]
    [string]$Archive,

    [Parameter(Mandatory, Position = 1)]
    [ValidatePattern('^[0-9a-fA-F]{64}$')]
    [string]$Sha256,

    [string]$DesktopRoot
)

$ErrorActionPreference = 'Stop'
if (!$DesktopRoot) {
    $DesktopRoot = Join-Path $PSScriptRoot '..\..\OK-AzurPromilia'
}
$zip = Get-Item -LiteralPath $Archive
if ($zip -isnot [System.IO.FileInfo]) {
    throw 'Select the original ZIP saved from the review page.'
}
$desktop = Get-Item -LiteralPath $DesktopRoot
if (!(Test-Path -LiteralPath (Join-Path $desktop.FullName 'src\workshop\package.py') -PathType Leaf)) {
    throw 'Use -DesktopRoot to select an OK-AzurPromilia checkout with workshop support.'
}

# The validator hashes the same in-memory bytes it inspects. Keep stderr separate from its JSON.
$report = & uv run --directory $desktop.FullName --locked --offline --no-sync --no-env-file python -m src.workshop.package validate $zip.FullName
if ($LASTEXITCODE -ne 0) {
    throw 'Validation failed. Check the archive and the desktop environment (uv sync --locked).'
}
$json = $report -join [Environment]::NewLine
$result = $json | ConvertFrom-Json
if ($result.sha256 -ine $Sha256) {
    throw "SHA-256 mismatch. Review page: $Sha256. Local ZIP: $($result.sha256)."
}
Write-Output $json
