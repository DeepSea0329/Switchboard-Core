param([Parameter(Mandatory=$true)][string]$OutputDir)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$files = @(
  'Install.cmd','Uninstall.cmd','setup.mjs','plugin.mjs','accounts.mjs','vault.mjs',
  'workbuddy.mjs','adapters.mjs','device.mjs','sessions.mjs','trae.mjs','transport.mjs',
  'ui/catalog.mjs','ui/index.html','ui/panel.js','ui/panel.css','LICENSE','LICENSE.providers','HELP.txt'
)
$folder = [IO.Directory]::CreateDirectory($OutputDir).FullName
$name = 'Switchboard-Accounts-v0.2.0-preview.1-windows-x64.zip'
$target = Join-Path $folder $name
$archive = [IO.Compression.ZipFile]::Open($target,[IO.Compression.ZipArchiveMode]::Create)
try {
  foreach($file in $files) {
    $item = Get-Item -LiteralPath (Join-Path $PSScriptRoot $file)
    if ($item.PSIsContainer -or $item.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected input' }
    $entry = $archive.CreateEntry('Plugins/Accounts/'+$file)
    $entry.LastWriteTime = [DateTimeOffset]::new(2026,12,1,0,0,0,[TimeSpan]::Zero)
    $stream = $entry.Open()
    try {
      $bytes = [IO.File]::ReadAllBytes($item.FullName)
      $stream.Write($bytes,0,$bytes.Length)
    } finally { $stream.Dispose() }
  }
} finally { $archive.Dispose() }
$hash = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
[IO.File]::WriteAllText($target+'.sha256',$hash+'  '+$name+[Environment]::NewLine,[Text.Encoding]::ASCII)
Write-Output $hash
