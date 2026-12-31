@echo off
rem Stop only this installation of Switchboard Core.
pwsh -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Source\stop.ps1"
if errorlevel 1 pause
