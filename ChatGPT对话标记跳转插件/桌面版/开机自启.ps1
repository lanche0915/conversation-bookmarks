# 开机自启（可选）：在「启动」文件夹里放一个快捷方式，每次登录后在后台运行助手。
# 运行一次是设置；已经设置过时再运行一次就是取消。
$ErrorActionPreference = 'Stop'
$name = 'ChatGPT 对话标记.lnk'
$startup = [Environment]::GetFolderPath('Startup')
$lnk = Join-Path $startup $name
if (Test-Path $lnk) {
    Remove-Item $lnk -Force
    Write-Host '已取消开机自启。'
    exit 0
}
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$ws = New-Object -ComObject WScript.Shell
$s = $ws.CreateShortcut($lnk)
$s.TargetPath = Join-Path $env:WINDIR 'System32\wscript.exe'
$s.Arguments = '//nologo "' + (Join-Path $here '静默运行.vbs') + '" --quiet --resident'
$s.WorkingDirectory = $here
$s.WindowStyle = 7
$s.Description = '登录后在后台给 ChatGPT 桌面版加上对话标记功能'
$s.Save()
Write-Host '已设置开机自启：每次登录后，助手在后台等着，ChatGPT 桌面版一打开就自动加上标记功能。'
Write-Host '想取消的话，再运行一次本文件即可。'
