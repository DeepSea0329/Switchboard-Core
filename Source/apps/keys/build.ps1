$ErrorActionPreference = 'Stop'
Push-Location -LiteralPath $PSScriptRoot
try {
  $go = (Get-Command go.exe -ErrorAction Stop).Source
  & $go build -mod=readonly -trimpath -ldflags '-s -w' -o bin/switchboard-keys.exe .
  if ($LASTEXITCODE) {throw 'Switchboard key build failed'}
} finally { Pop-Location }
