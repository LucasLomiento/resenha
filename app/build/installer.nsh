# quitAndInstall inicia o Setup antes de o Electron sair. O PowerShell 5.1 usado
# pelo electron-builder 26 pode ignorar o último processo (electron-builder#10454).
# Espere antes de chamar o desinstalador antigo, que já vem embutido em cada versão.

!macro checkResenhaFile relative
  StrCpy $1 "$INSTDIR\${relative}"
  # OPEN_EXISTING, acesso DELETE necessário para renomear e todos os modos de
  # compartilhamento. Só abre e fecha o handle. Nunca apaga ou renomeia o arquivo.
  System::Call 'kernel32::CreateFileW(w r1, i 0x10000, i 7, p 0, i 3, i 0, p 0) p.r2 ?e'
  Pop $3
  ${If} $2 P<> -1
    System::Call 'kernel32::CloseHandle(p r2)'
  ${ElseIf} $3 == 32  # ERROR_SHARING_VIOLATION
  ${OrIf} $3 == 33    # ERROR_LOCK_VIOLATION
    Goto resenhaBusy
  ${EndIf}
!macroend

!macro customInit
  ${If} ${isUpdated}
  ${AndIf} ${FileExists} "$INSTDIR\${APP_EXECUTABLE_FILENAME}"
    Push $0
    Push $1
    Push $2
    Push $3
    resenhaRetry:
      StrCpy $0 60
    resenhaCheck:
      # Um processo com o mesmo nome em outra pasta só pode causar uma espera
      # limitada. Nunca encerrar um processo ou recusar a atualização pelo nome.
      ${If} $0 > 0
        ${nsProcess::FindProcess} "${APP_EXECUTABLE_FILENAME}" $1
        StrCmp $1 0 resenhaWait
      ${EndIf}
      !insertmacro checkResenhaFile "${APP_EXECUTABLE_FILENAME}"
      !insertmacro checkResenhaFile "resources\app.asar"
      !insertmacro checkResenhaFile "resources\librespot.exe"
      Goto resenhaReady

    resenhaBusy:
      ${If} $0 > 0
        Goto resenhaWait
      ${EndIf}
      # O app fica na bandeja ao fechar a janela. Identifique o arquivo antes
      # de tocar na instalação. A pessoa pode liberar o arquivo e tentar de novo.
      StrCpy $2 "Quit Resenha from the system tray and click Retry. This file is still in use"
      ${If} $LANGUAGE == 1046
      ${OrIf} $LANGUAGE == 2070
        StrCpy $2 "No ícone perto do relógio, escolha 'Fechar o Resenha' e clique em Repetir. Este arquivo ainda está em uso"
      ${ElseIf} $LANGUAGE == 3082
      ${OrIf} $LANGUAGE == 1034
        StrCpy $2 "Elige 'Cerrar Resenha' en el icono junto al reloj y pulsa Reintentar. Este archivo sigue en uso"
      ${EndIf}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$2$\r$\n$1" IDRETRY resenhaRetry
      SetErrorLevel 2
      Quit

    resenhaWait:
      Sleep 250
      IntOp $0 $0 - 1
      Goto resenhaCheck
    resenhaReady:
      ${nsProcess::Unload}
      Pop $3
      Pop $2
      Pop $1
      Pop $0
      ClearErrors
  ${EndIf}
!macroend
