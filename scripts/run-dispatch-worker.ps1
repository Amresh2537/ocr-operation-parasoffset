$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot
$nodeCommand = (Get-Command node.exe -ErrorAction Stop).Source
$logDirectory = Join-Path $projectRoot 'output\dispatch-automatic'
New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
& $nodeCommand (Join-Path $PSScriptRoot 'dispatch-auto-worker.mjs') *>> (Join-Path $logDirectory 'worker.log')
exit $LASTEXITCODE
