; Built by build.ps1 after packaging the portable directory.
#ifndef AppVersion
  #error AppVersion is required
#endif

[Setup]
AppId=dev.ii.tools.windows
AppName=ii tools
AppVersion={#AppVersion}
AppPublisher=ii tools
AppPublisherURL=https://github.com/P3DROVFX/ii-tools
AppSupportURL=https://github.com/P3DROVFX/ii-tools/issues
VersionInfoVersion={#AppVersion}
DefaultDirName={localappdata}\Programs\ii tools
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.22000
WizardStyle=modern
Compression=lzma2
SolidCompression=yes
SetupIconFile=assets\ii-tools.ico
UninstallDisplayIcon={app}\ii-tools-windows.exe
OutputDir=target\dist
OutputBaseFilename=ii-tools-windows-{#AppVersion}-x64-setup

[Languages]
Name: "en"; MessagesFile: "compiler:Default.isl"
Name: "ptBR"; MessagesFile: "compiler:Languages\BrazilianPortuguese.isl"

[InstallDelete]
Type: files; Name: "{app}\ui\ii-tools-ui.exe.config"

[Files]
Source: "target\package\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs

[Icons]
Name: "{userprograms}\ii tools"; Filename: "{app}\ii-tools-windows.exe"; AppUserModelID: "dev.ii.tools.windows"

[Registry]
Root: HKCU; Subkey: "Software\Classes\AppUserModelId\dev.ii.tools.windows"; ValueType: string; ValueName: "DisplayName"; ValueData: "ii tools"; Flags: uninsdeletekey
Root: HKCU; Subkey: "Software\Classes\AppUserModelId\dev.ii.tools.windows"; ValueType: string; ValueName: "IconUri"; ValueData: "{app}\ui\logo.png"
Root: HKCU; Subkey: "Software\Microsoft\Windows\CurrentVersion\Run"; ValueName: "ii tools"; Flags: dontcreatekey uninsdeletevalue

[Run]
Filename: "{app}\ii-tools-windows.exe"; Description: "{cm:LaunchProgram,ii tools}"; Flags: nowait postinstall skipifsilent

[Code]
{ Closes the app in the notification area, installed or portable, before its files change. }
function StopApp(const Exe: String): Boolean;
var
  Code, Wait: Integer;
begin
  Result := not CheckForMutexes('Local\dev.ii.tools.windows');
  if Result or not Exec(Exe, '--quit', '', SW_HIDE, ewWaitUntilTerminated, Code) then
    Exit;
  for Wait := 1 to 50 do
  begin
    Result := not CheckForMutexes('Local\dev.ii.tools.windows');
    if Result then
      Exit;
    Sleep(200);
  end;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
begin
  Result := '';
  if not CheckForMutexes('Local\dev.ii.tools.windows') then
    Exit;
  ExtractTemporaryFile('ii-tools-windows.exe');
  if not StopApp(ExpandConstant('{tmp}\ii-tools-windows.exe')) then
    Result := FmtMessage(SetupMessage(msgSetupAppRunningError), ['ii tools']);
end;

function InitializeUninstall: Boolean;
begin
  Result := StopApp(ExpandConstant('{app}\ii-tools-windows.exe'));
  if not Result then
    SuppressibleMsgBox(FmtMessage(SetupMessage(msgUninstallAppRunningError), ['ii tools']), mbError, MB_OK, IDOK);
end;
