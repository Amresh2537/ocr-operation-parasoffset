$ErrorActionPreference = "Stop"

$taskName = "Paras Tally Bridge"
$bridgeRoot = (Resolve-Path $PSScriptRoot).Path
$nodePath = (Get-Command node -ErrorAction Stop).Source
$userId = "$env:USERDOMAIN\$env:USERNAME"

$action = New-ScheduledTaskAction `
  -Execute $nodePath `
  -Argument "server.mjs" `
  -WorkingDirectory $bridgeRoot

$trigger = New-ScheduledTaskTrigger -AtLogOn -User $userId
$principal = New-ScheduledTaskPrincipal -UserId $userId -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet `
  -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries `
  -ExecutionTimeLimit (New-TimeSpan -Days 3650) `
  -MultipleInstances IgnoreNew `
  -RestartCount 3 `
  -RestartInterval (New-TimeSpan -Minutes 1)

Register-ScheduledTask `
  -TaskName $taskName `
  -Action $action `
  -Trigger $trigger `
  -Principal $principal `
  -Settings $settings `
  -Description "Starts the local Paras Tally bridge when this Windows user signs in." `
  -Force | Out-Null

Start-ScheduledTask -TaskName $taskName
Start-Sleep -Seconds 2

$task = Get-ScheduledTask -TaskName $taskName
Write-Host ""
Write-Host "Paras Tally Bridge auto-start is installed." -ForegroundColor Green
Write-Host "Task state: $($task.State)"
Write-Host "Local panel: http://127.0.0.1:8787"
Write-Host "Bridge folder: $bridgeRoot"
