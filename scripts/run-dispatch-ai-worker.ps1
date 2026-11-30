$ErrorActionPreference = 'Stop'
$projectRoot = Split-Path -Parent $PSScriptRoot
Set-Location -LiteralPath $projectRoot
$nodeCommand = (Get-Command node.exe -ErrorAction Stop).Source
$logDirectory = Join-Path $projectRoot 'output\dispatch-ai'
New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
& $nodeCommand (Join-Path $PSScriptRoot 'dispatch-ai-worker.mjs') *>> (Join-Path $logDirectory 'worker.log')
exit $LASTEXITCODE
