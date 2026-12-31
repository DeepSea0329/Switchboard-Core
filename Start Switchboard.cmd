@echo off
pwsh -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%~dp0Source\start.ps1"
if errorlevel 1 pause