# A new password for someone who can't sign in to TV Tender any more. Run in an administrator PowerShell window
# (docs/windows.md, "Forgot your password"), with TV Tender running:
#   powershell -ExecutionPolicy Bypass -File "C:\Program Files\TV Tender\reset-password.ps1"                    who can sign in
#   powershell -ExecutionPolicy Bypass -File "C:\Program Files\TV Tender\reset-password.ps1" you@example.com    a new password
param([string]$Email = "")
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $admin) { throw "Run this from an administrator PowerShell window (right-click PowerShell > Run as administrator)." }
$env:TVT_DATA = Join-Path $env:ProgramData "TV Tender"
$a = @((Join-Path $here "launcher.mjs"), "--reset-password")
if ($Email) { $a += $Email }
& (Join-Path $here "node\node.exe") @a
exit $LASTEXITCODE
