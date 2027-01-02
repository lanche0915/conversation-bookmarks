# 使用 PowerShell 7、Windows 自带的 .NET Framework 编译器和本机 Node.js 构建。
param([string]$CacheDirectory)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$work = Join-Path $root ('.build-' + [Guid]::NewGuid().ToString('N'))
$nodeExe = (Get-Command node.exe).Source
if ((& $nodeExe -p "process.arch + ':' + process.version") -ne 'x64:v24.21.0' -or
    (Get-AuthenticodeSignature $nodeExe).Status -ne 'Valid') { throw '请使用有有效签名的 Node.js 24.21.0 x64。' }
function Get-VerifiedFile($url, $name, $hash) {
    $file = Join-Path $work $name
    if ($CacheDirectory -and (Test-Path -LiteralPath (Join-Path $CacheDirectory $name))) {
        Copy-Item -LiteralPath (Join-Path $CacheDirectory $name) -Destination $file
    } else {
        & curl.exe -fsSL --retry 3 --max-time 90 -o $file $url
        if ($LASTEXITCODE -ne 0) { throw "无法获取 $name" }
    }
    if ((Get-FileHash $file -Algorithm SHA256).Hash -ne $hash) { throw "无法校验 $name" }
}
Push-Location -LiteralPath "$root\桌面版\画布"
try {
    & npm.cmd ci --ignore-scripts --no-audit --no-fund --prefer-offline
    if ($LASTEXITCODE -ne 0) { throw '画布依赖安装失败' }
    & npm.cmd run build
    if ($LASTEXITCODE -ne 0) { throw '画布构建失败' }
} finally { Pop-Location }
New-Item -ItemType Directory -Path $work | Out-Null
try {
    Get-VerifiedFile 'https://github.com/electron-userland/electron-builder-binaries/releases/download/nsis-3.0.4.1/nsis-3.0.4.1.7z' 'nsis.7z' '9877DF902530F96357D13A7A31AE2B9DF67F48B11FFC9A1700A7C961574EC5FA'
    Get-VerifiedFile 'https://raw.githubusercontent.com/nodejs/node/v24.21.0/LICENSE' 'LICENSE' '5888DBB9A1D2B18F2C3E6C5F6AF1B39DE658372B402A0577B002777F14C62ACE'
    $notices = Join-Path $root '..'
    Copy-Item -LiteralPath "$notices\LICENSE" -Destination "$work\Bookmarks-LICENSE.txt"
    Copy-Item -LiteralPath "$notices\THIRD-PARTY.md" -Destination $work
    & tar.exe -xf "$work\nsis.7z" -C $work
    if ($LASTEXITCODE -ne 0) { throw '无法解压 NSIS' }
    # ICO 目录直接引用安装包目录下的三张 PNG 图标。
    $icon = [IO.BinaryWriter]::new([IO.File]::Create("$work\bookmark.ico"))
    try {
        $sizes = 16,48,128
        $icon.Write([byte[]](0,0,1,0,3,0))
        $offset = 6 + 16 * $sizes.Count
        foreach ($size in $sizes) {
            $len = (Get-Item "$PSScriptRoot\icons\icon$size.png").Length
            $icon.Write([byte[]]($size,$size,0,0,1,0,32,0))
            $icon.Write([int]$len)
            $icon.Write([int]$offset)
            $offset += $len
        }
        foreach ($size in $sizes) { $icon.Write([IO.File]::ReadAllBytes("$PSScriptRoot\icons\icon$size.png")) }
    } finally { $icon.Dispose() }
    & "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:winexe /reference:System.Management.dll "/win32manifest:$PSScriptRoot\Launcher.manifest" /codepage:65001 /optimize+ "/win32icon:$work\bookmark.ico" "/out:$work\ZCodeBookmarks.exe" "$PSScriptRoot\Launcher.cs"
    if ($LASTEXITCODE -ne 0) { throw '启动器编译失败' }
    & "$work\Bin\makensis.exe" /INPUTCHARSET UTF8 /V2 "/DWORK=$work" "/DNODEEXE=$nodeExe" "$PSScriptRoot\Setup.nsi"
    if ($LASTEXITCODE -ne 0) { throw '安装包编译失败' }
    Get-FileHash "$root\ZCode-Bookmarks-4.3.2-Setup-x64.exe"
} finally {
    $path = (Resolve-Path -LiteralPath $work).Path
    if ((Split-Path -Parent $path) -eq $root -and (Split-Path -Leaf $path) -match '^\.build-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $path -Force -Recurse
    }
}
