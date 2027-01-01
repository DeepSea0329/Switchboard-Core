@echo off
setlocal
set "NODE_OPTIONS="
set "NODE_PATH="
set "NODE_COMPILE_CACHE="
set "NODE_EXTRA_CA_CERTS="
set "NODE_TLS_REJECT_UNAUTHORIZED="
set "NODE_USE_ENV_PROXY="
set "SB_NODE=%~dp0..\..\runtime\node.exe"
if not exist "%SB_NODE%" (
  echo Extract Plugins into the Switchboard-Core folder first.
  if /i not "%~1"=="--quiet" pause
  exit /b 1
)
"%SB_NODE%" "%~dp0setup.mjs" install
set "result=%errorlevel%"
if /i not "%~1"=="--quiet" pause
exit /b %result%
