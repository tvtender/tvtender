# Puts a TV Tender backup back. Run in an administrator PowerShell window (docs/windows.md, "Backups"):
#   powershell -ExecutionPolicy Bypass -File "C:\Program Files\TV Tender\restore.ps1" "C:\ProgramData\TV Tender\backups\tvtender-20261216-031500.dump"
#
# The service does the restore (launcher.mjs: only its Postgres can open the data folder): this script checks the
# dump, hands it over as restore.dump, restarts TV Tender and shows how it went. The dump goes into a separate
# database first and replaces the current one only when that worked, so a bad dump changes nothing.
#
# Provider passwords in a dump are encrypted with the appSecret of the install that made it. When a config.json
# sits next to the dump (the nightly backups copy it there), its appSecret is used from now on, so a backup from
# another PC works too. Everything else in this PC's config.json (port, addresses, database password) stays.
param([Parameter(Mandatory)][string]$Dump)
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$data = Join-Path $env:ProgramData "TV Tender"
$cfgFile = Join-Path $data "config.json"
$result = Join-Path $data "restore-result.txt"

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw "Run this from an administrator PowerShell window (right-click PowerShell > Run as administrator)." }
if (-not (Get-Service TVTender -ErrorAction SilentlyContinue)) { throw "TV Tender isn't installed on this PC: install it first, then restore." }
$Dump = (Resolve-Path $Dump).Path
& (Join-Path $here "pgsql\bin\pg_restore.exe") --list $Dump | Out-Null
if ($LASTEXITCODE) { throw "$Dump isn't a TV Tender backup (pg_restore can't read it)." }
$cfg = Get-Content $cfgFile -Raw | ConvertFrom-Json

$fromCfg = Join-Path (Split-Path -Parent $Dump) "config.json"
$secret = $null
if ((Test-Path $fromCfg) -and ((Resolve-Path $fromCfg).Path -ne (Resolve-Path $cfgFile).Path)) {
  $secret = (Get-Content $fromCfg -Raw | ConvertFrom-Json).appSecret
  if (-not $secret) { throw "$fromCfg has no appSecret" }
}

Write-Host "Stopping TV Tender..."
Stop-Service TVTender
(Get-Service TVTender).WaitForStatus("Stopped", "00:01:30")
Remove-Item $result, (Join-Path $data "restore-secret.txt") -ErrorAction SilentlyContinue
Copy-Item $Dump (Join-Path $data "restore.dump") -Force
# The service switches to this appSecret only if the restore works: a failed one keeps the current data readable.
if ($secret -and $secret -ne $cfg.appSecret) {
  Set-Content -Encoding ascii (Join-Path $data "restore-secret.txt") $secret
  Write-Host "The backup's appSecret (from $fromCfg) is used if the restore works."
}

Write-Host "Restoring and starting TV Tender (a minute or two)..."
Start-Service TVTender
for ($i = 0; $i -lt 150; $i++) {
  if (Test-Path $result) {
    $outcome = (Get-Content $result -Raw).Trim()
    if ($outcome -ne "OK") { throw "Restore $outcome" }
    try {
      Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$($cfg.port)/api/health" -TimeoutSec 2 | Out-Null
      Write-Host "Restored. TV Tender is running: http://localhost:$($cfg.port) (then Admin > EPG > Refresh now)"
      exit 0
    } catch {}
  }
  Start-Sleep 2
}
throw "TV Tender did not come back after the restore. Logs: $data\logs"
