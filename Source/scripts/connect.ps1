#requires -Version 5.1
# 只启动本机已有的客户端。所有环境变量只对本次子进程生效。
param(
  [Parameter(Mandatory, Position=0)]
  [ValidateSet('codex','claude','opencode','dsh')][string]$Client,
  [switch]$Check,
  [switch]$TestConnection
)
$ErrorActionPreference = 'Stop'
if ($Check -and $TestConnection) { throw '安装检查与实时验证需分别执行。' }
$Client = $Client.ToLowerInvariant()
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'gateway-process.ps1')
$runtime = Get-SbRuntime
if (!$runtime) { throw '请先启动 Switchboard。' }
$origin = "http://127.0.0.1:$($runtime.port)"
$root = "$origin/clients/$Client"
# Only call the local gateway, with no system proxy or redirects.
function Get-SbLocalJson([string]$Path) {
  $req = [Net.HttpWebRequest]::Create($Path)
  $req.Proxy = $null
  $req.Timeout = 12000
  $req.AllowAutoRedirect = $false
  $res = $req.GetResponse()
  try {
    $reader = [IO.StreamReader]::new($res.GetResponseStream(),[Text.Encoding]::UTF8)
    return ($reader.ReadToEnd() | ConvertFrom-Json)
  } finally { $res.Dispose() }
}
# Framework ProcessStartInfo has no ArgumentList. Quote for the Windows
# command-line parser without introducing another shell.
function ConvertTo-SbArgument([string]$Value) {
  return '"' + (($Value -replace '(\\*)"', '$1$1\"') -replace '(\\+)$', '$1$1') + '"'
}
$routes = Get-SbLocalJson "$origin/api/client-routes"
$health = Get-SbLocalJson "$origin/api/health"
if (!$routes.available -or $routes.broken -or !$health.freeLock -or !$health.ready -or !$health.verifiedFree) { throw '没有可用的免费客户端入口。' }
$profile = $routes.clients | Where-Object id -EQ $Client
if (!$profile -or $profile.path -ne "/clients/$Client") { throw '入口和客户端不一致。' }
$models = Get-SbLocalJson "$root/v1/models"
if ('auto-free' -notin $models.data.id) { throw '无法读取免费模型。' }

$homeDir = Join-Path $SbData "clients\session-$Client"
if ($TestConnection) {
  # 仅在显式验收时运行一条固定的连通性测试。与日常会话隔离。
  $homeDir = Join-Path $SbData ("clients\check-" + $Client + "-" + [guid]::NewGuid().ToString('N'))
  $testWork = Join-Path $homeDir 'empty'
  New-Item -ItemType Directory -Path $testWork -Force | Out-Null
  $testText = 'Return the single word GREEN. No tools, no files, no commands.'
}
$start = [Diagnostics.ProcessStartInfo]::new()
$start.WorkingDirectory = (Get-Location).Path
$start.UseShellExecute = $false
$vars = $start.Environment
$sbArgs = [Collections.Generic.List[string]]::new()
if ($TestConnection) {
  $start.WorkingDirectory = $testWork
  $start.CreateNoWindow = $true
  $start.RedirectStandardInput = $true
  if ($PSVersionTable.PSVersion.Major -ge 7) { $start.StandardInputEncoding = [Text.UTF8Encoding]::new($false) }
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  foreach ($key in @($vars.Keys)) {
    if ($key -match '(?i)(_API_KEY|_AUTH_TOKEN|_ACCESS_TOKEN|_BASE_URL|_PROXY)$|^(OPENAI|ANTHROPIC|OPENCODE|CODEX|DEEPSEEK|DSH|CLAUDE)_') { [void]$vars.Remove($key) }
  }
}
$vars['NO_PROXY'] = 'localhost,127.0.0.1,::1'
$vars['SWITCHBOARD_API_KEY'] = 'sb-local'
$vars['DISABLE_TELEMETRY'] = '1'
$vars['DO_NOT_TRACK'] = '1'
$checkArgs = @('--version')
function Find-SbNodeTool([string]$Name,[string]$Package) {
  $path = Get-Command "$Name.cmd" -All -ErrorAction SilentlyContinue |
    ForEach-Object { Join-Path (Split-Path -Parent $_.Source) "node_modules\$Package" } |
    Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
  if (!$path) { throw "未检测到 npm 安装的 $Name 客户端。" }
  $start.FileName = Get-SbNode
  $sbArgs.Add($path)
}
switch ($Client) {
  'codex' {
    Find-SbNodeTool 'codex' '@openai\codex\bin\codex.js'
    $vars['CODEX_HOME'] = $homeDir
    $vars['CODEX_DISABLE_UPDATE_CHECK'] = '1'
    foreach ($key in 'OPENAI_BASE_URL','OPENAI_API_KEY','CODEX_API_KEY','CODEX_AUTH_TOKEN') { [void]$vars.Remove($key) }
    $argv = @('-c','model_provider="switchboard"','-c','model_providers.switchboard.name="Switchboard"',
      '-c',('model_providers.switchboard.base_url="{0}/v1"' -f $root),
      '-c','model_providers.switchboard.env_key="SWITCHBOARD_API_KEY"',
      '-c','model_providers.switchboard.wire_api="responses"','-m','auto-free')
    if ($TestConnection) {
      $argv = @('exec') + $argv + @('--sandbox','read-only','--skip-git-repo-check','--ephemeral','--ignore-user-config','--ignore-rules','--color','never','--json','-')
    }
  }
  'claude' {
    $primary = (Get-Command claude.exe -ErrorAction SilentlyContinue).Source
    $versions = Get-ChildItem -LiteralPath (Join-Path $env:USERPROFILE '.local\share\claude\versions') -File -ErrorAction SilentlyContinue |
      Where-Object Name -Match '^\d+\.\d+\.\d+$' | Sort-Object { [version]$_.Name } -Descending
    foreach ($exe in (@($primary) + @($versions.FullName))) {
      if (!$exe) { continue }
      $sig = Get-AuthenticodeSignature -LiteralPath $exe
      if ($sig.Status -eq 'Valid' -and $sig.SignerCertificate.Subject -match 'Anthropic') { $start.FileName = $exe; break }
    }
    if (!$start.FileName) { throw '未找到签名有效的 Claude Code。' }
    foreach ($key in @($vars.Keys)) {
      if ($key -match '^(ANTHROPIC_|CLAUDE_|AWS_BEARER_TOKEN_BEDROCK)') { [void]$vars.Remove($key) }
    }
    $vars['CLAUDE_CONFIG_DIR'] = $homeDir
    $vars['ANTHROPIC_BASE_URL'] = $root
    $vars['ANTHROPIC_API_KEY'] = 'sb-local'
    $vars['ANTHROPIC_MODEL'] = 'auto-free'
    $vars['CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC'] = '1'
    $vars['DISABLE_AUTOUPDATER'] = '1'
    $argv = @('--bare','--model','auto-free')
    if ($TestConnection) {
      $argv += @('-p','--no-session-persistence','--strict-mcp-config','--tools','','--disable-slash-commands','--system-prompt','Answer the user directly. No tools.','--output-format','text')
    }
  }
  'opencode' {
    $cli = Get-ChildItem -LiteralPath (Join-Path $env:APPDATA 'ai.opencode.desktop\cli') -Directory -ErrorAction SilentlyContinue |
      Where-Object Name -Match '^\d+\.\d+\.\d+-x64$' |
      Sort-Object { [version]($_.Name -replace '-x64$','') } -Descending |
      ForEach-Object { Join-Path $_.FullName 'opencode-cli.exe' } |
      Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1
    if (!$cli) { $cli = (Get-Command opencode.exe -ErrorAction Stop).Source }
    $start.FileName = $cli
    $vars['OPENCODE_DISABLE_AUTOUPDATE'] = '1'
    $vars['OPENCODE_DISABLE_MODELS_FETCH'] = '1'
    $vars['OPENCODE_DISABLE_PROJECT_CONFIG'] = '1'
    $vars['OPENCODE_CONFIG_DIR'] = $homeDir
    foreach ($var in 'XDG_CONFIG_HOME','XDG_DATA_HOME','XDG_CACHE_HOME','XDG_STATE_HOME') { $vars[$var] = Join-Path $homeDir $var }
    [void]$vars.Remove('OPENCODE_CONFIG')
    $vars['OPENCODE_CONFIG_CONTENT'] = @{
      model='switchboard/auto-free'; small_model='switchboard/auto-free'; enabled_providers=@('switchboard')
      provider=@{ switchboard=@{ name='Switchboard'; npm='@ai-sdk/openai-compatible'
        options=@{ baseURL="$root/v1"; apiKey='sb-local' }; models=@{ 'auto-free'=@{ name='Switchboard' } } } }
    } | ConvertTo-Json -Depth 8 -Compress
    $argv = @('--standalone')
    if ($TestConnection) {
      $cfg = $vars['OPENCODE_CONFIG_CONTENT'] | ConvertFrom-Json
      $cfg | Add-Member -NotePropertyName permission -NotePropertyValue 'deny'
      $cfg | Add-Member -NotePropertyName share -NotePropertyValue 'disabled'
      $vars['OPENCODE_CONFIG_CONTENT'] = $cfg | ConvertTo-Json -Depth 8 -Compress
      $argv = @('run','--standalone','--format','json','--title','Switchboard check','--model','switchboard/auto-free',$testText)
    }
  }
  'dsh' {
    Find-SbNodeTool 'dsh' '@deepseek-ai\dsh\lib\bin.js'
    $vars['DSH_HOME'] = $homeDir
    $vars['DSH_DISABLE_TELEMETRY'] = '1'
    $file = Join-Path $homeDir 'switchboard.yml'
    if (!$Check) {
      New-Item -ItemType Directory -Force -Path $homeDir | Out-Null
      $template = Get-Content -Raw -Encoding utf8 -LiteralPath (Join-Path $PSScriptRoot 'dsh-switchboard.yml')
      [IO.File]::WriteAllText($file,$template.Replace('http://127.0.0.1:7861/v1', "$root/v1"),[Text.UTF8Encoding]::new($false))
    }
    $argv = @('--profile','tui','--patch',$file)
    if ($TestConnection) {
      $argv = @('--profile','headless','--patch',$file,'--permission-mode','read-only','--approval-policy','never','-')
    }
    $checkArgs = @('--help')
  }
}
if ($Check) {
  $argv = $checkArgs
  $start.RedirectStandardOutput = $true
}
New-Item -ItemType Directory -Force -Path $homeDir | Out-Null
foreach ($arg in $argv) { $sbArgs.Add($arg) }
$start.Arguments = ($sbArgs | ForEach-Object { ConvertTo-SbArgument $_ }) -join " "
$since = [DateTimeOffset]::UtcNow
$proc = [Diagnostics.Process]::Start($start)
if ($TestConnection) {
  $output = $proc.StandardOutput.ReadToEndAsync()
  $errors = $proc.StandardError.ReadToEndAsync()
  if ($Client -ne 'opencode') { $proc.StandardInput.WriteLine($testText) }
  $proc.StandardInput.Close()
  if (!$proc.WaitForExit(95000)) { $proc.Kill(); throw "$Client 验证超时" }
  $reply = $output.GetAwaiter().GetResult()
  $detail = $errors.GetAwaiter().GetResult()
  $calls = @(Get-SbLocalJson "$origin/api/decisions?limit=50" | ForEach-Object { $_ } | Where-Object {
    $_.clientRoute -eq $Client -and $_.routeRevision -eq $profile.revision -and [DateTimeOffset]$_.at -ge $since -and $_.upstream.ok
  })
  if ($proc.ExitCode -or $reply -notmatch '\bGREEN\b' -or !$calls.Count) {
    $summary = (($detail + "`n" + $reply) -split '\r?\n' | Where-Object { $_ -match '(?:error|fail|invalid|missing|requires|unexpected|unknown|unsupported)' -and $_ -notmatch '(?i)key|token|password|secret|bearer|auth' } | Select-Object -First 2) -join ' '
    throw "$Client 验证失败，退出码 $($proc.ExitCode)，成功请求 $($calls.Count)。$($summary.Substring(0,[Math]::Min(300,$summary.Length)))"
  }
  "$Client 实际请求通过 · $($calls.Count) 次 · $($calls[0].protocol) · $($calls[0].chosen)"
  return
}
if ($Check) { $null = $proc.StandardOutput.ReadToEnd() }
$proc.WaitForExit()
if ($proc.ExitCode) { throw "$Client 退出码 $($proc.ExitCode)" }
if ($Check) { "$Client 安装检查通过 · $root · $($profile.model)" }
