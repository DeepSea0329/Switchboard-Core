# Switchboard 本机入口。-NoBrowser 用于后台启动及验收。
param([switch]$NoTray, [switch]$NoBrowser)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'gateway-process.ps1')

function Open-SbConsole($record) {
  $url = "http://127.0.0.1:$($record.port)/"
  Write-Output "Switchboard $url (PID $($record.pid))"
  if (!$NoBrowser) { Start-Process -FilePath $url }
}

$running = Get-SbRuntime
if ($running) { Open-SbConsole $running; exit 0 }

$root = Split-Path -Parent $PSScriptRoot
if ($NoTray) {
  $node = (Get-Command node.exe).Source
  $child = Start-Process -FilePath $node -ArgumentList ('"{0}"' -f $SbMain) -WorkingDirectory $root -WindowStyle Hidden -PassThru
} else {
  $child = Start-Process -FilePath powershell.exe -ArgumentList ('-NoLogo -NoProfile -STA -ExecutionPolicy Bypass -File "{0}"' -f $SbTray) -WorkingDirectory $root -WindowStyle Hidden -PassThru
}
$until = [DateTime]::UtcNow.AddSeconds(25)
do {
  Start-Sleep -Milliseconds 300
  $running = Get-SbRuntime
  if ($running) {
    Open-SbConsole $running
    if ($NoTray -and $running.pid -eq $child.Id) { $child.WaitForExit() }
    exit 0
  }
} while ([DateTime]::UtcNow -lt $until)
Write-Error "Switchboard 启动超时，请检查 $SbData\gateway.err.log"
exit 1
