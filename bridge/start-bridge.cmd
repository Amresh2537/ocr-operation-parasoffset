@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is required. Install the current Node.js LTS release, then run this file again.
  pause
  exit /b 1
)
echo Starting Paras Tally Bridge...
start "" http://127.0.0.1:8787
node server.mjs
pause
