# Builds TV Tender for Windows into one folder (and a zip): the app, portable Node, Postgres and
# the service wrapper. Nothing is installed on this PC; install-service.ps1 in the output does that.
#
#   pwsh -File windows\build.ps1 [-Out X:\dev.temp\tvt-build] [-Version 0.10.0] [-NoInstaller]
#
# Makes <Out>\TVTender (the folder), TVTender-<version>-win-x64.zip and, with Inno Setup 6 installed,
# TVTender-<version>-setup.exe (windows\TVTender.iss).
# Needs: PowerShell 7 (pwsh), Node 22+ with npm, git, and tar (built into Windows 10+). Downloads are cached in <Out>\dl.
param(
  [string]$Out = "X:\dev.temp\tvt-build",
  [string]$Version = "",
  [string]$NodeVersion = "22.23.5",
  [string]$PgVersion = "17.12-1",
  [string]$WinSWVersion = "2.12.0",
  [switch]$NoInstaller
)
$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"   # Invoke-WebRequest is very slow with the progress bar
$repo = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$pkg = Get-Content (Join-Path $repo "package.json") -Raw | ConvertFrom-Json
if (-not $Version) { $Version = $pkg.version }
$prismaVersion = $pkg.devDependencies.prisma

function Step($m) { Write-Host "`n== $m" -ForegroundColor Cyan }
function Exec($file, [string[]]$a) {
  & $file @a
  if ($LASTEXITCODE) { throw "$file $($a -join ' ') failed ($LASTEXITCODE)" }
}
function Fetch($url, $name) {
  $f = Join-Path $dl $name
  if (-not (Test-Path $f)) {
    Write-Host "downloading $url"
    Invoke-WebRequest -UseBasicParsing $url -OutFile "$f.part"
    Move-Item "$f.part" $f
  }
  $f
}

# Windows' own tar (bsdtar): another tar earlier on PATH (Git's) can't read paths like X:\...
$tar = Join-Path $env:SystemRoot "System32\tar.exe"
$dl = Join-Path $Out "dl"
$src = Join-Path $Out "src"
$dist = Join-Path $Out "TVTender"
New-Item -ItemType Directory -Force $dl | Out-Null

# --- Downloads -------------------------------------------------------------------------------
Step "Downloads"
$nodeZip = Fetch "https://nodejs.org/dist/v$NodeVersion/node-v$NodeVersion-win-x64.zip" "node-v$NodeVersion-win-x64.zip"
$sums = Fetch "https://nodejs.org/dist/v$NodeVersion/SHASUMS256.txt" "node-v$NodeVersion-SHASUMS256.txt"
$want = (Select-String -Path $sums -Pattern "  node-v$NodeVersion-win-x64.zip$").Line.Split(" ")[0]
if ((Get-FileHash $nodeZip -Algorithm SHA256).Hash -ne $want.ToUpper()) { Remove-Item $nodeZip; throw "Node download does not match its published checksum" }
$pgZip = Fetch "https://get.enterprisedb.com/postgresql/postgresql-$PgVersion-windows-x64-binaries.zip" "postgresql-$PgVersion-windows-x64-binaries.zip"
$winsw = Fetch "https://github.com/winsw/winsw/releases/download/v$WinSWVersion/WinSW-x64.exe" "WinSW-$WinSWVersion-x64.exe"
foreach ($f in $pgZip, $winsw) { Write-Host ("sha256 {0}  {1}" -f (Get-FileHash $f -Algorithm SHA256).Hash, (Split-Path -Leaf $f)) }

# --- App: a clean copy of the working tree (tracked + new files, not ignored ones), built like the Dockerfile ---
Step "Building the app ($Version)"
if (Test-Path $src) { Remove-Item -Recurse -Force $src }
New-Item -ItemType Directory -Force $src | Out-Null
$list = Join-Path $Out "files.txt"
Push-Location $repo
try {
  git ls-files -co --exclude-standard | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Set-Content -Encoding utf8NoBOM $list
  Exec $tar @("-cf", (Join-Path $Out "src.tar"), "-T", $list)
  $commit = (git rev-parse --short HEAD)
} finally { Pop-Location }
Exec $tar @("-xf", (Join-Path $Out "src.tar"), "-C", $src)
Remove-Item (Join-Path $Out "src.tar"), $list

Push-Location $src
try {
  $env:NEXT_TELEMETRY_DISABLED = "1"
  Exec npm @("ci", "--no-audit", "--no-fund")   # package.json's allowScripts lets Prisma fetch its engines
  Exec npx @("prisma", "generate")
  Exec npm @("run", "build")
} finally { Pop-Location }

# --- Assemble ---------------------------------------------------------------------------------
Step "Assembling $dist"
if (Test-Path $dist) { Remove-Item -Recurse -Force $dist }
$app = Join-Path $dist "app"
New-Item -ItemType Directory -Force $dist | Out-Null
Copy-Item -Recurse (Join-Path $src ".next\standalone") $app   # a new folder: brings its own .next and node_modules
Copy-Item -Recurse (Join-Path $src ".next\static") (Join-Path $app ".next\static")
# At runtime the app needs Prisma's generated client and its runtime, not the engines or download tools.
New-Item -ItemType Directory -Force (Join-Path $app "node_modules\@prisma") | Out-Null
Copy-Item -Recurse -Force (Join-Path $src "node_modules\.prisma"), (Join-Path $src "node_modules\bcryptjs") (Join-Path $app "node_modules")
Copy-Item -Recurse -Force (Join-Path $src "node_modules\@prisma\client") (Join-Path $app "node_modules\@prisma")
Copy-Item -Recurse (Join-Path $src "prisma"), (Join-Path $src "scripts") $app
# The standalone output copies files it traced, including some only the build needs.
Get-ChildItem -Recurse -Force $app -Include "*.map", "*.d.ts", "*.md" -File | Where-Object { $_.FullName -notmatch "\\prisma\\migrations\\" } | Remove-Item

# Prisma CLI for `migrate deploy` (as the Dockerfile installs it globally).
$cli = Join-Path $dist "prisma-cli"
New-Item -ItemType Directory -Force $cli | Out-Null
@{ private = $true; dependencies = @{ prisma = $prismaVersion }; allowScripts = @{ "prisma@$prismaVersion" = $true; "@prisma/engines@$prismaVersion" = $true } } |
  ConvertTo-Json | Set-Content -Encoding utf8NoBOM (Join-Path $cli "package.json")
Push-Location $cli
try { Exec npm @("install", "--no-audit", "--no-fund", "--omit=dev") } finally { Pop-Location }
if (-not (Test-Path (Join-Path $cli "node_modules\@prisma\engines\schema-engine-windows.exe"))) { throw "Prisma's schema engine is missing from prisma-cli" }
# Prisma keeps a second copy of every engine it downloads in a cache folder.
Get-ChildItem -Recurse -Force -Directory $dist -Filter ".cache" | Where-Object { $_.Parent.Name -eq "node_modules" } | Remove-Item -Recurse -Force

# Node: just node.exe and its licence.
$tmp = Join-Path $Out "tmp"
if (Test-Path $tmp) { Remove-Item -Recurse -Force $tmp }
Expand-Archive $nodeZip $tmp
$nodeDir = Join-Path $dist "node"
New-Item -ItemType Directory -Force $nodeDir | Out-Null
Copy-Item (Join-Path $tmp "node-v$NodeVersion-win-x64\node.exe"), (Join-Path $tmp "node-v$NodeVersion-win-x64\LICENSE") $nodeDir
Remove-Item -Recurse -Force $tmp

# Postgres: the server and the few tools the launcher (and a backup) use, without pgAdmin, headers or docs.
Expand-Archive $pgZip $tmp
$pgSrc = Join-Path $tmp "pgsql"
$pg = Join-Path $dist "pgsql"
New-Item -ItemType Directory -Force (Join-Path $pg "bin"), (Join-Path $pg "lib") | Out-Null
$tools = "postgres", "pg_ctl", "initdb", "psql", "createdb", "pg_dump", "pg_restore", "pg_isready"
Get-ChildItem (Join-Path $pgSrc "bin") -File | Where-Object { $_.Extension -eq ".dll" -or ($_.Extension -eq ".exe" -and $tools -contains $_.BaseName) } |
  Copy-Item -Destination (Join-Path $pg "bin")
Get-ChildItem (Join-Path $pgSrc "lib") -File -Filter *.dll | Copy-Item -Destination (Join-Path $pg "lib")
Copy-Item -Recurse (Join-Path $pgSrc "share") $pg
Remove-Item -Recurse -Force (Join-Path $pg "share\doc") -ErrorAction SilentlyContinue
Copy-Item (Join-Path $pgSrc "server_license.txt") $pg -ErrorAction SilentlyContinue
Remove-Item -Recurse -Force $tmp

# Service wrapper and our files.
$here = Join-Path $repo "windows"
Copy-Item $winsw (Join-Path $dist "TVTender.exe")
Copy-Item (Join-Path $here "TVTender.xml"), (Join-Path $here "launcher.mjs"), (Join-Path $here "client-ip.mjs"), (Join-Path $here "install-service.ps1"), (Join-Path $here "uninstall-service.ps1"), (Join-Path $here "restore.ps1"), (Join-Path $here "reset-password.ps1") $dist
Copy-Item (Join-Path $repo "LICENSE") $dist
Set-Content -Encoding ascii (Join-Path $dist "VERSION") $Version
Set-Content -Encoding ascii (Join-Path $dist "COMMIT") $commit

# --- Zip --------------------------------------------------------------------------------------
Step "Zip"
$zip = Join-Path $Out "TVTender-$Version-win-x64.zip"
if (Test-Path $zip) { Remove-Item $zip }
Exec $tar @("-a", "-cf", $zip, "-C", $Out, "TVTender")

$sizes = Get-ChildItem $dist -Directory | ForEach-Object {
  [pscustomobject]@{ Part = $_.Name; MB = [math]::Round((Get-ChildItem -Recurse -File $_.FullName | Measure-Object Length -Sum).Sum / 1MB) }
}
$sizes | Format-Table -AutoSize | Out-String | Write-Host
$total = [math]::Round((Get-ChildItem -Recurse -File $dist | Measure-Object Length -Sum).Sum / 1MB)
Write-Host ("Built {0} ({1} MB), zip {2} MB" -f $dist, $total, [math]::Round((Get-Item $zip).Length / 1MB))

# --- Installer --------------------------------------------------------------------------------
if (-not $NoInstaller) {
  Step "Installer"
  $iscc = @((Get-Command ISCC.exe -ErrorAction SilentlyContinue).Source,
    (Join-Path $env:LOCALAPPDATA "Programs\Inno Setup 6\ISCC.exe"),
    (Join-Path ${env:ProgramFiles(x86)} "Inno Setup 6\ISCC.exe")) | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
  if (-not $iscc) { throw "Inno Setup 6 is not installed (winget install JRSoftware.InnoSetup), or pass -NoInstaller" }
  $numVersion = ($Version -split "-")[0]   # Windows file versions are numbers only: 0.9.0-rc.1 -> 0.9.0
  Exec $iscc @("/Q", "/DAppVersion=$Version", "/DNumVersion=$numVersion", "/DSourceDir=$dist", "/DOutDir=$Out", (Join-Path $here "TVTender.iss"))
  $setup = Join-Path $Out "TVTender-$Version-setup.exe"
  Write-Host ("Installer {0} ({1} MB)" -f $setup, [math]::Round((Get-Item $setup).Length / 1MB))
}
