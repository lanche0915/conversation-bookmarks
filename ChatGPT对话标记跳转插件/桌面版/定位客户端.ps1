# 安装和启动共用同一套客户端定位规则，路径不从对话页面接收。
function Test-BookmarkClient([string]$File,[string]$App) {
    if (!$File -or $File -notmatch '^[A-Za-z]:\\') { return $false }
    return [IO.Path]::GetFileName($File) -eq "$App.exe" -and [IO.File]::Exists($File)
}

function Find-BookmarkClient([string]$App,[string]$InstallDir) {
    $base = Join-Path $env:LOCALAPPDATA ($App + 'Bookmarks')
    $desktop = [Environment]::GetFolderPath('Desktop')
    $menu = [Environment]::GetFolderPath('Programs')
    $common = [Environment]::GetFolderPath('CommonPrograms')
    $ws = New-Object -ComObject WScript.Shell
    $saved = Join-Path $InstallDir 'client.txt'
    if ([IO.File]::Exists($saved)) {
        $path = [IO.File]::ReadAllText($saved).Trim()
        if (Test-BookmarkClient $path $App) { return $path }
    }
    if ($App -eq 'ChatGPT' -and (Get-Command Get-AppxPackage -ErrorAction SilentlyContinue)) {
        $pkg = Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($pkg.InstallLocation) {
            $path = Join-Path $pkg.InstallLocation 'app\ChatGPT.exe'
            if (Test-BookmarkClient $path $App) { return $path }
        }
    }
    $links = @(
        (Join-Path $desktop "$App.lnk")
        (Join-Path $menu "$App.lnk")
        (Join-Path $common "$App.lnk")
        (Join-Path $base 'Original-Desktop.lnk')
        (Join-Path $base 'Original-Programs.lnk')
    )
    foreach ($dir in @($menu,$common)) {
        if ([IO.Directory]::Exists($dir)) {
            $links += @(Get-ChildItem -LiteralPath $dir -File -Filter "$App.lnk" -Recurse -ErrorAction SilentlyContinue |
                Select-Object -ExpandProperty FullName)
        }
    }
    foreach ($link in $links) {
        if (![IO.File]::Exists($link)) { continue }
        try { $path = $ws.CreateShortcut($link).TargetPath } catch { continue }
        if (Test-BookmarkClient $path $App) { return $path }
    }
    foreach ($key in 'HKCU:','HKLM:') {
        $path = (Get-ItemProperty "$key\Software\Microsoft\Windows\CurrentVersion\App Paths\$App.exe" -ErrorAction SilentlyContinue).'(default)'
        if ($path -and (Test-BookmarkClient $path.Trim('"') $App)) { return $path.Trim('"') }
    }
    foreach ($dir in @((Join-Path $env:LOCALAPPDATA 'Programs'),$env:ProgramFiles,'D:\')) {
        $path = [IO.Path]::Combine($dir,$App,"$App.exe")
        if (Test-BookmarkClient $path $App) { return $path }
    }
}
