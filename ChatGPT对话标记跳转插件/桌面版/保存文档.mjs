import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { writeFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

// 只改变承载本次对话框的线程，必须在创建任何窗体之前执行。
export const WINDOWS_UI = `
  Add-Type -Namespace Mark -Name Native -MemberDefinition '
    [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern System.IntPtr SetThreadDpiAwarenessContext(System.IntPtr context);
    [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern int GetDpiForWindow(System.IntPtr hwnd);
    [System.Runtime.InteropServices.DllImport("user32.dll")] public static extern bool ShowWindow(System.IntPtr h, int cmd);'
  # 优先选择每显示器 V2，在旧系统上回退到每显示器 V1。
  foreach ($mode in -4,-3,-2) {
    try { if ([Mark.Native]::SetThreadDpiAwarenessContext([IntPtr]$mode) -ne [IntPtr]::Zero) { break } }
    catch { break }
  }
  Add-Type -AssemblyName System.Windows.Forms
  [Windows.Forms.Application]::EnableVisualStyles()
  function Get-DialogDpi($window) {
    try {
      $dpi = [Mark.Native]::GetDpiForWindow($window.Handle)
      if ($dpi -gt 0) { return $dpi }
    } catch {}
    $g = $window.CreateGraphics()
    try { return [Math]::Max(1, [int]$g.DpiX) } finally { $g.Dispose() }
  }
`;

// 页面只能提供正文。文件名和目录完全由用户在本机对话框里选择。
const dialog = `
  $ErrorActionPreference = 'Stop'
  [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
  ${WINDOWS_UI}
  $owner = New-Object Windows.Forms.Form
  $owner.TopMost = $true
  $owner.ShowInTaskbar = $false
  $box = New-Object Windows.Forms.SaveFileDialog
  try {
    $box.Title = '保存对话标记和想法'
    $box.AutoUpgradeEnabled = $true
    $box.InitialDirectory = [Environment]::GetFolderPath('DesktopDirectory')
    $box.Filter = 'Markdown 文档 (*.md)|*.md'
    $box.DefaultExt = 'md'
    $box.FileName = 'ChatGPT 标记 ' + (Get-Date -Format 'yyyy-MM-dd HHmmss') + '.md'
    $box.OverwritePrompt = $true
    $box.RestoreDirectory = $true
    if ($box.ShowDialog($owner) -eq 'OK') { [Console]::Write($box.FileName) }
  } finally { $box.Dispose(); $owner.Dispose() }
`;

export async function chooseFile() {
  const { stdout } = await promisify(execFile)('powershell.exe',
    ['-NoProfile', '-NonInteractive', '-STA', '-Command', dialog], { windowsHide: true });
  return stdout;
}

// 仅在本机处理用户名，避免将个人资料写入安装包或注入页面。
export function redact(text) {
  const account = process.env.USERNAME;
  return account && /^[\u3400-\u9fff]{2,6}$/u.test(account)
    ? text.replaceAll(account, '兰彻') : text;
}

export async function saveMarkdown(markdown, choose = chooseFile, shots) {
  const file = await choose();
  if (!file) return 'cancel';
  if (!path.isAbsolute(file) || path.extname(file).toLowerCase() !== '.md') return 'extension';
  markdown = redact(markdown);
  if (shots && markdown.includes('cbkm-png:')) {
    const pattern = /^!\[我的截图\]\(cbkm-png:([a-f0-9-]{36}\/CBKM-[a-f0-9-]{36}\.png)\)$/gm;
    const images = new Map();
    for (const [,ref] of markdown.matchAll(pattern)) {
      if (!images.has(ref)) images.set(ref, await shots.image(ref,file));
    }
    markdown = markdown.replace(pattern, (_,ref)=>images.get(ref));
  }
  // 写入成功后再替换，空间不足等错误不会先清空原文件。
  const temp = path.join(path.dirname(file), '.cbkm-' + randomUUID() + '.tmp');
  try {
    await writeFile(temp, markdown, { encoding: 'utf8', flag: 'wx' });
    await rename(temp, file);
  } catch (e) {
    if (e.code !== 'EEXIST') await unlink(temp).catch(() => {});
    throw e;
  }
  return 'saved';
}

// 仅从主页面取出点击保存时的快照。子帧的调用和过期请求均不弹窗。
export async function bindExport(session, match, save = saveMarkdown) {
  let busy = false;
  session.onEvent(async ({ method, params }) => {
    if (method !== 'Runtime.bindingCalled' || params.name !== 'cbkmSaveMarkdown' ||
        !/^[a-z0-9-]{1,48}$/.test(params.payload)) return;
    const id = JSON.stringify(params.payload);
    const done = status => session.evaluate(
      `window.dispatchEvent(new CustomEvent('cbkm-export-result',{detail:{id:${id},status:"${status}"}}))`
    ).catch(() => {});
    if (busy) return done('busy');
    busy = true;
    try {
      if (!match(await session.evaluate('location.href'))) return;
      const content = await session.evaluate(`document.getElementById('cbkm-root')?.takeMarkdown?.(${id})`);
      if (typeof content !== 'string' || !content) return;
      await done('choosing');
      await done(await save(content));
    } catch {
      await done('error');
    } finally { busy = false; }
  });
  // 新文档创建时只有启用 Runtime 的会话能继续收到绑定调用。
  await session.send('Runtime.enable');
  await session.send('Runtime.addBinding', { name: 'cbkmSaveMarkdown' });
}
