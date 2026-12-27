Unicode true
RequestExecutionLevel user
SetCompressor /SOLID zlib
!include "MUI2.nsh"
!include "x64.nsh"
!define TITLE "ChatGPT 对话标记"
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ChatGPTBookmarks"
Name "${TITLE}"
OutFile "..\ChatGPT-Bookmarks-2.0-Setup-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\ChatGPTBookmarks"
Icon "${WORK}\bookmark.ico"
UninstallIcon "${WORK}\bookmark.ico"
VIProductVersion "2.0.0.0"
VIAddVersionKey "ProductName" "${TITLE}"
VIAddVersionKey "FileDescription" "${TITLE} 安装程序"
VIAddVersionKey "FileVersion" "2.0.0"
VIAddVersionKey "LegalCopyright" "兰彻"
BrandingText "ChatGPT 对话标记 2.0.0"
!define MUI_WELCOMEPAGE_TITLE "安装 ChatGPT 对话标记"
!define MUI_WELCOMEPAGE_TEXT "安装到当前用户，并在桌面和开始菜单创建快捷方式。已包含 Node.js 运行环境。$\r$\n$\r$\n需要已安装 ChatGPT Windows 桌面版。助手通过本机调试通道加载标记功能。请仅在可信电脑上使用。$\r$\n$\r$\n安装前请退出已安装的新版助手。安装不会关闭 ChatGPT 或清除标记。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\ChatGPTBookmarks.exe"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!define MUI_FINISHPAGE_RUN_TEXT "启动 ChatGPT 对话标记"
!define MUI_FINISHPAGE_TEXT "请先启动 ChatGPT，再双击桌面的「ChatGPT 对话标记」。若提示重启 ChatGPT，请先保存草稿。"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "请使用 64 位 Windows。"
    Abort
  ${EndIf}
FunctionEnd

Section
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File "${WORK}\ChatGPTBookmarks.exe"
  SetOverwrite ifnewer
  File "/oname=node.exe" "${NODEEXE}"
  SetOverwrite on
  File "/oname=Node-LICENSE.txt" "${WORK}\LICENSE"
  SetOutPath "$INSTDIR\插件"
  File "..\插件\content.js"
  SetOutPath "$INSTDIR\桌面版"
  File "..\桌面版\ChatGPT标记助手.mjs"
  File "..\桌面版\注入器.mjs"
  File "..\桌面版\cdp.mjs"
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortCut "$DESKTOP\${TITLE}.lnk" "$INSTDIR\ChatGPTBookmarks.exe"
  CreateShortCut "$SMPROGRAMS\${TITLE}.lnk" "$INSTDIR\ChatGPTBookmarks.exe"
  WriteRegStr HKCU "${UNKEY}" "DisplayName" "${TITLE}"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "2.0.0"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\ChatGPTBookmarks.exe"
  WriteRegStr HKCU "${UNKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$DESKTOP\${TITLE}.lnk"
  Delete "$SMPROGRAMS\${TITLE}.lnk"
  DeleteRegKey HKCU "${UNKEY}"
  Delete "$INSTDIR\ChatGPTBookmarks.exe"
  Delete "$INSTDIR\node.exe"
  Delete "$INSTDIR\Node-LICENSE.txt"
  Delete "$INSTDIR\插件\content.js"
  Delete "$INSTDIR\桌面版\ChatGPT标记助手.mjs"
  Delete "$INSTDIR\桌面版\注入器.mjs"
  Delete "$INSTDIR\桌面版\cdp.mjs"
  Delete "$INSTDIR\桌面版\日志\助手.log"
  Delete "$INSTDIR\桌面版\日志\助手.旧.log"
  RMDir "$INSTDIR\桌面版\日志"
  RMDir "$INSTDIR\桌面版"
  RMDir "$INSTDIR\插件"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
