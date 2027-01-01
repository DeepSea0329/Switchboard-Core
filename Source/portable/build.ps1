#requires -Version 5.1
# Run from a fresh Switchboard-Core source archive. Only allowlisted
# program files and newly built executables can enter the distribution.
param(
  [Parameter(Mandatory)][string]$NodeZip,
  [Parameter(Mandatory)][string]$Out
)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$source = Split-Path -Parent $PSScriptRoot
$root = Split-Path -Parent $source
$version = (Get-Content -LiteralPath (Join-Path $source 'package.json') -Raw | ConvertFrom-Json).version
if ($version -notmatch '^\d+\.\d+\.\d+(-preview\.\d+)?$') {throw 'Invalid version'}
$nodeVersion = '24.24.0'
$archiveHash = '97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc'
$nodeHash = '48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e'
$NodeZip = (Resolve-Path -LiteralPath $NodeZip).ProviderPath
if ((Get-FileHash -LiteralPath $NodeZip).Hash -ne $archiveHash) {throw 'Use the verified official Node.js Windows x64 ZIP for v24.24.0'}
$go = (Get-Command go.exe -ErrorAction Stop).Source
$goRoot = & $go env GOROOT
if ($LASTEXITCODE) {throw 'Go toolchain is unavailable'}
$Out = [IO.Path]::GetFullPath($Out)
[IO.Directory]::CreateDirectory($Out) | Out-Null
$zip = Join-Path $Out "Switchboard-Core-v$version-windows-x64.zip"
if ((Test-Path -LiteralPath $zip) -or (Test-Path -LiteralPath ($zip+'.sha256'))) {throw 'Choose a new output directory'}
$stage = Join-Path $Out ('stage-'+[guid]::NewGuid().ToString('N'))
$dest = Join-Path $stage 'Switchboard-Core'
[IO.Directory]::CreateDirectory($dest) | Out-Null
$items = @('LICENSE','NOTICE.txt','LICENSES/Go-Sys.txt',
  'Source/start.ps1','Source/stop.ps1','Source/tray.ps1','Source/gateway-process.ps1',
  'Source/scripts/connect.ps1','Source/scripts/dsh-switchboard.yml',
  'Source/packages/ui/src/tokens.css','Source/package.json')
foreach ($name in 'app.css','app.js','clients.js','index.html','providers.js') {
  $items += "Source/apps/gateway/public/$name"
}
foreach ($name in 'account-worker','budget','client-routes','direct','main','protocol','providers','responses','stream') {
  $items += "Source/apps/gateway/src/$name.mjs"
}
function Copy-ReleaseItem([string]$From,[string]$Relative) {
  $file = Get-Item -LiteralPath $From -Force
  if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) {throw 'Unexpected input'}
  $to = Join-Path $dest $Relative
  [IO.Directory]::CreateDirectory((Split-Path -Parent $to)) | Out-Null
  [IO.File]::Copy($file.FullName,$to,$false)
}
foreach ($item in $items) {Copy-ReleaseItem (Join-Path $root $item) $item}
Copy-ReleaseItem (Join-Path $PSScriptRoot 'ReadMe.txt') 'ReadMe.txt'
Copy-ReleaseItem (Join-Path $goRoot 'LICENSE') 'LICENSES/Go.txt'
$runtime = Join-Path $dest 'runtime'
[IO.Directory]::CreateDirectory($runtime) | Out-Null
$node = Join-Path $runtime 'node.exe'
$inZip = [IO.Compression.ZipFile]::OpenRead($NodeZip)
try {
  $prefix = "node-v$nodeVersion-win-x64/"
  [IO.Compression.ZipFileExtensions]::ExtractToFile($inZip.GetEntry($prefix+'node.exe'),$node)
  [IO.Compression.ZipFileExtensions]::ExtractToFile($inZip.GetEntry($prefix+'LICENSE'),(Join-Path $dest 'LICENSES/Node.txt'))
} finally { $inZip.Dispose() }
if ((Get-FileHash -LiteralPath $node).Hash -ne $nodeHash) {throw 'Node executable checksum mismatch'}
$sig = Get-AuthenticodeSignature -LiteralPath $node
if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Subject -notmatch 'OpenJS Foundation') {throw 'Node executable signature did not verify'}
$oldEnv = @{}
foreach ($key in 'GOOS','GOARCH','GOAMD64','CGO_ENABLED','GOFLAGS','GOWORK') {
  $oldEnv[$key]=[Environment]::GetEnvironmentVariable($key,'Process')
}
$env:GOOS='windows'
$env:GOARCH='amd64'
$env:GOAMD64='v1'
$env:CGO_ENABLED='0'
$env:GOFLAGS=''
$env:GOWORK='off'
$keysDir = Join-Path $dest 'Source/apps/keys/bin'
[IO.Directory]::CreateDirectory($keysDir) | Out-Null
Push-Location -LiteralPath (Join-Path $source 'apps/keys')
try {
  & $go build -mod=readonly -trimpath -buildvcs=false -ldflags '-s -w' -o (Join-Path $keysDir 'switchboard-keys.exe') .
  if ($LASTEXITCODE) {throw 'Key helper build failed'}
  & $go build -mod=readonly -trimpath -buildvcs=false -ldflags '-s -w -H=windowsgui' -o (Join-Path $dest 'Switchboard Core.exe') (Join-Path $PSScriptRoot 'launcher_windows.go')
  if ($LASTEXITCODE) {throw 'Launcher build failed'}
} finally {
  Pop-Location
  foreach ($key in $oldEnv.Keys) {[Environment]::SetEnvironmentVariable($key,$oldEnv[$key],'Process')}
}
$stop = '@echo off' + [Environment]::NewLine + '"%~dp0Switchboard Core.exe" --stop' + [Environment]::NewLine + 'if errorlevel 1 pause' + [Environment]::NewLine
[IO.File]::WriteAllText((Join-Path $dest 'Stop Switchboard.cmd'),$stop,[Text.Encoding]::ASCII)
$expected = $items + @('ReadMe.txt','LICENSES/Go.txt','LICENSES/Node.txt','runtime/node.exe','Source/apps/keys/bin/switchboard-keys.exe','Switchboard Core.exe','Stop Switchboard.cmd')
$entries = @(Get-ChildItem -LiteralPath $dest -File -Recurse -Force | ForEach-Object { $_.FullName.Substring($dest.Length+1).Replace('\','/') })
if (Compare-Object -ReferenceObject $expected -DifferenceObject $entries -CaseSensitive) {throw 'Unexpected distribution files'}
[IO.Compression.ZipFile]::CreateFromDirectory($dest,$zip,[IO.Compression.CompressionLevel]::Optimal,$true)
$sum = (Get-FileHash -LiteralPath $zip).Hash.ToLowerInvariant()
[IO.File]::WriteAllText($zip+'.sha256',$sum+'  '+[IO.Path]::GetFileName($zip)+[Environment]::NewLine,[Text.Encoding]::ASCII)
[pscustomobject]@{archive=$zip;sha256=$sum;bytes=(Get-Item -LiteralPath $zip).Length;files=$entries.Count} | ConvertTo-Json -Compress
