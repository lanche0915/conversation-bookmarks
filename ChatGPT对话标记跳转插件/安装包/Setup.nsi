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
OutFile "..\ChatGPT-Bookmarks-4.3.2-Setup-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\ChatGPTBookmarks"
Icon "${WORK}\bookmark.ico"
UninstallIcon "${WORK}\bookmark.ico"
VIProductVersion "4.3.2.0"
VIAddVersionKey "ProductName" "${TITLE}"
VIAddVersionKey "FileDescription" "${TITLE} 安装程序"
VIAddVersionKey "FileVersion" "4.3.2"
VIAddVersionKey "LegalCopyright" "兰彻"
BrandingText "ChatGPT 对话标记 4.3.2"
!define MUI_WELCOMEPAGE_TITLE "安装 ChatGPT 对话标记"
!define MUI_WELCOMEPAGE_TEXT "请先安装 ChatGPT 客户端。找不到时可手动选择 ChatGPT.exe。升级前请先退出旧助手。$\r$\n$\r$\n安装会备份桌面和开始菜单入口，添加登录等待进程。卸载时还原快捷方式。$\r$\n$\r$\n助手使用本机调试通道，请仅在可信设备上使用。不会关闭应用或清除标记。"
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
  InitPluginsDir
  SetOutPath "$PLUGINSDIR\package"
  File "快捷方式.ps1"
  SetOutPath "$PLUGINSDIR\package\桌面版"
  File "..\桌面版\定位客户端.ps1"
  StrCpy $2 ""
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} "$0" "/KeepEntries" $1
  IfErrors +2 0
    StrCpy $2 "-KeepEntries"
  ClearErrors
  ${GetOptions} "$0" "/KeepLegacy" $1
  IfErrors +2 0
    StrCpy $2 "$2 -KeepLegacy"
  StrCpy $3 ""
  IfSilent +2
    StrCpy $3 "-Interactive"
  check_client:
  DetailPrint "正在查找 ChatGPT 客户端并检查快捷方式…"
  nsExec::ExecToStack '"${PS}" -NoLogo -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass -File "$PLUGINSDIR\package\快捷方式.ps1" -InstallDir "$INSTDIR" -Check $2 $3'
  Pop $0
  Pop $1
  ${If} $0 != 0
    StrCpy $4 "无法检查客户端。请确认 Windows PowerShell 可用后重试。"
    ${If} $0 == 2
      StrCpy $4 "未找到 ChatGPT。请先安装客户端，或点「重试」手动选择 ChatGPT.exe。"
    ${ElseIf} $0 == 4
      StrCpy $4 "无法确认同名快捷方式。请先检查桌面、开始菜单和启动目录。"
    ${EndIf}
    MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "$4 本次未更改已有安装。" /SD IDCANCEL IDRETRY check_client
    SetErrorLevel 2
    Abort
  ${EndIf}
  SetOutPath "$PLUGINSDIR\package"
  File "${WORK}\ChatGPTBookmarks.exe"
  DetailPrint "正在检查各显示器的分辨率和 DPI 缩放…"
  nsExec::ExecToStack /TIMEOUT=15000 '"$PLUGINSDIR\package\ChatGPTBookmarks.exe" --check-display'
  Pop $0
  Pop $1
  DetailPrint "$1"
  ${If} $0 != 0
    DetailPrint "未能确认每台显示器的缩放，助手将在打开弹窗时重试。"
    MessageBox MB_ICONINFORMATION|MB_OK "未能确认全部屏幕的缩放。安装将继续。若文字模糊，请检查 Windows 显示设置中各屏幕的推荐分辨率和缩放，以及程序的高 DPI 兼容性设置。" /SD IDOK
  ${Else}
    DetailPrint "显示检查通过，助手将使用每个屏幕的 DPI。"
  ${EndIf}
  SetOverwrite on
  File "/oname=node.exe" "${NODEEXE}"
  SetOverwrite on
  File "/oname=Node-LICENSE.txt" "${WORK}\LICENSE"
  File "${WORK}\Bookmarks-LICENSE.txt"
  File "${WORK}\THIRD-PARTY.md"
  SetOutPath "$PLUGINSDIR\package\桌面版"
  File "..\桌面版\ChatGPT标记助手.mjs"
  File "..\桌面版\注入器.mjs"
  File "..\桌面版\cdp.mjs"
  File "..\桌面版\标记面板.js"
  File "..\桌面版\保存文档.mjs"
  File "..\桌面版\截图.mjs"
  File "..\桌面版\脑图存储.mjs"
  File "..\桌面版\脑图.js"
  File "..\桌面版\脑图.css"
  SetOutPath "$PLUGINSDIR\package\桌面版\.build-x6"
  File "..\桌面版\.build-x6\x6.js"
  File "..\桌面版\.build-x6\X6-LICENSE.txt"
  SetOutPath "$PLUGINSDIR\package"
  File "独立启动.ps1"
  WriteUninstaller "$PLUGINSDIR\package\Uninstall.exe"
  !insertmacro StopMonitor
  DetailPrint "正在安装程序并备份快捷方式…"
  nsExec::ExecToStack '"${PS}" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\package\快捷方式.ps1" -InstallDir "$INSTDIR" $2'
  Pop $0
  Pop $1
  ${If} $0 != 0
    IfFileExists "$INSTDIR\ChatGPTBookmarks.exe" 0 +2
      Exec '"$INSTDIR\ChatGPTBookmarks.exe" --watch'
    StrCpy $4 "安装未完成。请退出旧助手并检查目录权限后重试。"
    ${If} $0 == 5
      StrCpy $4 "部分文件无法恢复。请关闭旧助手后重新安装。"
    ${EndIf}
    MessageBox MB_ICONSTOP "$4" /SD IDOK
    SetErrorLevel 3
    Abort
  ${EndIf}
  WriteRegStr HKCU "${UNKEY}" "DisplayName" "${TITLE}"
  WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "4.3.2"
  WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\ChatGPTBookmarks.exe"
  WriteRegStr HKCU "${UNKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNKEY}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1
  nsExec::ExecToStack '"${PS}" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\独立启动.ps1" -Mode Install'
  Pop $0
  Pop $1
  ${If} $0 != 0
    DetailPrint "Windows 任务不可用，使用登录启动文件夹。"
    Exec '"$INSTDIR\ChatGPTBookmarks.exe" --watch'
  ${EndIf}
SectionEnd

# 同时卸载时 NSIS 的共享临时副本可能已被另一个产品替换。
# 在显示确认页或更改任何文件前核对原件。若不一致，只从独立临时目录重试一次。
Function un.onInit
  System::Call 'kernel32::SetEnvironmentVariableW(w "CBKM_UN_ORIGINAL", w "$INSTDIR\Uninstall.exe")'
  System::Call 'kernel32::SetEnvironmentVariableW(w "CBKM_UN_RUNNING", w "$EXEPATH")'
  nsExec::ExecToStack '"${PS}" -NoLogo -NoProfile -NonInteractive -Command "try { if ([Linq.Enumerable]::SequenceEqual([IO.File]::ReadAllBytes($$env:CBKM_UN_ORIGINAL),[IO.File]::ReadAllBytes($$env:CBKM_UN_RUNNING))) { exit 0 }; exit 1 } catch { exit 2 }"'
  Pop $0
  Pop $1
  StrCmp $0 0 ready
  StrCmp $0 1 0 failed
  ReadEnvStr $0 CBKM_UN_PRIVATE
  StrCmp $0 1 failed
  InitPluginsDir
  ClearErrors
  CopyFiles /SILENT "$INSTDIR\Uninstall.exe" "$PLUGINSDIR\Uninstall.exe"
  IfErrors failed
  System::Call 'kernel32::SetEnvironmentVariableW(w "CBKM_UN_PRIVATE", w "1")'
  StrCpy $0 ""
  IfSilent 0 +2
    StrCpy $0 "/S"
  ClearErrors
  ExecWait '"$PLUGINSDIR\Uninstall.exe" $0 _?=$INSTDIR' $1
  IfErrors failed
  SetErrorLevel $1
  Quit
  failed:
    MessageBox MB_ICONSTOP "无法核对卸载程序。请等待其他卸载结束后重试。" /SD IDOK
    SetErrorLevel 5
    Abort
  ready:
FunctionEnd

# Windows 延迟释放文件时先自动重试。仍被占用时保留卸载入口，禁止误报成功。
Function un.RemoveChecked
  Pop $5
  retry:
    StrCpy $6 16
  attempt:
    IfFileExists "$5" 0 done
    ClearErrors
    Delete "$5"
    IfFileExists "$5" 0 done
    Sleep 300
    IntOp $6 $6 - 1
    IntCmp $6 0 locked attempt attempt
  locked:
    MessageBox MB_ICONEXCLAMATION|MB_RETRYCANCEL "无法删除 $5。请退出标记助手并关闭占用此文件的程序，再重试。取消后仍可重新卸载。" /SD IDCANCEL IDRETRY retry
    SetErrorLevel 4
    Abort
  done:
FunctionEnd
!macro RemoveFile item
  Push "$INSTDIR\${item}"
  Call un.RemoveChecked
!macroend

Section "Uninstall"
  SetShellVarContext current
  !insertmacro StopMonitor
  IfFileExists "$INSTDIR\快捷方式.ps1" 0 remove_task
  nsExec::ExecToStack '"${PS}" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\快捷方式.ps1" -Restore'
  Pop $0
  Pop $1
  ${If} $0 != 0
    MessageBox MB_ICONSTOP "未能还原快捷方式，已保留卸载入口。请关闭助手后重试。" /SD IDOK
    SetErrorLevel 2
    Abort
  ${EndIf}
  remove_task:
  IfFileExists "$INSTDIR\独立启动.ps1" 0 remove_files
  nsExec::ExecToStack '"${PS}" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\独立启动.ps1" -Mode Remove'
  Pop $0
  Pop $1
  ${If} $0 != 0
    MessageBox MB_ICONSTOP "无法移除登录任务。请检查任务计划程序后重新卸载。" /SD IDOK
    SetErrorLevel 3
    Abort
  ${EndIf}
  remove_files:
  !insertmacro RemoveFile "ChatGPTBookmarks.exe"
  !insertmacro RemoveFile "node.exe"
  !insertmacro RemoveFile "Node-LICENSE.txt"
  !insertmacro RemoveFile "Bookmarks-LICENSE.txt"
  !insertmacro RemoveFile "THIRD-PARTY.md"
  !insertmacro RemoveFile "插件\content.js"
  !insertmacro RemoveFile "桌面版\ChatGPT标记助手.mjs"
  !insertmacro RemoveFile "桌面版\注入器.mjs"
  !insertmacro RemoveFile "桌面版\cdp.mjs"
  !insertmacro RemoveFile "桌面版\标记面板.js"
  !insertmacro RemoveFile "桌面版\保存文档.mjs"
  !insertmacro RemoveFile "桌面版\截图.mjs"
  !insertmacro RemoveFile "桌面版\脑图存储.mjs"
  !insertmacro RemoveFile "桌面版\脑图.js"
  !insertmacro RemoveFile "桌面版\脑图.css"
  !insertmacro RemoveFile "桌面版\.build-x6\x6.js"
  !insertmacro RemoveFile "桌面版\.build-x6\X6-LICENSE.txt"
  !insertmacro RemoveFile "桌面版\日志\助手.log"
  !insertmacro RemoveFile "桌面版\日志\助手.旧.log"
  !insertmacro RemoveFile "桌面版\定位客户端.ps1"
  !insertmacro RemoveFile "client.txt"
  !insertmacro RemoveFile "快捷方式.ps1"
  !insertmacro RemoveFile "独立启动.ps1"
  !insertmacro RemoveFile "Uninstall.exe"
  DeleteRegKey HKCU "${UNKEY}"
  RMDir "$INSTDIR\桌面版\.build-x6"
  RMDir "$INSTDIR\桌面版\日志"
  RMDir "$INSTDIR\桌面版"
  RMDir "$INSTDIR\插件"
  RMDir "$INSTDIR"
SectionEnd
