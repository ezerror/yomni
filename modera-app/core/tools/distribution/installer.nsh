!macro customInstall
  DetailPrint "Preparing bundled plugins / 正在准备内置插件..."
  ExecWait '"$appExe" --prepare-plugin-cache' $0
  ${If} $0 != 0
    DetailPrint "Plugin preparation will retry on first launch / 插件准备将在首次启动时重试。"
  ${EndIf}
  IfFileExists "$newDesktopLink" 0 +2
    CreateShortCut "$newDesktopLink" "$appExe" "" "$INSTDIR\resources\modera.ico" 0
  IfFileExists "$newStartMenuLink" 0 +2
    CreateShortCut "$newStartMenuLink" "$appExe" "" "$INSTDIR\resources\modera.ico" 0
!macroend
