param(
    [switch]$Restore, [switch]$KeepLegacy, [switch]$KeepEntries,
    [switch]$Check, [switch]$Interactive, [string]$InstallDir=$PSScriptRoot
)
$ErrorActionPreference='Stop'
$app='ChatGPT'
$program=Join-Path $InstallDir ($app+'Bookmarks.exe')
$base=Join-Path $env:LOCALAPPDATA ($app+'Bookmarks')
$ws=New-Object -ComObject WScript.Shell
$auto=Join-Path ([Environment]::GetFolderPath('Startup')) ($app+'Bookmarks-Watch.lnk')
$paths=[ordered]@{
    Desktop=Join-Path ([Environment]::GetFolderPath('Desktop')) ($app+'.lnk')
    Programs=Join-Path ([Environment]::GetFolderPath('Programs')) ($app+'.lnk')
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
# 在临时目录完成预检。此阶段不修改原有文件、快捷方式或安装记录。
. (Join-Path $PSScriptRoot '桌面版\定位客户端.ps1')
function Confirm-LinkTargets {
    if ($KeepEntries) { return }
    foreach ($file in $paths.Values) {
        if (!(Test-Path -LiteralPath $file) -or (Test-OwnedLink $file)) { continue }
        $existing=$ws.CreateShortcut($file).TargetPath
        if ($existing) {
            if ([IO.Path]::GetFileName($existing) -ne "$app.exe") { throw '同名快捷方式指向其他程序，未替换。' }
        } else {
            $shell=New-Object -ComObject Shell.Application
            $id=$shell.Namespace((Split-Path $file)).ParseName((Split-Path $file -Leaf)).ExtendedProperty('System.Link.TargetParsingPath')
            if ($app -ne 'ChatGPT' -or $id -notlike 'OpenAI.Codex_*!App') { throw '无法验证已有快捷方式。' }
        }
    }
    if ((Test-Path -LiteralPath $auto) -and !(Test-OwnedLink $auto)) { throw '启动目录存在同名快捷方式。' }
}
$selection=Join-Path $PSScriptRoot 'client.txt'
if ($Check) {
    try { Confirm-LinkTargets } catch { exit 4 }
    $exe=Find-BookmarkClient $app $InstallDir
    if (!$exe -and $Interactive) {
        Add-Type -AssemblyName System.Windows.Forms
        $dialog=New-Object System.Windows.Forms.OpenFileDialog
        $dialog.Title="未找到 $app，请选择已安装的 $app.exe"
        $dialog.Filter="$app 程序|$app.exe"
        $dialog.CheckFileExists=$true
        try {
            while (!$exe) {
                if ($dialog.ShowDialog() -ne 'OK') { break }
                if (Test-BookmarkClient $dialog.FileName $app) { $exe=$dialog.FileName; break }
                [void][Windows.Forms.MessageBox]::Show("请选择 $app.exe。",'程序不匹配')
            }
        } finally { $dialog.Dispose() }
    }
    if (!$exe) { exit 2 }
    [IO.File]::WriteAllText($selection,$exe)
    exit 0
}
$exe=[IO.File]::ReadAllText($selection)
if (!(Test-BookmarkClient $exe $app)) { exit 2 }
Confirm-LinkTargets
# 使用临时的新链接，避免 Windows 在商店应用链接里保留旧的激活信息。
function Set-AppLink($dest, $mode) {
    $temp = Join-Path $base ('shortcut-' + [guid]::NewGuid().ToString('N') + '.lnk')
    try {
        $s = $ws.CreateShortcut($temp)
        $s.TargetPath = $program
        $s.WorkingDirectory = $InstallDir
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
# 在提交前保存仅涉及本次安装的文件，失败时倒序还原。用户脑图和设置不在清单内。
$undo=New-Object Collections.ArrayList
$rollback=Join-Path $PSScriptRoot '..\previous'
[void][IO.Directory]::CreateDirectory($rollback)
function Save-PreviousFile([string]$file) {
    $backup=$null
    if (Test-Path -LiteralPath $file) {
        $item=Get-Item -LiteralPath $file -Force
        if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw '已有项目不是常规文件。' }
        $backup=Join-Path $rollback ($undo.Count.ToString()+'.bak')
        [IO.File]::Copy($file,$backup)
    }
    [void]$undo.Add(@{File=$file;Backup=$backup})
}
function Set-InstallFiles {
    $manifest=@(
        "$($app)Bookmarks.exe",'node.exe','Node-LICENSE.txt','Bookmarks-LICENSE.txt','THIRD-PARTY.md',
        '快捷方式.ps1','独立启动.ps1','client.txt','Uninstall.exe',
        "桌面版\$($app)标记助手.mjs",'桌面版\定位客户端.ps1','桌面版\注入器.mjs','桌面版\cdp.mjs',
        '桌面版\标记面板.js','桌面版\保存文档.mjs','桌面版\截图.mjs','桌面版\脑图存储.mjs',
        '桌面版\脑图.js','桌面版\脑图.css','桌面版\.build-x6\x6.js','桌面版\.build-x6\X6-LICENSE.txt'
    )
    foreach ($relative in $manifest) {
        $source=Join-Path $PSScriptRoot $relative
        $dest=Join-Path $InstallDir $relative
        [void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($dest))
        Save-PreviousFile $dest
        [IO.File]::Copy($source,$dest,$true)
        if ((Get-Item -LiteralPath $dest).Length -ne (Get-Item -LiteralPath $source).Length) { throw '复制不完整。' }
    }
}
function Set-InstallLinks {
    [void][IO.Directory]::CreateDirectory($base)
    foreach ($key in $paths.Keys) {
        $file=$paths[$key]
        $original=Join-Path $base "Original-$key.lnk"
        # 覆盖升级时，助手自己的入口沿用原备份。重新安装时只还原当次确实存在的入口。
        if (!(Test-OwnedLink $file)) {
            Save-PreviousFile $original
            if ([IO.File]::Exists($file)) { Copy-LinkContent $file $original }
            elseif ([IO.File]::Exists($original)) { [IO.File]::Delete($original) }
        }
        Save-PreviousFile $file
        Set-AppLink $file '--open'
    }
    Save-PreviousFile $auto
    Set-AppLink $auto '--watch'
    if (!$KeepLegacy) {
        foreach ($file in $paths.Values) {
            $legacy=Join-Path (Split-Path $file) ($app+' 对话标记.lnk')
            if (Test-OwnedLink $legacy) { Save-PreviousFile $legacy; [IO.File]::Delete($legacy) }
        }
    }
}
try {
    Set-InstallFiles
    if (!$KeepEntries) { Set-InstallLinks }
} catch {
    $incomplete=$false
    for ($i=$undo.Count-1;$i -ge 0;$i--) {
        $entry=$undo[$i]
        try {
            if ($entry.Backup) {
                if (![IO.File]::Exists($entry.File) -or ![Linq.Enumerable]::SequenceEqual([IO.File]::ReadAllBytes($entry.File),[IO.File]::ReadAllBytes($entry.Backup))) {
                    [IO.File]::Copy($entry.Backup,$entry.File,$true)
                }
            } else { [IO.File]::Delete($entry.File) }
        } catch { $incomplete=$true }
    }
    foreach ($dir in @((Join-Path $InstallDir '桌面版\.build-x6'),(Join-Path $InstallDir '桌面版'),$InstallDir)) {
        try { [IO.Directory]::Delete($dir,$false) } catch {}
    }
    if ($incomplete) { exit 5 }
    exit 3
}
