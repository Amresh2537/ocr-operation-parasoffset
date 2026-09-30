@echo off
setlocal
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required. Install Node.js LTS, then run this file again.
  pause
  exit /b 1
)

echo Installing Paras Tally Bridge auto-start for this Windows user...
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-autostart.ps1"
if errorlevel 1 (
  echo.
  echo Auto-start installation failed. See the PowerShell error above.
  pause
  exit /b 1
)

echo.
echo Setup complete. The bridge will start automatically after Windows login.
echo Open http://127.0.0.1:8787 to configure or check it.
pause

