param([switch]$Restore,[switch]$KeepLegacy)
$ErrorActionPreference = 'Stop'
$app = 'ChatGPT'
$program = Join-Path $PSScriptRoot ($app + 'Bookmarks.exe')
$base = Join-Path $env:LOCALAPPDATA ($app + 'Bookmarks')
$ws = New-Object -ComObject WScript.Shell
$auto = Join-Path ([Environment]::GetFolderPath('Startup')) ($app + 'Bookmarks-Watch.lnk')
$paths = [ordered]@{
    Desktop = Join-Path ([Environment]::GetFolderPath('Desktop')) ($app + '.lnk')
    Programs = Join-Path ([Environment]::GetFolderPath('Programs')) ($app + '.lnk')
}
# 不继承备份目录的 EFS 属性。写入前读完新旧内容，校验失败时恢复原文件。
function Copy-LinkContent($source, $target) {
    $bytes = [IO.File]::ReadAllBytes($source)
    if ($bytes.Length -lt 76) { throw '快捷方式不完整。' }
    $previous = $null
    if ([IO.File]::Exists($target)) { $previous = [IO.File]::ReadAllBytes($target) }
    $expected = [Convert]::ToBase64String($bytes)
    if ($previous -and [Convert]::ToBase64String($previous) -ceq $expected) { return }
    try {
        [IO.File]::WriteAllBytes($target, $bytes)
        if ([Convert]::ToBase64String([IO.File]::ReadAllBytes($target)) -cne $expected) {
            throw '快捷方式写入不完整。'
        }
    } catch {
        if ($previous) { [IO.File]::WriteAllBytes($target,$previous) }
        throw
    }
}
function Test-OwnedLink($file) {
    (Test-Path -LiteralPath $file -PathType Leaf) -and ($ws.CreateShortcut($file).TargetPath -eq $program)
}
function Restore-AppLinks {
    foreach ($key in $paths.Keys) {
        $file = $paths[$key]
        $original = Join-Path $base "Original-$key.lnk"
        if (Test-OwnedLink $file) {
            if (Test-Path -LiteralPath $original) {
                Copy-LinkContent $original $file
            } else {
                Remove-Item -LiteralPath $file
            }
        }
    }
    if (Test-OwnedLink $auto) { Remove-Item -LiteralPath $auto }
}
if ($Restore) {
    Restore-AppLinks
    exit 0
}
[void][IO.Directory]::CreateDirectory($base)
foreach ($key in $paths.Keys) {
    $file = $paths[$key]
    if ((Test-Path -LiteralPath $file) -and !(Test-OwnedLink $file)) {
        $existing = $ws.CreateShortcut($file).TargetPath
        if ($existing -and [IO.Path]::GetFileName($existing) -ne "$app.exe") {
            throw '同名快捷方式指向其他程序，未替换。'
        }
        if (!$existing) {
            $shell = New-Object -ComObject Shell.Application
            $id = $shell.Namespace((Split-Path $file)).ParseName((Split-Path $file -Leaf)).ExtendedProperty('System.Link.TargetParsingPath')
            if ($app -ne 'ChatGPT' -or $id -notlike 'OpenAI.Codex_*!App') { throw '无法验证已有快捷方式。' }
        }
        Copy-LinkContent $file (Join-Path $base "Original-$key.lnk")
    }
}
if ((Test-Path -LiteralPath $auto) -and !(Test-OwnedLink $auto)) { throw '启动目录存在同名快捷方式。' }
$exe = & {
    $base = Join-Path $env:LOCALAPPDATA 'ChatGPTBookmarks'
    $saved = Join-Path $base 'Original-Desktop.lnk'
    $shortcut = if (Test-Path -LiteralPath $saved) {(New-Object -ComObject WScript.Shell).CreateShortcut($saved).TargetPath}
    $default = Join-Path $env:LOCALAPPDATA 'Programs\ChatGPT\ChatGPT.exe'
    $registered = (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\App Paths\ChatGPT.exe' -ErrorAction SilentlyContinue).'(default)'
    $menu = Join-Path ([Environment]::GetFolderPath('CommonPrograms')) 'ChatGPT.lnk'
    $shared = if (Test-Path -LiteralPath $menu) {(New-Object -ComObject WScript.Shell).CreateShortcut($menu).TargetPath}
    $store = $null
    if ('ChatGPT' -eq 'ChatGPT') {
      $pkg = Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($pkg) { $store = Join-Path $pkg.InstallLocation 'app\ChatGPT.exe' }
    }
    foreach ($file in @($store,$shortcut,$registered,$shared,$default,(Join-Path $env:ProgramFiles 'ChatGPT\ChatGPT.exe'),'D:\ChatGPT\ChatGPT.exe')) {
      if ($file -and [IO.Path]::GetFileName($file) -eq 'ChatGPT.exe' -and (Test-Path -LiteralPath $file -PathType Leaf)) { $file; break }
    }
}
if (!$exe) { throw '请先安装目标应用。' }
# 使用临时的新链接，避免 Windows 在商店应用链接里保留旧的激活信息。
function Set-AppLink($dest, $mode) {
    $temp = Join-Path $base ('shortcut-' + [guid]::NewGuid().ToString('N') + '.lnk')
    try {
        $s = $ws.CreateShortcut($temp)
        $s.TargetPath = $program
        $s.WorkingDirectory = $PSScriptRoot
        $s.IconLocation = "$exe,0"
        $s.Arguments = $mode
        $s.Description = if ($mode -eq '--watch') { "$app 对话标记 · 等待应用启动" } else { "$app" }
        $s.Save()
        Copy-LinkContent $temp $dest
        if (!(Test-OwnedLink $dest)) { throw '快捷方式校验未通过。' }
    } finally {
        if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp }
    }
}
try {
    foreach ($key in $paths.Keys) { Set-AppLink $paths[$key] '--open' }
    Set-AppLink $auto '--watch'
} catch {
    Restore-AppLinks
    throw
}
if (!$KeepLegacy) {
    foreach ($file in $paths.Values) {
        $legacy = Join-Path (Split-Path $file) ($app + ' 对话标记.lnk')
        if (Test-OwnedLink $legacy) { Remove-Item -LiteralPath $legacy }
    }
}
