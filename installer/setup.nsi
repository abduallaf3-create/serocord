; Serocord installer stub: unpacks the files silently, then starts the app's own modern setup screen
; (Serocord.exe --setup), which handles options, shortcuts and registration.
Unicode true
SetCompressor /SOLID lzma
!include "FileFunc.nsh"
!define VERSION "1.6.1"
!define EXE "Serocord.exe"
!ifndef BIN
  !define BIN "..\target\x86_64-pc-windows-gnu\release"
!endif
Name "Serocord"
OutFile "Serocord-Setup.exe"
Icon "icon.ico"
InstallDir "$LOCALAPPDATA\Programs\Serocord"
RequestExecutionLevel user
SilentInstall silent
VIProductVersion "1.6.1.0"
VIAddVersionKey /LANG=1033 "ProductName" "Serocord"
VIAddVersionKey /LANG=1033 "FileDescription" "Serocord Setup"
VIAddVersionKey /LANG=1033 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1033 "CompanyName" "hoj2el"
VIAddVersionKey /LANG=1033 "LegalCopyright" "made by hoj2el. GPL-3.0 (Equicord, Vencord Arabic)"

Section "Main"
  ${GetParameters} $R0
  nsExec::Exec 'taskkill /F /IM ${EXE}'
  Sleep 400
  SetOutPath "$INSTDIR"
  File "${BIN}\${EXE}"
  File /nonfatal "${BIN}\WebView2Loader.dll"
  File "icon.ico"
  File "..\LICENSE"
  StrCmp $R0 "--update" silent normal
  silent:
    Exec '"$INSTDIR\${EXE}" --setup --silent'
    Goto done
  normal:
    Exec '"$INSTDIR\${EXE}" --setup'
  done:
SectionEnd
