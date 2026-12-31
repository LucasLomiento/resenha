# makensis -WX app/test/installer.nsi
# Execute app/test/installer-test.exe no Windows ou com Wine. A saída esperada é 0.
# Só usa a pasta temporária do NSIS. Nenhum programa é instalado ou removido.
Unicode true
SilentInstall silent
RequestExecutionLevel user
OutFile "installer-test.exe"
!include LogicLib.nsh
!include "../build/installer.nsh"

!define APP_EXECUTABLE_FILENAME "Resenha.exe"
!define isUpdated '1 = 1'
!define nsProcess::FindProcess '!insertmacro testProcess'
!define nsProcess::Unload 'Nop'
Var attempts
Var held

!macro testProcess file result
  IntOp $attempts $attempts + 1
  # Na primeira sondagem o último processo ainda está vivo. Na segunda
  # ele saiu, mas o arquivo continua ocupado. Na terceira, tudo foi liberado.
  StrCpy ${result} 1
  ${If} $attempts == 1
    StrCpy ${result} 0
  ${ElseIf} $attempts == 2
    StrCpy $4 "$INSTDIR\resources\app.asar"
    System::Call 'kernel32::CreateFileW(w r4, i 0x40000000, i 1, p 0, i 2, i 0, p 0) p.r5'
    StrCpy $held $5
    ${If} $held P= -1
      SetErrorLevel 3
      Quit
    ${EndIf}
  ${ElseIf} $attempts == 3
    System::Call 'kernel32::CloseHandle(p $held)'
  ${ElseIf} $attempts > 3
    SetErrorLevel 4
    Quit
  ${EndIf}
!macroend

Section
  InitPluginsDir
  StrCpy $INSTDIR "$PLUGINSDIR\Resenha"
  CreateDirectory "$INSTDIR\resources"
  FileOpen $0 "$INSTDIR\Resenha.exe" w
  FileClose $0
  StrCpy $attempts 0
  !insertmacro customInit
  ${If} $attempts != 3
  ${OrIfNot} ${FileExists} "$INSTDIR\resources\app.asar"
    SetErrorLevel 5
    Quit
  ${EndIf}
  SetErrorLevel 0
SectionEnd
