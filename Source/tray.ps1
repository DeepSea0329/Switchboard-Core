<#
  Switchboard Tray — 本机托盘宿主（零依赖：PowerShell + WinForms）。
  职责：监控/启动/停止网关进程，打开控制台，开机自启开关，异常自动重启，退出清理。
  用法：Start Switchboard.cmd -> Source/start.ps1 -> 本脚本（tray）
#>
param(
  [int]$Port = 7861,
  [string]$Root = ""
)
$ErrorActionPreference = "Continue"
$Here = $PSScriptRoot
. (Join-Path $Here 'gateway-process.ps1')
if (-not $Root) { $Root = Split-Path -Parent $Here }
$Gateway = $SbMain
$LogDir = $SbData
if ($env:SWITCHBOARD_PORT) { $Port = [int]$env:SWITCHBOARD_PORT }
$Log = Join-Path $LogDir "gateway.log"
$script:Port = $Port
$Url = "http://127.0.0.1:$script:Port/"
New-Item -ItemType Directory -Force $LogDir | Out-Null

Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$script:gatewayProc = $null
function Update-Port {
  $record = Get-SbRuntime
  if (!$record) { return $false }
  $script:Port = [int]$record.port
  $script:Url = "http://127.0.0.1:$($record.port)/"
  $script:gatewayProc = Get-Process -Id $record.pid -ErrorAction SilentlyContinue
  return $true
}
function Start-Gateway {
  if (Update-Port) { return }
  if ($script:gatewayProc -and !$script:gatewayProc.HasExited) { return }
  try {
    $node = Get-SbNode
    $script:gatewayProc = Start-Process -FilePath $node -ArgumentList ('"{0}"' -f $Gateway) -WorkingDirectory $Root -WindowStyle Hidden -PassThru -RedirectStandardOutput (Join-Path $LogDir 'gateway.out.log') -RedirectStandardError (Join-Path $LogDir 'gateway.err.log') -ErrorAction Stop
    Write-TrayLog ("网关已启动 PID=" + $script:gatewayProc.Id)
  } catch { Write-TrayLog $_.Exception.Message }
}
function Stop-Gateway {
  Stop-SbGateway
  $script:gatewayProc = $null
}
function Write-TrayLog([string]$m) {
  try { Add-Content -LiteralPath $Log -Value ("[{0}] {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm:ss'), $m) -Encoding utf8 } catch {}
}

# 每个数据目录只运行一个托盘。
$hasher = [Security.Cryptography.SHA256]::Create()
$tag = [BitConverter]::ToString($hasher.ComputeHash([Text.Encoding]::UTF8.GetBytes($LogDir.ToLowerInvariant()))).Replace('-', '').Substring(0,20)
$hasher.Dispose()
$mutex = New-Object System.Threading.Mutex($false, "Local\SwitchboardTray-$tag")
try { $gotLock = $mutex.WaitOne(0, $false) } catch [System.Threading.AbandonedMutexException] { $gotLock = $true }
if (!$gotLock) { $mutex.Dispose(); exit 0 }
Set-Content -LiteralPath (Join-Path $LogDir 'tray.pid') -Value $PID -Encoding ascii

# 托盘图标（用系统盾牌图标，无需资源文件）
# 优先用自带图标（Source/assets/switchboard.ico），缺失时退回系统盾牌
$iconPath = Join-Path $Here "assets\switchboard.ico"
$icon = if (Test-Path $iconPath) { try { New-Object System.Drawing.Icon($iconPath) } catch { [System.Drawing.SystemIcons]::Shield } } else { [System.Drawing.SystemIcons]::Shield }
$menu = New-Object System.Windows.Forms.ContextMenuStrip
$miOpen = $menu.Items.Add("打开 Switchboard Core")
$miClients = $menu.Items.Add("打开客户端")
$launchers = [ordered]@{ codex = 'Codex'; claude = 'Claude Code'; opencode = 'OpenCode'; dsh = 'DSH' }
foreach ($clientId in $launchers.Keys) {
  $item = $miClients.DropDownItems.Add($launchers[$clientId] + '…')
  $item.Tag = $clientId
  $item.add_Click({ param($sender,$eventArgs) Open-SbClient -Client $sender.Tag })
}
[void]$menu.Items.Add((New-Object System.Windows.Forms.ToolStripSeparator))
$miRestart = $menu.Items.Add("重启网关")
$miLog = $menu.Items.Add("查看日志")
$miAuto = $menu.Items.Add("开机自启") ; $miAuto.CheckOnClick = $true
$miStop = $menu.Items.Add("停止并退出")

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Icon = $icon
$tray.Text = "Switchboard Core"
$tray.Visible = $true
$tray.ContextMenuStrip = $menu

# 开机自启状态
$runKey = "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run"
$regName = "SwitchboardCore"
$autoOn = $null -ne (Get-ItemProperty -Path $runKey -Name $regName -ErrorAction SilentlyContinue)
$miAuto.Checked = $autoOn

# 仅由本机用户点击托盘触发。脚本与客户端固定，目录只用作工作目录，不拼接进命令。
function Open-SbClient {
  param([ValidateSet('codex','claude','opencode','dsh')][string]$Client)
  if (!(Update-Port)) { Show-Balloon '网关正在启动，请稍后重试'; return }
  $entry = Join-Path $Here 'scripts\connect.ps1'
  $shell = $SbWindowsShell
  if (!$shell -or !(Test-Path -LiteralPath $entry -PathType Leaf)) {
    Show-Balloon '未找到 Windows PowerShell 或本机接入脚本'
    return
  }
  $picker = New-Object System.Windows.Forms.FolderBrowserDialog
  $picker.Description = '选择 ' + $launchers[$Client] + ' 的工作文件夹'
  $picker.ShowNewFolderButton = $false
  try {
    if ($picker.ShowDialog() -ne [System.Windows.Forms.DialogResult]::OK) { return }
    if (!(Test-Path -LiteralPath $picker.SelectedPath -PathType Container)) { Show-Balloon '无法访问所选文件夹'; return }
    $launchArgs = '-NoLogo -NoProfile -ExecutionPolicy Bypass -File "{0}" -Client {1}' -f $entry,$Client
    Start-Process -FilePath $shell -ArgumentList $launchArgs -WorkingDirectory $picker.SelectedPath -WindowStyle Normal -ErrorAction Stop
  } catch {
    Write-TrayLog ('客户端启动失败 ' + $Client + ' ' + $_.Exception.Message)
    Show-Balloon '客户端启动失败，请查看 Switchboard 日志'
  } finally { $picker.Dispose() }
}

function Open-SbWindow { if (Update-Port) { Start-Process -FilePath $script:Url } else { Show-Balloon "网关正在启动" } }
$miOpen.add_Click({ Open-SbWindow })
$miRestart.add_Click({ Stop-Gateway; Start-Sleep 1; Start-Gateway; Show-Balloon "网关已重启" })
$miLog.add_Click({ Start-Process notepad.exe -ArgumentList ('"{0}"' -f $Log) })
$miStop.add_Click({
  if ([System.Windows.Forms.MessageBox]::Show("停止网关并退出 Switchboard？","Switchboard",4) -eq "Yes") { $script:exiting = $true; $tray.Visible = $false; $tray.Dispose(); [System.Windows.Forms.Application]::Exit() }
})
$miAuto.add_Click({
  if ($miAuto.Checked) {
    if ($SbPortable) {
      $startCmd = '"{0}" --no-browser' -f (Join-Path $Root 'Switchboard Core.exe')
    } else {
      $startCmd = '"{0}" -NoProfile -WindowStyle Hidden -STA -ExecutionPolicy Bypass -File "{1}"' -f $SbWindowsShell,$SbTray
    }
    Set-ItemProperty -Path $runKey -Name $regName -Value $startCmd
    Show-Balloon "已启用开机自启"
  } else {
    Remove-ItemProperty -Path $runKey -Name $regName -ErrorAction SilentlyContinue
    Show-Balloon "已关闭开机自启"
  }
})
function Show-Balloon([string]$t) { $tray.ShowBalloonTip(2500, "Switchboard", $t, [System.Windows.Forms.ToolTipIcon]::Info) }

$tray.add_DoubleClick({ Open-SbWindow })
$tray.add_MouseClick({ if ($_.Button -eq "Left") { Open-SbWindow } })

Start-Gateway
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 4000
$timer.add_Tick({
  if (Update-Port) {
    $tray.Text = "Switchboard Core — 运行中 :$script:Port"
  } else {
    $tray.Text = 'Switchboard Core — 等待网关'
    if (!$script:gatewayProc -or $script:gatewayProc.HasExited) {
      Write-TrayLog '网关异常退出，正在重启'
      Start-Gateway
    }
  }
})
$timer.Start()

Write-TrayLog "tray started, root=$Root"
[System.Windows.Forms.Application]::Run()
Stop-Gateway
try { $mutex.ReleaseMutex() } catch {}
$mutex.Dispose()
