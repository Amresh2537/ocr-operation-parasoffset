param(
  [Parameter(Mandatory=$true)][string]$ProjectRoot,
  [Parameter(Mandatory=$true)][string]$NodeExecutable,
  [Parameter(Mandatory=$true)][ValidatePattern('^[\w-]{10,}$')][string]$SpreadsheetId
)
$ErrorActionPreference = 'Stop'
$logDirectory = Join-Path $ProjectRoot 'output/tally-sheet-sync-20261121'
New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
$scriptPath = Join-Path $ProjectRoot 'scripts/sync-tally-sheet.mjs'
$workerArguments = @(('"{0}"' -f $scriptPath), "--spreadsheet=$SpreadsheetId", '--limit=100', '--apply', '--watch', '--interval-ms=14400000')
$worker = Start-Process -FilePath $NodeExecutable -ArgumentList $workerArguments -WorkingDirectory $ProjectRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $logDirectory 'worker.stdout.log') -RedirectStandardError (Join-Path $logDirectory 'worker.stderr.log') -Wait -PassThru
exit $worker.ExitCode
