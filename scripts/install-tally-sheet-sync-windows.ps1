param([string]$SpreadsheetId, [switch]$Install)
$ErrorActionPreference = 'Stop'
$projectRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $SpreadsheetId) {
  $previous = Join-Path $projectRoot 'output/tally-sheet-sync-20261121/last-sync.json'
  if (Test-Path -LiteralPath $previous) { $SpreadsheetId = (Get-Content -LiteralPath $previous -Raw | ConvertFrom-Json).spreadsheetId }
}
if ($SpreadsheetId -notmatch '^[\w-]{10,}$') { throw 'A valid source ID is required.' }
$nodeExecutable = (Get-Command node.exe -ErrorAction Stop).Source
$taskName = 'ParasOffset-Automatic-Source-Sync'
$logDirectory = Join-Path $projectRoot 'output/tally-sheet-sync-20261121'
$runnerPath = Join-Path $projectRoot 'scripts/run-tally-sheet-sync-windows.ps1'
$arguments = '-NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File "{0}" -ProjectRoot "{1}" -NodeExecutable "{2}" -SpreadsheetId "{3}"' -f $runnerPath, $projectRoot, $nodeExecutable, $SpreadsheetId
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -Argument $arguments -WorkingDirectory $projectRoot
$userName = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $userName
$principal = New-ScheduledTaskPrincipal -UserId $userName -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -Hidden -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
$task = New-ScheduledTask -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Receive new and updated source documents while logged in. Source import only; no ERP posting.'
New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null
$preparedPath = Join-Path $logDirectory 'automatic-sync-task.xml'
$task | Export-ScheduledTask | Set-Content -LiteralPath $preparedPath -Encoding Unicode
if (-not $Install) { Write-Output "Prepared: $preparedPath"; exit 0 }
$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing -and ($existing.Actions.Arguments -notcontains $arguments)) { throw 'An existing task uses different settings. Review it before replacing it.' }
if ($existing.State -eq 'Running') { Write-Output 'Automatic sync task is already running.'; exit 0 }
$unmanaged = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -match 'sync-tally-sheet\.mjs' -and $_.CommandLine -match '\-\-watch' }
if ($unmanaged) { throw 'An existing automatic importer is running. No second worker was started.' }
Register-ScheduledTask -TaskName $taskName -InputObject $task -Force | Out-Null
Start-ScheduledTask -TaskName $taskName
Get-ScheduledTask -TaskName $taskName | Select-Object TaskName, State
