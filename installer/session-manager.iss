; Session Manager for Windows: Node.js and the app in one installer.
; Built by scripts/build-installer.ts, which stages the files and passes the defines below:
;   ISCC /DAppVersion=1.2.3 /DVersionInfo=1.2.3.0 /DStageDir=<stage> /DOutputDir=<output> installer\session-manager.iss
;
; Components: the worker (this computer runs AI sessions), the manager (the dashboard), and the
; `session-manager` command on PATH (for giving AI apps the session tools). After copying, the
; worker joins, or the manager is set up, in a window that shows what happens (it asks for the
; pairing code itself, so the code is never on a command line or in the setup log), and either is
; started as a scheduled task (at sign-in) or a service (at boot).
; An upgrade (the part has its settings already) only replaces the files and starts the part again
; the way it was started before, with no questions, so /SILENT and /VERYSILENT need nothing else.
; A first install can be unattended too: /URL=, /ROOTS= and /PORT= fill in the pages.
; It always installs into Program Files: the folder is put on the machine's PATH and run by a
; service, so it must not be one an ordinary account can change.
; Uninstalling stops and removes them and the app; settings and data are kept unless asked.

#ifndef AppVersion
  #define AppVersion "0.0.0-development"
#endif
#ifndef VersionInfo
  #define VersionInfo "0.0.0.0"
#endif
#ifndef StageDir
  #define StageDir "output\stage"
#endif
#ifndef OutputDir
  #define OutputDir "output"
#endif

[Setup]
AppId={{D9E06F9B-5FDE-4F7D-8DA3-ADD0621B3D76}
AppName=Session Manager
AppVersion={#AppVersion}
AppVerName=Session Manager {#AppVersion}
AppPublisher=Session Manager contributors
DefaultDirName={autopf}\Session Manager
DisableDirPage=yes
UsePreviousAppDir=no
; How each part starts is read from what is installed (see PresetMode), not from the last run of Setup:
; it may have been changed since with `session-manager service install --mode`.
UsePreviousTasks=no
DisableProgramGroupPage=yes
OutputDir={#OutputDir}
OutputBaseFilename=session-manager-setup-{#AppVersion}
Compression=lzma2/max
SolidCompression=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
PrivilegesRequired=admin
WizardStyle=modern
LicenseFile={#StageDir}\app\LICENSE
VersionInfoVersion={#VersionInfo}
UninstallDisplayName=Session Manager
UninstallDisplayIcon={app}\node\node.exe
ChangesEnvironment=yes
SetupLogging=yes

[Types]
Name: "worker"; Description: "Worker: this computer runs AI sessions"
Name: "manager"; Description: "Manager: the dashboard, on a computer that is always on"
Name: "custom"; Description: "Choose what to install"; Flags: iscustom

[Components]
Name: "worker"; Description: "Worker (runs AI sessions on this computer)"; Types: worker
Name: "manager"; Description: "Manager (dashboard, API and database)"; Types: manager
Name: "tools"; Description: "Session tools for AI apps (the session-manager command, on PATH)"; Types: worker manager custom

[Tasks]
Name: "atboot"; Description: "Start at boot, before anyone signs in (a small Windows service); otherwise when you sign in"

[Dirs]
; Administrators and the system may change it; everyone else may only read and run it.
Name: "{app}"; Permissions: admins-full system-full users-readexec

[InstallDelete]
; What an older version left behind: replaced whole, so no stale file is ever loaded.
Type: filesandordirs; Name: "{app}\app"
Type: filesandordirs; Name: "{app}\node"

[Files]
Source: "{#StageDir}\node\*"; DestDir: "{app}\node"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#StageDir}\app\*"; DestDir: "{app}\app"; Flags: recursesubdirs createallsubdirs ignoreversion
Source: "{#StageDir}\session-manager.cmd"; DestDir: "{app}"; Flags: ignoreversion
Source: "{#StageDir}\setup-steps.ps1"; DestDir: "{app}"; Flags: ignoreversion

[Registry]
Root: HKLM; Subkey: "SYSTEM\CurrentControlSet\Control\Session Manager\Environment"; ValueType: expandsz; ValueName: "Path"; ValueData: "{olddata};{app}"; Components: tools; Check: NeedsAddPath(ExpandConstant('{app}'))

[Run]
Filename: "powershell.exe"; Parameters: "{code:WorkerSteps}"; Components: worker; Flags: runasoriginaluser waituntilterminated dontlogparameters; StatusMsg: "Joining this computer to your manager..."
Filename: "powershell.exe"; Parameters: "{code:ManagerSteps}"; Components: manager; Flags: runasoriginaluser waituntilterminated dontlogparameters; StatusMsg: "Setting up the manager..."

[UninstallRun]
Filename: "{app}\node\node.exe"; Parameters: """{app}\app\src\cli\main.ts"" service uninstall --role worker"; Flags: runhidden waituntilterminated; RunOnceId: "RemoveWorker"; Components: worker
Filename: "{app}\node\node.exe"; Parameters: """{app}\app\src\cli\main.ts"" service uninstall --role manager"; Flags: runhidden waituntilterminated; RunOnceId: "RemoveManager"; Components: manager

[Messages]
FinishedLabel=Session Manager is installed.%n%nCheck this computer any time with: session-manager doctor%nGive an AI app the session tools with: session-manager mcp install <app>

[Code]
const
  ProfileKey = 'Software\Session Manager';

var
  WorkerPage: TInputQueryWizardPage;
  ManagerPage: TInputQueryWizardPage;
  { What is set up already, found before PrepareToInstall takes the old copy out of Task Scheduler. }
  WorkerJoined, ManagerSetUp: Boolean;
  { How each part starts now: 'service', 'task', or '' (not installed as either). }
  WorkerWas, ManagerWas: String;
  { The tasks page was given the mode found; whether "Start at boot" was ticked then. }
  Preset, PresetBoot: Boolean;

{ The settings folder of the person installing: the one the last install noted, else this account's. }
function DataDir: String;
var
  Profile: String;
begin
  Result := GetEnv('SM_DATA_DIR');
  if Result <> '' then exit;
  if not RegQueryStringValue(HKLM, ProfileKey, 'Profile', Profile) or not DirExists(Profile) then
    Profile := ExpandConstant('{%USERPROFILE}');
  Result := Profile + '\.session-manager';
end;

{ How a part starts now: its service (which starts its task at boot), only its task (at sign-in), or neither. }
function StartedAs(const Role: String): String;
var
  Service, Task: String;
  Code: Integer;
begin
  Result := '';
  if Role = 'manager' then Service := 'session-manager' else Service := 'session-manager-worker';
  Task := 'Session Manager (' + Role + ')';
  if RegKeyExists(HKLM, 'SYSTEM\CurrentControlSet\Services\' + Service) then
    Result := 'service'
  else if Exec(ExpandConstant('{sys}\schtasks.exe'), '/Query /TN "' + Task + '"', '', SW_HIDE, ewWaitUntilTerminated, Code) and (Code = 0) then
    Result := 'task';
  Log(Role + ' starts now as: ' + Result);
end;

{ /TASKS= or /MERGETASKS= on the command line: the person running Setup chose the start mode. }
function TasksGiven: Boolean;
var
  I: Integer;
begin
  Result := False;
  for I := 1 to ParamCount do
    if (Pos('/TASKS=', Uppercase(ParamStr(I))) = 1) or (Pos('/MERGETASKS=', Uppercase(ParamStr(I))) = 1) then
      Result := True;
end;

procedure InitializeWizard;
begin
  WorkerPage := CreateInputQueryPage(wpSelectTasks, 'Join your manager',
    'Which manager to join. A window asks for the pairing code after copying.',
    'Make a code in the dashboard (Access, Computers, Add a computer), or on the manager''s computer with: session-manager manager pair');
  WorkerPage.Add('Manager address, as the dashboard is opened (like https://manager.example.ts.net:7443):', False);
  WorkerPage.Add('Folders AI sessions may run in, comma-separated (empty: your github folder, or you are asked):', False);
  ManagerPage := CreateInputQueryPage(WorkerPage.ID, 'Manager',
    'The port the dashboard listens on.',
    'Keep 7400 unless something else uses it (another copy of Session Manager, say). An existing manager keeps its tokens.');
  ManagerPage.Add('Port:', False);
  { For an unattended first install; the pages check them as if they were typed. }
  WorkerPage.Values[0] := ExpandConstant('{param:URL|}');
  WorkerPage.Values[1] := ExpandConstant('{param:ROOTS|}');
  ManagerPage.Values[0] := ExpandConstant('{param:PORT|7400}');

  WorkerJoined := FileExists(DataDir + '\worker.json');
  ManagerSetUp := FileExists(DataDir + '\manager.json');
  WorkerWas := StartedAs('worker');
  ManagerWas := StartedAs('manager');
  Log('Settings in ' + DataDir + ': worker joined ' + IntToStr(Ord(WorkerJoined)) + ', manager set up ' + IntToStr(Ord(ManagerSetUp)));
end;

{ A part set up already keeps its settings: its page (and the check of what is typed there) is skipped. }
function ShouldSkipPage(PageID: Integer): Boolean;
begin
  Result := ((PageID = WorkerPage.ID) and (not WizardIsComponentSelected('worker') or WorkerJoined))
    or ((PageID = ManagerPage.ID) and (not WizardIsComponentSelected('manager') or ManagerSetUp));
end;

{ The first time the tasks page comes up (it does on a silent install too, after the command line's
  tasks are applied), "Start at boot" is set to how the part starts now, unless the command line chose. }
procedure CurPageChanged(CurPageID: Integer);
var
  Was: String;
begin
  if (CurPageID <> wpSelectTasks) or Preset then exit;
  Preset := True;
  if not TasksGiven then
  begin
    Was := '';
    if WizardIsComponentSelected('worker') then Was := WorkerWas;
    if (Was = '') and WizardIsComponentSelected('manager') then Was := ManagerWas;
    if Was = 'service' then WizardSelectTasks('atboot')
    else if Was = 'task' then WizardSelectTasks('!atboot');
  end;
  PresetBoot := WizardIsTaskSelected('atboot');
end;

{ Only characters an address may have, and never a quote. }
function SafeText(const Text, Allowed: String): Boolean;
var
  I: Integer;
begin
  Result := True;
  for I := 1 to Length(Text) do
    if Pos(Text[I], Allowed) = 0 then
    begin
      Result := False;
      exit;
    end;
end;

function NextButtonClick(CurPageID: Integer): Boolean;
var
  Url: String;
  Port: Integer;
begin
  Result := True;
  if CurPageID = WorkerPage.ID then
  begin
    Url := Trim(WorkerPage.Values[0]);
    if ((Pos('http://', Lowercase(Url)) <> 1) and (Pos('https://', Lowercase(Url)) <> 1))
      or not SafeText(Url, 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.:/-_[]%') then
    begin
      SuppressibleMsgBox('Give the manager''s address as the dashboard is opened, starting with http:// or https:// (unattended: /URL=).', mbError, MB_OK, IDOK);
      Result := False;
    end
    else if Pos('"', WorkerPage.Values[1]) > 0 then
    begin
      SuppressibleMsgBox('A folder cannot have a " in it.', mbError, MB_OK, IDOK);
      Result := False;
    end;
  end;
  if CurPageID = ManagerPage.ID then
  begin
    Port := StrToIntDef(Trim(ManagerPage.Values[0]), 0);
    if (Port < 1) or (Port > 65535) then
    begin
      SuppressibleMsgBox('The port is a number from 1 to 65535 (unattended: /PORT=).', mbError, MB_OK, IDOK);
      Result := False;
    end;
  end;
end;

{ How a part is started after copying: as it was, unless the start mode was chosen (on the command
  line, or by changing "Start at boot" on the tasks page); a new part as "Start at boot" says. }
function Mode(const Was: String): String;
begin
  if (Was <> '') and not TasksGiven and (not Preset or (WizardIsTaskSelected('atboot') = PresetBoot)) then
    Result := Was
  else if WizardIsTaskSelected('atboot') then
    Result := 'service'
  else
    Result := 'task';
end;

{ What the steps window is told besides its role: an upgrade asks nothing, and a silent Setup waits for no key. }
function StepsFlags(Upgrade: Boolean): String;
begin
  Result := '';
  if Upgrade then Result := Result + ' -Upgrade';
  if WizardSilent then Result := Result + ' -NoWait';
end;

function StepsScript: String;
begin
  Result := '-NoProfile -ExecutionPolicy Bypass -File "' + ExpandConstant('{app}\setup-steps.ps1') + '"';
end;

function WorkerSteps(Param: String): String;
begin
  Result := StepsScript + ' -Role worker -Mode ' + Mode(WorkerWas) + StepsFlags(WorkerJoined);
  if WorkerJoined then exit;
  Result := Result + ' -Url "' + Trim(WorkerPage.Values[0]) + '"';
  if Trim(WorkerPage.Values[1]) <> '' then
    Result := Result + ' -Roots "' + Trim(WorkerPage.Values[1]) + '"';
end;

function ManagerSteps(Param: String): String;
begin
  Result := StepsScript + ' -Role manager -Mode ' + Mode(ManagerWas) + StepsFlags(ManagerSetUp);
  if not ManagerSetUp then Result := Result + ' -Port ' + IntToStr(StrToIntDef(Trim(ManagerPage.Values[0]), 7400));
end;

function NeedsAddPath(Dir: String): Boolean;
var
  Path: String;
begin
  if not RegQueryStringValue(HKLM, 'SYSTEM\CurrentControlSet\Control\Session Manager\Environment', 'Path', Path) then
  begin
    Result := True;
    exit;
  end;
  Result := Pos(';' + Uppercase(Dir) + ';', ';' + Uppercase(Path) + ';') = 0;
end;

{ An older copy is running: it is stopped (and taken out of Task Scheduler) before its files are replaced; the steps after copying start it again. }
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Node, Cli: String;
  Code: Integer;
begin
  Result := '';
  Node := ExpandConstant('{app}\node\node.exe');
  Cli := ExpandConstant('{app}\app\src\cli\main.ts');
  if FileExists(Node) and FileExists(Cli) then
  begin
    Exec(Node, '"' + Cli + '" service uninstall --role worker', '', SW_HIDE, ewWaitUntilTerminated, Code);
    Exec(Node, '"' + Cli + '" service uninstall --role manager', '', SW_HIDE, ewWaitUntilTerminated, Code);
  end;
end;

{ Setup runs as an administrator, who may not be the person installing. That person's own profile
  (where their settings go) is found by having them mark their registry hive with a random value,
  then finding the hive with that mark; it is kept where only administrators can change it, for
  the uninstaller. }
procedure RememberProfile;
var
  Nonce, Mark, Profile: String;
  Sids: TArrayOfString;
  I, Code: Integer;
begin
  Nonce := GetSHA1OfString(GetDateTimeString('yyyymmddhhnnsszzz', #0, #0) + IntToStr(Random(2147483647)) + ExpandConstant('{tmp}'));
  if not ExecAsOriginalUser(ExpandConstant('{cmd}'), '/c reg add "HKCU\Software\Session Manager\Setup" /v Marker /d ' + Nonce +
    ' /f >nul && reg add "HKCU\Software\Session Manager\Setup" /v Profile /d "%USERPROFILE%" /f >nul', '', SW_HIDE, ewWaitUntilTerminated, Code) then exit;
  if not RegGetSubkeyNames(HKEY_USERS, '', Sids) then exit;
  for I := 0 to GetArrayLength(Sids) - 1 do
    if RegQueryStringValue(HKEY_USERS, Sids[I] + '\Software\Session Manager\Setup', 'Marker', Mark) and (Mark = Nonce) then
    begin
      if RegQueryStringValue(HKEY_USERS, Sids[I] + '\Software\Session Manager\Setup', 'Profile', Profile)
        and DirExists(Profile) and (Pos('..', Profile) = 0) then
        RegWriteStringValue(HKLM, ProfileKey, 'Profile', Profile);
      RegDeleteKeyIncludingSubkeys(HKEY_USERS, Sids[I] + '\Software\Session Manager\Setup');
    end;
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssPostInstall then RememberProfile;
end;

procedure RemovePath(Dir: String);
var
  Path: String;
  At: Integer;
begin
  if not RegQueryStringValue(HKLM, 'SYSTEM\CurrentControlSet\Control\Session Manager\Environment', 'Path', Path) then exit;
  At := Pos(';' + Uppercase(Dir), Uppercase(Path));
  if At = 0 then exit;
  Delete(Path, At, Length(Dir) + 1);
  RegWriteExpandStringValue(HKLM, 'SYSTEM\CurrentControlSet\Control\Session Manager\Environment', 'Path', Path);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Profile, Data: String;
begin
  if CurUninstallStep <> usPostUninstall then exit;
  RemovePath(ExpandConstant('{app}'));
  if not RegQueryStringValue(HKLM, ProfileKey, 'Profile', Profile) then Profile := ExpandConstant('{%USERPROFILE}');
  RegDeleteKeyIncludingSubkeys(HKLM, ProfileKey);
  Data := Profile + '\.session-manager';
  if UninstallSilent or not DirExists(Data) then exit;
  if MsgBox('Also delete your Session Manager settings and data (' + Data + '), including this computer''s token? It would have to join again.',
    mbConfirmation, MB_YESNO or MB_DEFBUTTON2) = IDYES then
    DelTree(Data, True, True, True);
  MsgBox('This computer''s token still works until you take it back: in the dashboard, open Access, Computers, and choose Take back next to it.',
    mbInformation, MB_OK);
end;
