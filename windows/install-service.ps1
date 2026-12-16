# Installs and starts the TV Tender service from this folder, and opens the port to the home network.
# Run in an administrator PowerShell window:  powershell -ExecutionPolicy Bypass -File .\install-service.ps1
# (The real installer will do these same steps; this script is for builds made with build.ps1.)
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw "Run this from an administrator PowerShell window (right-click PowerShell > Run as administrator)." }

$data = Join-Path $env:ProgramData "TV Tender"
New-Item -ItemType Directory -Force $data | Out-Null
$port = 3100
$cfgFile = Join-Path $data "config.json"
if (Test-Path $cfgFile) { $port = (Get-Content $cfgFile -Raw | ConvertFrom-Json).port }

# Only the home network (Private profile): not public Wi-Fi.
if (-not (Get-NetFirewallRule -Name "TVTender-HTTP" -ErrorAction SilentlyContinue)) {
  New-NetFirewallRule -Name "TVTender-HTTP" -DisplayName "TV Tender" -Description "TV apps in this home reach TV Tender on this port." `
    -Direction Inbound -Protocol TCP -LocalPort $port -Action Allow -Profile Private | Out-Null
}

$svc = Get-Service -Name TVTender -ErrorAction SilentlyContinue
if (-not $svc) { & (Join-Path $here "TVTender.exe") install; if ($LASTEXITCODE) { throw "service install failed" } }
& (Join-Path $here "TVTender.exe") start
if ($LASTEXITCODE) { throw "service start failed" }

Write-Host "Starting TV Tender (the first start takes about a minute)..."
$ok = $false
for ($i = 0; $i -lt 90; $i++) {
  try { Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:$port/api/health" -TimeoutSec 2 | Out-Null; $ok = $true; break } catch { Start-Sleep 2 }
}
if (-not $ok) { throw "TV Tender did not start. Logs: $data\logs" }
Write-Host "TV Tender is running: http://localhost:$port"
$code = Join-Path $data "setup-code.txt"
if (Test-Path $code) { Get-Content $code | Write-Host }
