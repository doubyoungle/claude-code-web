; Inno Setup script for Claude Code Web for Windows.
; build.mjs replaces the __PLACEHOLDER__ values and runs ISCC.exe.

[Setup]
AppId={{9F5F2B7C-4D6B-4B8D-9C31-6E0C2F5E8A41}
AppName=Claude Code Web
AppVersion=__VERSION__
AppVerName=Claude Code Web __VERSION__
AppPublisher=Claude Code Web
AppPublisherURL=https://github.com/doubyoungle/claude-code-web
DefaultDirName={localappdata}\Programs\Claude Code Web
DefaultGroupName=Claude Code Web
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog
ArchitecturesAllowed=__ARCH_ALLOWED__
ArchitecturesInstallIn64BitMode=__ARCH_MODE__
OutputDir=__OUTPUT_DIR__
OutputBaseFilename=Claude-Code-Web-Setup-__VERSION__-__ARCH__
SetupIconFile=__ICON_FILE__
UninstallDisplayIcon={app}\Claude Code Web.exe
Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no
AllowNoIcons=yes

[Languages]
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "附加任务："; Flags: unchecked

; Earlier versions left scoped Next responses that take precedence over
; server\app even when the new build disables disk writes. Only invalidate
; the generated route cache, never the profile or the whole install tree.
[InstallDelete]
Type: filesandordirs; Name: "{app}\payload\runtime\.next\server\route-cache"

[Files]
Source: "__STAGE_DIR__\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\Claude Code Web"; Filename: "{app}\Claude Code Web.exe"; WorkingDir: "{app}"
Name: "{group}\卸载 Claude Code Web"; Filename: "{uninstallexe}"
Name: "{autodesktop}\Claude Code Web"; Filename: "{app}\Claude Code Web.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\Claude Code Web.exe"; Description: "启动 Claude Code Web"; Flags: nowait postinstall skipifsilent

[Code]
function GetFileAttributesW(Path: String): LongWord;
  external 'GetFileAttributesW@kernel32.dll stdcall';

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Path, Root: String;
  Attr: LongWord;
begin
  Result := '';
  Root := ExpandConstant('{app}');
  Path := Root + '\payload\runtime\.next\server\route-cache';
  while Length(Path) > Length(Root) do
  begin
    Attr := GetFileAttributesW(Path);
    if (Attr <> $FFFFFFFF) and ((Attr and $400) <> 0) then
    begin
      Result := 'Cannot upgrade through a reparse point: ' + Path;
      Exit;
    end;
    Path := ExtractFileDir(Path);
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  RunKey, Command: String;
begin
  if CurUninstallStep = usUninstall then
  begin
    RunKey := 'Software\Microsoft\Windows\CurrentVersion\Run';
    if RegQueryStringValue(HKCU, RunKey, 'Claude Code Web', Command) then
      if CompareText(Command, ExpandConstant('"{app}\Claude Code Web.exe" --login')) = 0 then
        RegDeleteValue(HKCU, RunKey, 'Claude Code Web');
  end;
end;
