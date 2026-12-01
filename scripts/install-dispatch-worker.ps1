param([switch]$Install)
$ErrorActionPreference = 'Stop'
$taskName = 'ParasOffset-Dispatch-Automatic'
$runner = Join-Path $PSScriptRoot 'run-dispatch-worker.ps1'
$projectRoot = Split-Path -Parent $PSScriptRoot
$shellCommand = (Get-Command powershell.exe -ErrorAction Stop).Source
$taskArguments = '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $runner + '"'
if (-not $Install) {
    [pscustomobject]@{ taskName = $taskName; runner = $runner; workingDirectory = $projectRoot; install = 'Run this script with -Install' } | ConvertTo-Json -Compress
    exit
}
$existing = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
if ($existing) {
    if ($existing.Actions.Count -ne 1 -or $existing.Actions[0].Execute -ne $shellCommand -or $existing.Actions[0].Arguments -ne $taskArguments) {
        throw 'An existing task with this name belongs to a different command. It was not changed.'
    }
} else {
    $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
    $action = New-ScheduledTaskAction -Execute $shellCommand -Argument $taskArguments -WorkingDirectory $projectRoot
    $logon = New-ScheduledTaskTrigger -AtLogOn -User $identity
    $recurring = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 1)
    $settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
    $principal = New-ScheduledTaskPrincipal -UserId $identity -LogonType Interactive -RunLevel Limited
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger @($logon, $recurring) -Settings $settings -Principal $principal -Description 'Process dispatch automatically under the saved company policy, with ERP matching, duplicate guards and readback verification.' | Out-Null
}
Start-ScheduledTask -TaskName $taskName
Get-ScheduledTask -TaskName $taskName | Select-Object TaskName, State | ConvertTo-Json -Compress
