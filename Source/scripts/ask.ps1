#requires -Version 7.0
# 在独立配置中运行现有命令行客户端，不覆盖用户的默认模型、凭据或 profile。
param(
  [Parameter(Mandatory, Position=0)][ValidateNotNullOrEmpty()][string]$Prompt,
  [ValidateSet('Claude','DSH')][string]$Client = 'Claude'
)
$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'gateway-process.ps1')
$gateway = Get-SbRuntime
if (!$gateway) { throw '请先启动 Switchboard。' }
$base = "http://127.0.0.1:$($gateway.port)"
$health = Invoke-RestMethod "$base/api/health" -NoProxy -TimeoutSec 12 -MaximumRedirection 0
if (!$health.freeLock -or !$health.ready) { throw '当前没有可核验的免费路由，已停止请求。' }

$clientRoot = if ($env:SWITCHBOARD_CLIENT_HOME) { [IO.Path]::GetFullPath($env:SWITCHBOARD_CLIENT_HOME) } else { Join-Path $SbData 'clients\switchboard-local' }
$work = Join-Path $clientRoot 'workspace'
New-Item -ItemType Directory -Force -Path $work | Out-Null
$start = [Diagnostics.ProcessStartInfo]::new()
$start.WorkingDirectory = $work
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
$start.RedirectStandardInput = $true
$start.StandardInputEncoding = [Text.UTF8Encoding]::new($false)
$start.Environment['NO_PROXY'] = 'localhost,127.0.0.1,::1'
$start.Environment['DO_NOT_TRACK'] = '1'
$start.Environment['DISABLE_TELEMETRY'] = '1'
$patch = $null
if ($Client -eq 'Claude') {
  # 默认启动器损坏时，可直接使用 Anthropic 已签名的同机版本文件，无需修改 PATH。
  $primary = (Get-Command claude.exe -ErrorAction SilentlyContinue).Source
  $installed = Join-Path $env:USERPROFILE '.local\share\claude\versions'
  $versions = Get-ChildItem -LiteralPath $installed -File -ErrorAction SilentlyContinue |
    Where-Object Name -Match '^\d+\.\d+\.\d+$' | Sort-Object { [version]$_.Name } -Descending
  foreach ($exe in (@($primary) + @($versions.FullName))) {
    if (!$exe) { continue }
    $sig = Get-AuthenticodeSignature -LiteralPath $exe
    if ($sig.Status -eq 'Valid' -and $sig.SignerCertificate.Subject -match 'Anthropic') {
      $start.FileName = $exe
      break
    }
  }
  if (!$start.FileName) { throw '找不到签名有效的 Claude Code。' }
  foreach ($name in @($start.Environment.Keys)) {
    if ($name -match '^(ANTHROPIC_|CLAUDE_|AWS_BEARER_TOKEN_BEDROCK)') { [void]$start.Environment.Remove($name) }
  }
  $start.Environment['CLAUDE_CONFIG_DIR'] = Join-Path $clientRoot 'claude'
  $start.Environment['ANTHROPIC_DEFAULT_HAIKU_MODEL'] = 'auto-free'
  $start.Environment['ANTHROPIC_DEFAULT_SONNET_MODEL'] = 'auto-free'
  $start.Environment['ANTHROPIC_DEFAULT_OPUS_MODEL'] = 'auto-free'
  $start.Environment['ANTHROPIC_BASE_URL'] = $base
  $start.Environment['ANTHROPIC_API_KEY'] = 'sb-local'
  $start.Environment['ANTHROPIC_MODEL'] = 'auto-free'
  $start.Environment['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'] = '1'
  $start.Environment['DISABLE_AUTOUPDATER'] = '1'
  $start.Environment['ANTHROPIC_CUSTOM_HEADERS'] = 'X-Client: Claude Code'
  $argv = @('-p','--bare','--model','auto-free','--no-session-persistence','--strict-mcp-config','--tools','','--disable-slash-commands','--system-prompt','Answer the user directly. No tools.','--output-format','text')
} else {
  $cli = Get-Command dsh.cmd -All -ErrorAction SilentlyContinue |
    ForEach-Object { Join-Path (Split-Path -Parent $_.Source) 'node_modules\@deepseek-ai\dsh\lib\bin.js' } |
    Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
  if (!$cli) { throw '没有找到全局 npm 安装的 DSH。' }
  $start.FileName = (Get-Command node.exe).Source
  $start.Environment['DSH_HOME'] = Join-Path $clientRoot 'dsh'
  $start.Environment['DSH_DISABLE_TELEMETRY'] = '1'
  $start.Environment['SWITCHBOARD_API_KEY'] = 'sb-local'
  $patch = Join-Path $clientRoot ("sb-" + [guid]::NewGuid().ToString('N') + ".yml")
  $template = Get-Content -Raw -Encoding utf8 -LiteralPath (Join-Path $PSScriptRoot 'dsh-switchboard.yml')
  $template.Replace('http://127.0.0.1:7861/v1', "$base/v1") | Set-Content -LiteralPath $patch -Encoding utf8NoBOM
  $argv = @($cli,'--profile','headless','--patch',$patch,'--permission-mode','read-only','--approval-policy','never','-')
}
foreach ($arg in $argv) { $start.ArgumentList.Add($arg) }
try {
  $proc = [Diagnostics.Process]::Start($start)
  $proc.StandardInput.WriteLine($Prompt)
  $proc.StandardInput.Close()
  if (!$proc.WaitForExit(150000)) { $proc.Kill($true); throw '客户端超时。' }
  if ($proc.ExitCode) { throw "客户端退出码 $($proc.ExitCode)" }
} finally {
  if ($patch -and (Test-Path -LiteralPath $patch)) { Remove-Item -LiteralPath $patch }
}
