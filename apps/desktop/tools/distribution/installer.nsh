; Application updates use their own verified download directory.
!define YOMNI_SKIP_INSTALLER_COPY

!macro customExtractAppPayload FILE
  File /oname=$PLUGINSDIR\yomni-7za.exe "${YOMNI_7ZA}"
  nsExec::ExecToLog '"$PLUGINSDIR\yomni-7za.exe" x -y -aoa -bd -bso0 -bsp0 "-o$INSTDIR\." "${FILE}"'
  Pop $0
  ${If} $0 != "0"
    SetErrorLevel 2
    MessageBox MB_OK|MB_ICONEXCLAMATION "$(decompressionFailed)$\n$0" /SD IDOK
    Quit
  ${EndIf}
!macroend

!macro customInit
  # The parent process must not hold the directory the old uninstaller moves.
  SetOutPath "$TEMP"
!macroend

!macro customInstall
  SetOutPath "$INSTDIR\resources\third-party\7zip"
  File "${YOMNI_7ZA_LICENSE}"
  File "${YOMNI_7ZA_COPYING}"
  File "${YOMNI_7ZA_SOURCE}"
  SetOutPath "$INSTDIR"
  WriteRegStr SHCTX "Software\Classes\yomni" "" "URL:Yomni Conversation"
  WriteRegStr SHCTX "Software\Classes\yomni" "URL Protocol" ""
  WriteRegStr SHCTX "Software\Classes\yomni\shell\open\command" "" '$\"$appExe$\" -- $\"%1$\"'
  IfFileExists "$newDesktopLink" 0 +2
    CreateShortCut "$newDesktopLink" "$appExe" "" "$INSTDIR\resources\yomni.ico" 0
  IfFileExists "$newStartMenuLink" 0 +2
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$INSTDIR\resources\yomni.ico" 0
!macroend

!macro failAppRemoval
  SetErrorLevel 2
  MessageBox MB_OK|MB_ICONEXCLAMATION "$(uninstallFailed)" /SD IDOK
  Quit
!macroend

!macro customRemoveFiles
  SetOutPath "$TEMP"
  StrCpy $0 "$INSTDIR"
  ${If} ${isUpdated}
    # Move the whole tree on the same volume before deleting it.
    ${StdUtils.GetParentPath} $1 "$INSTDIR"
    ClearErrors
    GetTempFileName $0 "$1"
    ${If} ${Errors}
      !insertmacro failAppRemoval
    ${EndIf}
    Delete "$0"
    ClearErrors
    Rename "$INSTDIR" "$0"
    ${If} ${Errors}
      !insertmacro failAppRemoval
    ${EndIf}
  ${EndIf}

  StrCpy $1 $0 2
  ${If} $1 == "\\"
    StrCpy $1 $0 "" 2
    StrCpy $0 "\\?\UNC\$1"
  ${Else}
    StrCpy $0 "\\?\$0"
  ${EndIf}
  ClearErrors
  RMDir /r "$0"
  ${If} ${Errors}
    !insertmacro failAppRemoval
  ${EndIf}

  ReadRegStr $0 SHCTX "Software\Classes\yomni\shell\open\command" ""
  StrCmp $0 '$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\" -- $\"%1$\"' 0 +2
    DeleteRegKey SHCTX "Software\Classes\yomni"
!macroend
