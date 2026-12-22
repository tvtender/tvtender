# Tests the Windows installer the way a new user meets it, on a PC without TV Tender (CI's Windows runner):
# a fresh install (service running, health, setup code, firewall rule, shortcuts), the same setup run again
# as an update (data kept, same setup code), then uninstalling (service and firewall rule gone, data kept,
# as a silent uninstall never asks to delete it).
# Run as administrator:  pwsh -File windows\test-install.ps1 -Setup X:\dev.temp\tvt-build\TVTender-0.9.0-setup.exe
param([Parameter(Mandatory)][string]$Setup)
$ErrorActionPreference = "Stop"
$data = Join-Path $env:ProgramData "TV Tender"
$app = Join-Path $env:ProgramFiles "TV Tender"
$logs = $env:RUNNER_TEMP ?? $env:TEMP
if (Get-Service TVTender -ErrorAction SilentlyContinue) { throw "TV Tender is already installed here: run this on a clean PC" }

function Check($what, [scriptblock]$ok) {
  if (& $ok) { Write-Host "ok   $what" } else { throw "FAIL $what" }
}
function Install($log) {
  $p = Start-Process -FilePath $Setup -ArgumentList "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART", "/LOG=$log" -Wait -PassThru
  if ($p.ExitCode) { throw "setup exited $($p.ExitCode)" }
}
function Healthy {
  try { (Invoke-RestMethod "http://127.0.0.1:3100/api/health" -TimeoutSec 5).ok -eq $true } catch { $false }
}
function CodeOf { if (Test-Path "$data\setup-code.txt") { ((Get-Content "$data\setup-code.txt") | Where-Object { $_.Trim() })[-1].Trim() } }

try {
  Write-Host "`n== Fresh install"
  $t = Get-Date
  Install (Join-Path $logs "setup-1.log")
  Write-Host ("installed and started in {0:n0} s" -f ((Get-Date) - $t).TotalSeconds)
  Check "service runs and starts with Windows" { $s = Get-CimInstance Win32_Service -Filter "Name='TVTender'"; $s.State -eq "Running" -and $s.StartMode -eq "Auto" }
  Check "service runs from Program Files" { (Get-CimInstance Win32_Service -Filter "Name='TVTender'").PathName -like "*$app\TVTender.exe*" }
  Check "health answers" { Healthy }
  $code = CodeOf
  Check "setup code written ($code)" { $code -match '^[A-Z0-9]{4}-[A-Z0-9]{4}$' }
  Check "setup page opens" { (Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:3100/setup").StatusCode -eq 200 }
  Check "firewall rule for the home network only" { (Get-NetFirewallRule -Name TVTender-HTTP).Profile -eq "Private" }
  Check "Start menu shortcuts" { (Test-Path "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\TV Tender.lnk") -and (Test-Path "$env:ProgramData\Microsoft\Windows\Start Menu\Programs\TV Tender logs.lnk") }
  $c = Get-Content "$data\config.json" -Raw | ConvertFrom-Json
  Check "database secrets generated" { $c.postgresPassword.Length -ge 32 -and $c.appSecret.Length -ge 32 }
  Check "data folder only for administrators and the service" {
    $who = (Get-Acl $data).Access | ForEach-Object { $_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value } | Sort-Object -Unique
    -not (Compare-Object $who @("S-1-5-18", "S-1-5-32-544"))
  }
  Check "config.json not readable by other accounts" {
    -not ((Get-Acl "$data\config.json").Access | Where-Object { $_.IdentityReference.Value -match "Users|Everyone" })
  }
  $env:TVT_DATA = $data
  & (Join-Path $app "node\node.exe") (Join-Path $app "launcher.mjs") --backup
  Check "backup now: a dump and config.json in backups" { (Get-ChildItem "$data\backups" -Filter "tvtender-*.dump").Count -ge 1 -and (Test-Path "$data\backups\config.json") }
  $env:PGPASSWORD = $c.postgresPassword
  $told = & (Join-Path $app "pgsql\bin\psql.exe") -h 127.0.0.1 -p $c.pgPort -U tvtender -d tvtender -tAc 'select "okBytes" from "BackupStatus"'
  Check "the app knows about the backup ($told bytes)" { [int64]"0$told" -gt 0 }
  $dump = (Get-ChildItem "$data\backups" -Filter "tvtender-*.dump" | Sort-Object Name | Select-Object -Last 1).FullName
  Set-Content -Encoding ascii (Join-Path $logs "not-a-backup.dump") "hello"
  & pwsh -NoProfile -File (Join-Path $app "restore.ps1") (Join-Path $logs "not-a-backup.dump") 2>&1 | Write-Host
  Check "restore refuses a file that isn't a backup, and TV Tender keeps running" { $LASTEXITCODE -ne 0 -and (Healthy) }
  # Windows PowerShell 5.1, as the docs tell people to run it.
  & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $app "restore.ps1") $dump 2>&1 | Write-Host
  Check "restore of last night's backup works, then TV Tender answers" { $LASTEXITCODE -eq 0 -and (Healthy) -and (Get-Content "$data\restore-result.txt" -Raw).Trim() -eq "OK" }
  Check "restore left nothing behind" { -not (Test-Path "$data\restore.dump") -and -not (Test-Path "$data\restore-secret.txt") }
  # Wrong setup codes from "different" addresses: the header is ours to set, so the 21st try is still counted.
  $last = 0
  foreach ($i in 1..21) {
    $r = Invoke-WebRequest -UseBasicParsing "http://127.0.0.1:3100/player_api.php?username=nobody&password=x" -Headers @{ "X-Real-IP" = "10.9.8.$i" } -SkipHttpErrorCheck
    $last = $r.StatusCode
  }
  Check "a made-up X-Real-IP doesn't get around the login limit ($last)" { $last -eq 429 }
  $reset = & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $app "reset-password.ps1") 2>&1 | Out-String
  Check "reset-password.ps1 reaches the database" { $reset -match "Nobody can sign in yet" }
  Check "Postgres only on this PC" { -not (Get-NetTCPConnection -State Listen -LocalPort (Get-Content "$data\config.json" -Raw | ConvertFrom-Json).pgPort | Where-Object { $_.LocalAddress -notin "127.0.0.1", "::1" }) }

  Write-Host "`n== Same setup again (an update)"
  # As if this version changed the database: a backup comes first.
  Set-Content -Encoding ascii "$data\migrated.txt" "older"
  $dumps = (Get-ChildItem "$data\backups" -Filter "tvtender-*.dump").Count
  Install (Join-Path $logs "setup-2.log")
  Check "health answers after the update" { Healthy }
  Check "a backup was made before the update" { (Get-ChildItem "$data\backups" -Filter "tvtender-*.dump").Count -eq $dumps + 1 }
  Check "data kept: same secrets" { (Get-Content "$data\config.json" -Raw | ConvertFrom-Json).appSecret -eq $c.appSecret }
  # Until the first admin exists, every start makes a new setup code (the old one stops working).
  Check "a current setup code after the update" { (CodeOf) -match '^[A-Z0-9]{4}-[A-Z0-9]{4}$' }
  Check "one service" { @(Get-Service TVTender).Count -eq 1 }

  Write-Host "`n== Uninstall"
  $p = Start-Process -FilePath (Join-Path $app "unins000.exe") -ArgumentList "/VERYSILENT", "/SUPPRESSMSGBOXES", "/NORESTART" -Wait -PassThru
  if ($p.ExitCode) { throw "uninstall exited $($p.ExitCode)" }
  Start-Sleep 3   # the uninstaller finishes removing its own files after it exits
  Check "service removed" { -not (Get-Service TVTender -ErrorAction SilentlyContinue) }
  Check "firewall rule removed" { -not (Get-NetFirewallRule -Name TVTender-HTTP -ErrorAction SilentlyContinue) }
  Check "nothing answers on 3100" { -not (Healthy) }
  Check "Postgres stopped" { -not (Get-Process postgres -ErrorAction SilentlyContinue | Where-Object { $_.Path -like "$app*" }) }
  Check "data kept" { Test-Path "$data\pg\PG_VERSION" }
  Write-Host "`nAll Windows install checks passed"
} catch {
  Write-Host "`n$_" -ForegroundColor Red
  foreach ($f in Get-ChildItem "$data\logs" -File -ErrorAction SilentlyContinue) {
    Write-Host "`n----- $($f.Name) (last 60 lines)"
    try { Get-Content $f.FullName -Tail 60 -ErrorAction Stop | Write-Host } catch { Write-Host "(can't read it: $_)" }
  }
  exit 1
}
