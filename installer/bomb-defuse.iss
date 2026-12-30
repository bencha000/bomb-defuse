; Bomb Defuse 标准 Windows 安装包（Inno Setup 6）
; 打包内容：仓库根目录的 PyInstaller 单文件桌面版 BombDefuse-Setup.exe
; 安装后为每用户安装（无需管理员权限），默认目录：%LOCALAPPDATA%\Programs\BombDefuse
; 编译：ISCC.exe installer\bomb-defuse.iss（或运行 installer\build.ps1）

#define MyAppName "Bomb Defuse"
#define MyAppVersion "1.0.0"
#define MyAppPublisher "Bomb Defuse"
#define MyAppExeName "BombDefuse.exe"
; 单文件桌面程序放在仓库根目录；这里只是把它作为安装内容拷贝进安装目录
#define MyAppSource "..\BombDefuse-Setup.exe"

[Setup]
; AppId 用于唯一标识安装项（Windows「应用和功能」/ 卸载注册表项），发布新版本时不要改动
AppId={{9B616433-EA6D-41A8-A3AA-6E98821A586C}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} {#MyAppVersion}
AppPublisher={#MyAppPublisher}
VersionInfoVersion=1.0.0.0
VersionInfoProductName={#MyAppName}
VersionInfoProductVersion=1.0.0.0
VersionInfoDescription=Bomb Defuse Setup
VersionInfoCompany={#MyAppPublisher}
VersionInfoCopyright=Copyright (C) 2026 Bomb Defuse

; 每用户安装：无需管理员权限，{autopf} 在 lowest 权限下映射为
; %LOCALAPPDATA%\Programs（用户仍可在向导中选择其他目录）
PrivilegesRequired=lowest
DefaultDirName={autopf}\BombDefuse
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
DisableWelcomePage=no
ShowLanguageDialog=auto

; 输出到脚本所在目录的 BombDefuse-Installer.exe（不覆盖根目录的便携单文件）
OutputDir=.
OutputBaseFilename=BombDefuse-Installer
SetupIconFile=app.ico
UninstallDisplayIcon={app}\{#MyAppExeName}
UninstallDisplayName={#MyAppName}

Compression=lzma2/max
SolidCompression=yes
WizardStyle=modern
; 单文件桌面程序为 64 位 PE（PyInstaller x64）
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible

[Languages]
Name: "chinesesimplified"; MessagesFile: "languages\ChineseSimplified.isl"
Name: "english"; MessagesFile: "compiler:Default.isl"

[Files]
Source: "{#MyAppSource}"; DestDir: "{app}"; DestName: "{#MyAppExeName}"; Flags: ignoreversion

[Icons]
; 开始菜单：主程序 + 卸载入口
Name: "{autoprograms}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; Comment: "{#MyAppName}"
Name: "{autoprograms}\Uninstall {#MyAppName}"; Filename: "{uninstallexe}"; Comment: "Uninstall {#MyAppName}"
; 桌面快捷方式
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; WorkingDir: "{app}"; Comment: "{#MyAppName}"

[Run]
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#MyAppName}}"; Flags: nowait postinstall skipifsilent
