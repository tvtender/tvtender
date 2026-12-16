# Stops and removes the TV Tender service and its firewall rule. Keeps the data
# (%ProgramData%\TV Tender) unless -DeleteData is given.
# Run in an administrator PowerShell window:  powershell -ExecutionPolicy Bypass -File .\uninstall-service.ps1 [-DeleteData]
param([switch]$DeleteData)
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path

$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw "Run this from an administrator PowerShell window." }

if (Get-Service -Name TVTender -ErrorAction SilentlyContinue) {
  & (Join-Path $here "TVTender.exe") stop
  & (Join-Path $here "TVTender.exe") uninstall
}
Get-NetFirewallRule -Name "TVTender-HTTP" -ErrorAction SilentlyContinue | Remove-NetFirewallRule

$data = Join-Path $env:ProgramData "TV Tender"
if ($DeleteData -and (Test-Path $data)) {
  Remove-Item -Recurse -Force $data
  Write-Host "Removed TV Tender and its data."
} else {
  Write-Host "Removed the TV Tender service. Your data is kept in $data"
}
