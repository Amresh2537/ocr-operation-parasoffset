param(
    [Parameter(Mandatory = $true)][string]$RunDirectory,
    [int]$ExistingPid = 0
)
$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot
$resolvedRun = [IO.Path]::GetFullPath($RunDirectory)
$allowedOutput = [IO.Path]::GetFullPath((Join-Path $projectRoot 'output')) + [IO.Path]::DirectorySeparatorChar
if (-not $resolvedRun.StartsWith($allowedOutput, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Recheck directory must be inside this workspace output directory.'
}
$statusPath = Join-Path $resolvedRun 'status.json'
$logPath = Join-Path $resolvedRun 'continuation.log'
if ($ExistingPid -gt 0) {
    $existing = Get-Process -Id $ExistingPid -ErrorAction SilentlyContinue
    if ($existing) { $existing.WaitForExit() }
}
$nodeCommand = (Get-Command node.exe -ErrorAction Stop).Source
for ($attempt = 0; $attempt -lt 3; $attempt++) {
    $status = Get-Content -LiteralPath $statusPath -Raw | ConvertFrom-Json
    if ($status.status -eq 'COMPLETED') { exit 0 }
    & $nodeCommand (Join-Path $PSScriptRoot 'recheck-all-dispatch-rules.mjs') --resume $resolvedRun *>> $logPath
    if ($LASTEXITCODE -eq 0) { exit 0 }
    Start-Sleep -Seconds 10
}
exit 1
