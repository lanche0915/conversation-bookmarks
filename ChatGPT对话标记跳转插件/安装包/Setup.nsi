Unicode true
ManifestDPIAware true
ManifestDPIAwareness PerMonitorV2,PerMonitor
RequestExecutionLevel user
SetCompressor /SOLID zlib
!include "MUI2.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"
!define PS "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
!macro StopMonitor
  IfFileExists "$INSTDIR\快捷方式.ps1" 0 +2
    ExecWait '"$INSTDIR\ChatGPTBookmarks.exe" --stop-watch'
!macroend

!define TITLE "ChatGPT 对话标记"
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ChatGPTBookmarks"
Name "${TITLE}"
OutFile "..\ChatGPT-Bookmarks-4.3.1-Setup-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\ChatGPTBookmarks"
Icon "${WORK}\bookmark.ico"
UninstallIcon "${WORK}\bookmark.ico"
VIProductVersion "4.3.1.0"
VIAddVersionKey "ProductName" "${TITLE}"
VIAddVersionKey "FileDescription" "${TITLE} 安装程序"
VIAddVersionKey "FileVersion" "4.3.1"
VIAddVersionKey "LegalCopyright" "兰彻"
BrandingText "ChatGPT 对话标记 4.3.1"
!define MUI_WELCOMEPAGE_TITLE "安装 ChatGPT 对话标记"
!define MUI_WELCOMEPAGE_TEXT "使用桌面和开始菜单中的 ChatGPT 图标同时打开应用和标记面板。安装会备份原快捷方式，卸载时还原。$\r$\n$\r$\n安装程序会为当前用户添加登录时启动的等待进程。助手通过本机调试通道连接应用，请仅在可信设备上使用。$\r$\n$\r$\n安装前请先退出旧助手。不会关闭应用或清除标记。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\ChatGPTBookmarks.exe"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!define MUI_FINISHPAGE_RUN_TEXT "启动 ChatGPT"
!define MUI_FINISHPAGE_TEXT "从桌面打开 ChatGPT，选中文字即可标记。点右侧书签，再点底部齿轮查看「功能指南」。$\r$\n$\r$\n截图、脑图和 Obsidian 接入可自行开启。没有 Obsidian 也能画脑图。$\r$\n$\r$\n未看到书签时，请保存工作并完全退出应用，再从桌面打开。"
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
  !insertmacro StopMonitor
  File "${WORK}\ChatGPTBookmarks.exe"
  DetailPrint "正在检查各显示器的分辨率和 DPI 缩放…"
  nsExec::ExecToStack /TIMEOUT=15000 '"$INSTDIR\ChatGPTBookmarks.exe" --check-display'
  Pop $0
  Pop $1
  DetailPrint "$1"
  ${If} $0 != 0
    DetailPrint "未能确认每台显示器的缩放，助手将在打开弹窗时重试。"
    MessageBox MB_ICONINFORMATION|MB_OK "未能确认全部屏幕的缩放。安装将继续。若文字模糊，请检查 Windows 显示设置中各屏幕的推荐分辨率和缩放，以及程序的高 DPI 兼容性设置。" /SD IDOK
  ${Else}
    DetailPrint "显示检查通过，助手将使用每个屏幕的 DPI。"
  ${EndIf}
  SetOverwrite ifnewer
  File "/oname=node.exe" "${NODEEXE}"
  SetOverwrite on
  File "/oname=Node-LICENSE.txt" "${WORK}\LICENSE"
  File "${WORK}\Bookmarks-LICENSE.txt"
  File "${WORK}\THIRD-PARTY.md"
  SetOutPath "$INSTDIR\桌面版"
  File "..\桌面版\ChatGPT标记助手.mjs"
  File "..\桌面版\注入器.mjs"
  File "..\桌面版\cdp.mjs"
  File "..\桌面版\标记面板.js"
  File "..\桌面版\保存文档.mjs"
  File "..\桌面版\截图.mjs"
  File "..\桌面版\脑图存储.mjs"
  File "..\桌面版\脑图.js"
  File "..\桌面版\脑图.css"
  SetOutPath "$INSTDIR\桌面版\.build-x6"
  File "..\桌面版\.build-x6\x6.js"
  File "..\桌面版\.build-x6\X6-LICENSE.txt"
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  WriteRegStr HKCU "${UNKEY}" "DisplayName" "${TITLE}"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "4.3.1"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\ChatGPTBookmarks.exe"
  WriteRegStr HKCU "${UNKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1
  File "快捷方式.ps1"
  File "独立启动.ps1"
  StrCpy $2 ""
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} "$0" "/KeepEntries" $1
  IfErrors +2 0
    Goto install_watch
  ClearErrors
  ${GetOptions} "$0" "/KeepLegacy" $1
  IfErrors +2 0
    StrCpy $2 "-KeepLegacy"
  nsExec::ExecToStack '"${PS}" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\快捷方式.ps1" $2'
  Pop $0
  Pop $1
  ${If} $0 != 0
    DetailPrint "$1"
    MessageBox MB_ICONSTOP "未能配置应用快捷方式。请确认 ChatGPT 已安装且同名快捷方式指向原应用。" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  install_watch:
  nsExec::ExecToStack '"${PS}" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\独立启动.ps1" -Mode Install'
  Pop $0
  Pop $1
  ${If} $0 != 0
    DetailPrint "Windows 任务不可用，使用登录启动文件夹。"
    Exec '"$INSTDIR\ChatGPTBookmarks.exe" --watch'
  ${EndIf}
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  !insertmacro StopMonitor
  nsExec::ExecToStack '"${PS}" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\快捷方式.ps1" -Restore'
  Pop $0
  Pop $1
  ${If} $0 != 0
    MessageBox MB_ICONSTOP "未能还原应用快捷方式。请先关闭助手，再重新卸载。" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  IfFileExists "$INSTDIR\独立启动.ps1" 0 task_removed
  nsExec::ExecToStack '"${PS}" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\独立启动.ps1" -Mode Remove'
  Pop $0
  Pop $1
  ${If} $0 != 0
    DetailPrint "无法确认等待任务已移除。"
  ${EndIf}
  Delete "$INSTDIR\独立启动.ps1"
  task_removed:
  Delete "$INSTDIR\快捷方式.ps1"
  DeleteRegKey HKCU "${UNKEY}"
  Delete "$INSTDIR\ChatGPTBookmarks.exe"
  Delete "$INSTDIR\node.exe"
  Delete "$INSTDIR\Node-LICENSE.txt"
  Delete "$INSTDIR\Bookmarks-LICENSE.txt"
  Delete "$INSTDIR\THIRD-PARTY.md"
  Delete "$INSTDIR\插件\content.js"
  Delete "$INSTDIR\桌面版\ChatGPT标记助手.mjs"
  Delete "$INSTDIR\桌面版\注入器.mjs"
  Delete "$INSTDIR\桌面版\cdp.mjs"
  Delete "$INSTDIR\桌面版\标记面板.js"
  Delete "$INSTDIR\桌面版\保存文档.mjs"
  Delete "$INSTDIR\桌面版\截图.mjs"
  Delete "$INSTDIR\桌面版\脑图存储.mjs"
  Delete "$INSTDIR\桌面版\脑图.js"
  Delete "$INSTDIR\桌面版\脑图.css"
  Delete "$INSTDIR\桌面版\.build-x6\x6.js"
  Delete "$INSTDIR\桌面版\.build-x6\X6-LICENSE.txt"
  RMDir "$INSTDIR\桌面版\.build-x6"
  Delete "$INSTDIR\桌面版\日志\助手.log"
  Delete "$INSTDIR\桌面版\日志\助手.旧.log"
  RMDir "$INSTDIR\桌面版\日志"
  RMDir "$INSTDIR\桌面版"
  RMDir "$INSTDIR\插件"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
