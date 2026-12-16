; TV Tender for Windows: the installer (Inno Setup 6). build.ps1 runs this after building the folder:
;   ISCC /DAppVersion=0.9.0 /DNumVersion=0.9.0 /DSourceDir=X:\dev.temp\tvt-build\TVTender /DOutDir=X:\dev.temp\tvt-build windows\TVTender.iss
;
; Installs the program to Program Files and runs it as the "TV Tender" Windows service (WinSW), so it
; starts with the PC and runs with nobody logged in. Data (database, settings, logs, setup code) lives in
; %ProgramData%\TV Tender and survives updates and, unless the person asks, uninstalling.
; Updating = running a newer setup over the old one: the service is stopped, files replaced, started again.

#ifndef AppVersion
  #error Pass /DAppVersion=x.y.z (build.ps1 does)
#endif
#ifndef NumVersion
  #define NumVersion AppVersion
#endif
#ifndef SourceDir
  #error Pass /DSourceDir=<the TVTender folder build.ps1 made>
#endif
#ifndef OutDir
  #define OutDir "."
#endif

[Setup]
; Never change AppId: it is how a new version finds the old one to update.
AppId={{03D2CB3E-2438-419D-966A-DAA1B000E7DB}
AppName=TV Tender
AppVersion={#AppVersion}
AppVerName=TV Tender {#AppVersion}
AppPublisher=TV Tender
AppPublisherURL=https://tvtender.app
AppSupportURL=https://github.com/tvtender/tvtender/issues
AppUpdatesURL=https://github.com/tvtender/tvtender/releases
VersionInfoVersion={#NumVersion}
DefaultDirName={autopf}\TV Tender
DisableProgramGroupPage=yes
DisableReadyPage=yes
PrivilegesRequired=admin
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0
OutputDir={#OutDir}
OutputBaseFilename=TVTender-{#AppVersion}-setup
SetupIconFile=tvtender.ico
UninstallDisplayIcon={app}\tvtender.ico
UninstallDisplayName=TV Tender
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; We stop and start our own service; Restart Manager would only ask about files the service holds.
CloseApplications=no
RestartApplications=no

[Messages]
FinishedHeadingLabel=TV Tender is installed

[Files]
Source: "{#SourceDir}\*"; DestDir: "{app}"; Excludes: "\data,\install-service.ps1,\uninstall-service.ps1"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "tvtender.ico"; DestDir: "{app}"; Flags: ignoreversion

[InstallDelete]
; An update brings a whole new app build: remove the old one first so no stale files are left behind.
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\prisma-cli"

[INI]
Filename: "{app}\TV Tender.url"; Section: "InternetShortcut"; Key: "URL"; String: "http://localhost:{code:GetPort}/"
Filename: "{app}\TV Tender.url"; Section: "InternetShortcut"; Key: "IconFile"; String: "{app}\tvtender.ico"
Filename: "{app}\TV Tender.url"; Section: "InternetShortcut"; Key: "IconIndex"; String: "0"

[Icons]
Name: "{autoprograms}\TV Tender"; Filename: "{app}\TV Tender.url"; IconFilename: "{app}\tvtender.ico"; Comment: "Open TV Tender in your browser"
Name: "{autoprograms}\TV Tender logs"; Filename: "{commonappdata}\TV Tender\logs"; Comment: "TV Tender's log files"
Name: "{autodesktop}\TV Tender"; Filename: "{app}\TV Tender.url"; IconFilename: "{app}\tvtender.ico"; Tasks: desktopicon

[Tasks]
Name: "desktopicon"; Description: "Put a TV Tender shortcut on the desktop"

[Run]
Filename: "{code:OpenUrl}"; Description: "Open TV Tender in my browser"; Flags: postinstall shellexec nowait skipifsilent; Check: Started

[UninstallDelete]
Type: files; Name: "{app}\TV Tender.url"

[Code]
var
  OutsidePage: TOutputMsgWizardPage;
  ServiceStarted: Boolean;
  SetupCode: String;

function DataDir(): String;
begin
  Result := ExpandConstant('{commonappdata}\TV Tender');
end;

{ The port from the launcher's config.json (an admin may have changed it), else 3100. }
function GetPort(Param: String): String;
var
  Json: AnsiString;
  S: String;
  P, I: Integer;
begin
  Result := '3100';
  if not LoadStringFromFile(DataDir() + '\config.json', Json) then Exit;
  S := String(Json);
  P := Pos('"port"', S);
  if P = 0 then Exit;
  S := Copy(S, P + 6, 40);
  P := Pos(':', S);
  if P = 0 then Exit;
  S := Copy(S, P + 1, 40);
  Result := '';
  for I := 1 to Length(S) do
  begin
    if (S[I] >= '0') and (S[I] <= '9') then Result := Result + S[I]
    else if Result <> '' then Break;
  end;
  if Result = '' then Result := '3100';
end;

function Started(): Boolean;
begin
  Result := ServiceStarted;
end;

function OpenUrl(Param: String): String;
begin
  Result := 'http://localhost:' + GetPort('') + '/';
  if SetupCode <> '' then Result := Result + 'setup';
end;

function PowerShell(Command: String): Integer;
begin
  if not Exec(ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
    '-NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "' + Command + '"',
    '', SW_HIDE, ewWaitUntilTerminated, Result) then Result := -1;
end;

{ Stops and removes the service, wherever it was installed from, and makes sure Postgres has stopped,
  so every file in the program folder can be replaced. The data is not touched. }
procedure RemoveService();
begin
  PowerShell(
    '$s = Get-Service TVTender -ErrorAction SilentlyContinue; ' +
    'if ($s) { if ($s.Status -ne ''Stopped'') { Stop-Service TVTender -Force -ErrorAction SilentlyContinue; ' +
    '  try { $s.WaitForStatus(''Stopped'', ''00:01:30'') } catch {} }; sc.exe delete TVTender | Out-Null }; ' +
    '$pg = Join-Path ''' + ExpandConstant('{app}') + ''' ''pgsql\bin\pg_ctl.exe''; ' +
    '$d = Join-Path $env:ProgramData ''TV Tender\pg''; ' +
    'if ((Test-Path $pg) -and (Test-Path (Join-Path $d ''postmaster.pid''))) { & $pg stop -D $d -m fast -w -t 60 | Out-Null }');
end;

function ReadSetupCode(): String;
var
  Lines: TArrayOfString;
  I: Integer;
begin
  Result := '';
  if not LoadStringsFromFile(DataDir() + '\setup-code.txt', Lines) then Exit;
  for I := GetArrayLength(Lines) - 1 downto 0 do
    if Trim(Lines[I]) <> '' then
    begin
      Result := Trim(Lines[I]);
      Exit;
    end;
end;

procedure InitializeWizard();
begin
  OutsidePage := CreateOutputMsgPage(wpSelectDir,
    'Before you install',
    'TV Tender runs on this PC, so keep it switched on.',
    'TV Tender starts by itself with Windows and runs in the background, even when nobody is signed in. ' +
    'TVs can''t watch while this PC is off or asleep.' + #13#10#13#10 +
    'TVs in this home: they find TV Tender on your home network, nothing else to set up.' + #13#10#13#10 +
    'TVs in other homes (for example your parents''): they need a safe way to reach this PC. ' +
    'The easiest is Tailscale (free, no router changes), or a Cloudflare Tunnel if you have a domain. ' +
    'The guide explains both:' + #13#10 +
    'https://github.com/tvtender/tvtender/blob/main/docs/windows.md#tvs-in-other-homes' + #13#10#13#10 +
    'Your channel lists and settings are kept in ' + DataDir() + ', also when you update TV Tender, ' +
    'with a backup every night (the last 7 nights are kept). Only administrators of this PC can open that folder.');
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  WizardForm.PreparingLabel.Caption := 'Stopping TV Tender...';
  RemoveService();
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  Code: Integer;
  Port: String;
begin
  if CurStep <> ssPostInstall then Exit;
  Port := GetPort('');
  WizardForm.StatusLabel.Caption := 'Starting TV Tender (the first start takes about a minute)...';
  WizardForm.ProgressGauge.Style := npbstMarquee;
  { The data folder holds the database password, the key that encrypts provider passwords, and backups:
    only administrators and the service (SYSTEM) may open it, not every account on this PC. }
  PowerShell(
    '$d = Join-Path $env:ProgramData ''TV Tender''; New-Item -ItemType Directory -Force $d | Out-Null; ' +
    'icacls $d /setowner ''*S-1-5-32-544'' /T /C /Q | Out-Null; ' +
    'icacls $d /inheritance:r /grant:r ''*S-1-5-18:(OI)(CI)F'' ''*S-1-5-32-544:(OI)(CI)F'' /C /Q | Out-Null; ' +
    { Everything already inside (an update, or a folder from before this was set) just inherits the folder's
      permissions. Not /grant with /T: (OI)(CI) is invalid on a file, which would leave it with no permissions at all. }
    'if (Get-ChildItem -Force $d) { icacls (Join-Path $d ''*'') /reset /T /C /Q | Out-Null }');
  { Firewall: TVs on the home network (the Private profile) may reach the port; public Wi-Fi may not. }
  PowerShell(
    'Get-NetFirewallRule -Name TVTender-HTTP -ErrorAction SilentlyContinue | Remove-NetFirewallRule; ' +
    'New-NetFirewallRule -Name TVTender-HTTP -DisplayName ''TV Tender'' -Description ''TV apps in this home reach TV Tender on this port.'' ' +
    '-Direction Inbound -Protocol TCP -LocalPort ' + Port + ' -Action Allow -Profile Private | Out-Null');
  Code := PowerShell(
    '$exe = Join-Path ''' + ExpandConstant('{app}') + ''' ''TVTender.exe''; ' +
    '& $exe install | Out-Null; & $exe start | Out-Null; ' +
    'for ($i = 0; $i -lt 120; $i++) { try { Invoke-WebRequest -UseBasicParsing ''http://127.0.0.1:' + Port + '/api/health'' -TimeoutSec 2 | Out-Null; exit 0 } catch { Start-Sleep 2 } }; exit 1');
  WizardForm.ProgressGauge.Style := npbstNormal;
  ServiceStarted := Code = 0;
  SetupCode := ReadSetupCode();
  if not ServiceStarted then
    SuppressibleMsgBox('TV Tender was installed but did not start. The log files are in ' + DataDir() + '\logs.' + #13#10#13#10 +
      'You can try again later from Services (TV Tender), or ask for help at https://github.com/tvtender/tvtender/issues',
      mbError, MB_OK, IDOK);
end;

procedure CurPageChanged(CurPageID: Integer);
var
  S: String;
begin
  if CurPageID <> wpFinished then Exit;
  if ServiceStarted then
  begin
    S := 'TV Tender is running. Open it in your browser at:' + #13#10 + '    http://localhost:' + GetPort('') + #13#10#13#10;
    if SetupCode <> '' then
      S := S + 'To create your admin account, enter this setup code:' + #13#10 + '    ' + SetupCode + #13#10#13#10 +
        '(It is also in ' + DataDir() + '\setup-code.txt.)' + #13#10#13#10;
    S := S + 'The TV Tender shortcut in the Start menu opens it again later.';
  end
  else
    S := 'TV Tender is installed but did not start. The log files are in ' + DataDir() + '\logs.';
  WizardForm.FinishedLabel.Caption := S;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
  begin
    RemoveService();
    PowerShell('Get-NetFirewallRule -Name TVTender-HTTP -ErrorAction SilentlyContinue | Remove-NetFirewallRule');
  end;
  if (CurUninstallStep = usPostUninstall) and DirExists(DataDir()) and not UninstallSilent() then
    if MsgBox('Also delete your TV Tender data (channel lists, people, players, settings and backups)?' + #13#10#13#10 +
      'Choose No to keep it in ' + DataDir() + ', so installing TV Tender again brings everything back.',
      mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
      DelTree(DataDir(), True, True, True);
end;
