!macro customInstall
  IfFileExists "$newDesktopLink" 0 +2
    CreateShortCut "$newDesktopLink" "$appExe" "" "$INSTDIR\resources\modera.ico" 0
  IfFileExists "$newStartMenuLink" 0 +2
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$INSTDIR\resources\modera.ico" 0
!macroend
