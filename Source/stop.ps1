# 仅停止当前 Switchboard 数据目录所属的托盘和网关。
param([int]$Port = 7861, [switch]$Quiet, [switch]$SkipTray)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'gateway-process.ps1')
if (!$SkipTray) {
  $trayIdFile = Join-Path $SbData 'tray.pid'
  if (Test-Path -LiteralPath $trayIdFile) {
    $trayId = (Get-Content -LiteralPath $trayIdFile -Raw).Trim()
    if ($trayId -match '^\d+$') {
      $proc = Get-CimInstance Win32_Process -Filter "ProcessId=$trayId" -ErrorAction SilentlyContinue
      if ($proc.Name -in @('powershell.exe','pwsh.exe') -and $proc.CommandLine.IndexOf($SbTray, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
        Stop-Process -Id $proc.ProcessId
      }
    }
  }
}
Stop-SbGateway
Start-Sleep -Milliseconds 350
if (Get-SbRuntime) { Write-Error '网关仍在运行，请检查进程归属和日志。'; exit 1 }
if (!$Quiet) { Write-Output 'Switchboard 已停止。' }
