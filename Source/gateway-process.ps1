# The runtime folder marks the portable distribution. No global PATH changes.
$SbRoot = Split-Path -Parent $PSScriptRoot
$SbBundledNode = Join-Path $SbRoot 'runtime\node.exe'
$SbPortable = Test-Path -LiteralPath $SbBundledNode -PathType Leaf
$SbWindowsShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
if ($SbPortable) {
  $env:SWITCHBOARD_DATA = Join-Path $SbRoot 'Data'
  foreach ($name in 'NODE_OPTIONS','NODE_PATH','ROUTER_STATE','SWITCHBOARD_TEST_UPSTREAM','SWITCHBOARD_TEST_RATES') {
    [Environment]::SetEnvironmentVariable($name,$null,'Process')
  }
}
function Get-SbNode {
  if ($SbPortable) { return $SbBundledNode }
  return (Get-Command node.exe -ErrorAction Stop).Source
}

# 端口占用不能证明进程归属。所有入口按同一份 runtime.json 查找实例。
$SbData = if ($env:SWITCHBOARD_DATA) { [IO.Path]::GetFullPath($env:SWITCHBOARD_DATA) } else { Join-Path $PSScriptRoot 'data' }
$SbMain = Join-Path $PSScriptRoot 'apps\gateway\src\main.mjs'
$SbTray = Join-Path $PSScriptRoot 'tray.ps1'
$SbRuntime = Join-Path $SbData 'runtime.json'

function Get-SbRuntime {
  try {
    $record = Get-Content -LiteralPath $SbRuntime -Encoding UTF8 -Raw -ErrorAction Stop | ConvertFrom-Json
    if ($record.service -ne 'switchboard' -or !$record.instance -or !$record.pid -or !$record.port) { return }
    $proc = Get-Process -Id $record.pid -ErrorAction Stop
    if ($proc.ProcessName -ne 'node') { return }
    $req = [Net.HttpWebRequest]::Create("http://127.0.0.1:$($record.port)/api/health?local=1")
    $req.Proxy = $null
    $req.Timeout = 2200
    $req.AllowAutoRedirect = $false
    $response = $req.GetResponse()
    try {
      $reader = [IO.StreamReader]::new($response.GetResponseStream())
      $health = $reader.ReadToEnd() | ConvertFrom-Json
    } finally { $response.Dispose() }
    if ($health.service -eq 'switchboard' -and $health.pid -eq $record.pid -and $health.instance -eq $record.instance -and $health.port -eq $record.port) { return $record }
  } catch { return }
}

function Stop-SbGateway {
  $record = Get-SbRuntime
  if (!$record) { return }
  $owned = Get-CimInstance Win32_Process -Filter "ProcessId=$($record.pid)" -ErrorAction SilentlyContinue
  if ($owned.Name -eq 'node.exe' -and $owned.CommandLine.IndexOf($SbMain, [StringComparison]::OrdinalIgnoreCase) -ge 0) {
    Stop-Process -Id $record.pid -ErrorAction Stop
  }
}
