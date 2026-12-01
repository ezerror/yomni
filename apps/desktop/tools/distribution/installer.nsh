!macro customInstall
  WriteRegStr SHCTX "Software\Classes\yomni" "" "URL:Yomni Conversation"
  WriteRegStr SHCTX "Software\Classes\yomni" "URL Protocol" ""
  WriteRegStr SHCTX "Software\Classes\yomni\shell\open\command" "" '$\"$appExe$\" -- $\"%1$\"'
  IfFileExists "$newDesktopLink" 0 +2
    CreateShortCut "$newDesktopLink" "$appExe" "" "$INSTDIR\resources\yomni.ico" 0
  IfFileExists "$newStartMenuLink" 0 +2
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$INSTDIR\resources\yomni.ico" 0
!macroend

!macro customUnInstall
  ReadRegStr $0 SHCTX "Software\Classes\yomni\shell\open\command" ""
  StrCmp $0 '$\"$INSTDIR\${APP_EXECUTABLE_FILENAME}$\" -- $\"%1$\"' 0 +2
    DeleteRegKey SHCTX "Software\Classes\yomni"
!macroend
