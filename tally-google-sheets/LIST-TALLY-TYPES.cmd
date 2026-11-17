@echo off
cd /d "%~dp0"
node exporter.mjs --list-types
pause
