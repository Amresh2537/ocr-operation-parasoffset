@echo off
setlocal
echo Removing Paras Tally Bridge auto-start...
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "Unregister-ScheduledTask -TaskName 'Paras Tally Bridge' -Confirm:$false -ErrorAction SilentlyContinue"
echo Auto-start task removed. Existing bridge settings and token were not deleted.
pause
