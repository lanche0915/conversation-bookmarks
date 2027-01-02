// ZCode标记助手.mjs
// 给 ZCode 桌面版（Windows）加上「对话标记跳转」功能的本地助手。
//
// 原理：桌面版是 Chromium 内核。它启动时若带上 --remote-debugging-port，本机会开一个调试通道；
// 助手连上这个通道，把「桌面版/标记面板.js」注入到桌面版的对话页面里。不改动应用的任何文件，
// 标记数据存在桌面版自己的页面存储（localStorage）里。
//
// 用法（也可双击「启动 ZCode 标记.cmd」）：
//   node ZCode标记助手.mjs              桌面版在运行就注入；安装版会尝试打开未运行的 ZCode
//   node ZCode标记助手.mjs --resident   等待已开启本机调试的桌面版
//   node ZCode标记助手.mjs --once       注入完就退出（检验用）
//   node ZCode标记助手.mjs --dry-run    只报告将要做什么，不做任何改动
//
// 可选参数：--quiet 不在窗口里打印  --no-wait 桌面版不在运行时直接退出
//           --match <正则> 只注入网址匹配的页面（默认只加载 ZCode 主页面）
//           --pid <进程号> 把这个进程当作桌面版主进程（检验时拿别的程序代替桌面版用）
import { spawn } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync, mkdirSync, renameSync, statSync, unlinkSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { Cdp, probeDebuggerPort } from './cdp.mjs';
import { loadScript, watchAndInject, DEFAULT_MATCH } from './注入器.mjs';
import { createBoards } from './脑图存储.mjs';
import { createShots } from './截图.mjs';
import { WINDOWS_UI } from './保存文档.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOG_FILE = path.join(HERE, '日志', '助手.log');
const APP_EXE = 'ZCode.exe';          // 桌面版主程序名（窗口标题 ZCode）
const MUTEX_PORT = 47932;               // 用一个固定的本机端口当「只允许运行一个助手」的锁

const argv = process.argv.slice(2);
const flag = (n) => argv.includes(n);
const opt = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const QUIET = flag('--quiet');
const DRY = flag('--dry-run');
const NO_PROMPT = flag('--no-prompt');

// ---------- 日志 ----------
export function log(msg) {
  const line = `[${new Date().toLocaleString('zh-CN', { hour12: false })}] ${msg}`;
  if (!QUIET) console.log(msg);
  try {
    mkdirSync(path.dirname(LOG_FILE), { recursive: true });
    if (statSync(LOG_FILE).size > 512 * 1024) renameSync(LOG_FILE, LOG_FILE.replace(/\.log$/, '.旧.log'));
  } catch (e) { /* 第一次还没有日志文件 */ }
  try { appendFileSync(LOG_FILE, line + '\n'); } catch (e) { /* 写不了日志不影响正事 */ }
}

// ---------- 调用 PowerShell ----------
const psQuote = (s) => "'" + String(s).replace(/'/g, "''") + "'";
function powershell(script, { timeoutMs = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-Command',
      `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ErrorActionPreference='Stop'; ${script}`], { windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => { ps.kill(); reject(new Error('PowerShell 没有在规定时间内返回')); }, timeoutMs);
    ps.stdout.on('data', (d) => { out += d; });
    ps.stderr.on('data', (d) => { err += d; });
    ps.on('error', (e) => { clearTimeout(timer); reject(e); });
    ps.on('close', (code) => { clearTimeout(timer); if (code === 0) resolve(out.trim()); else reject(new Error(err.trim() || `PowerShell 退出码 ${code}`)); });
  });
}
const showInfo = (text, title) => NO_PROMPT || DRY ? Promise.resolve() : powershell(`${WINDOWS_UI} [System.Windows.Forms.MessageBox]::Show(${psQuote(text)}, ${psQuote(title)})`, { timeoutMs: 600000 }).catch(() => {});
const TITLE = 'ZCode 对话标记';

// ---------- 找桌面版 ----------
export async function findApp(pid) {
  const filter = pid ? `ProcessId=${Number(pid)}` : `Name='${APP_EXE}'`;
  const out = await powershell(`Get-CimInstance Win32_Process -Filter "${filter}" | Where-Object { $_.CommandLine -and $_.CommandLine -notmatch '--type=' } | Select-Object ProcessId, ExecutablePath, CommandLine | ConvertTo-Json -Compress`);
  if (!out) return null;
  let rows = JSON.parse(out.startsWith('[') ? out : `[${out}]`);
  // 同一 EXE 也会作为 Node 运行语言服务，只识别 Electron 主进程。
  if (!pid) rows = rows.filter(r => !splitCommandLine(r.CommandLine).slice(1).some(a => /\.(?:js|mjs|cjs)$/i.test(a)));
  if (!rows.length) return null;
  // 开了调试通道的那个优先
  const main = rows.find((r) => /--remote-debugging-port=\d+/.test(r.CommandLine)) || rows[0];
  const port = (main.CommandLine.match(/--remote-debugging-port=(\d+)/) || [])[1];
  return { pid: main.ProcessId, exe: main.ExecutablePath, cmdline: main.CommandLine, port: port ? Number(port) : null };
}

// 按 Windows 命令行规则把一整条命令拆成参数（去掉引号）
export function splitCommandLine(s) {
  const out = [];
  let cur = '', inQ = false, started = false, i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '"') {
      if (inQ && s[i + 1] === '"') { cur += '"'; i += 2; continue; }   // 引号里的 "" 表示一个引号
      inQ = !inQ; started = true; i++; continue;
    }
    if (!inQ && (c === ' ' || c === '\t')) { if (started) { out.push(cur); cur = ''; started = false; } i++; continue; }
    if (c === '\\' && s[i + 1] === '"') { cur += '"'; i += 2; continue; }
    cur += c; started = true; i++;
  }
  if (started) out.push(cur);
  return out;
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

// 通过当前用户的安装记录查找应用。商店版更新时，WindowsApps 下的版本号会变化。
async function launchInstalled() {
  const exe = await powershell(`
    $base = Join-Path $env:LOCALAPPDATA 'ZCodeBookmarks'
    $saved = Join-Path $base 'Original-Desktop.lnk'
    $shortcut = if (Test-Path -LiteralPath $saved) {(New-Object -ComObject WScript.Shell).CreateShortcut($saved).TargetPath}
    $default = Join-Path $env:LOCALAPPDATA 'Programs\\ZCode\\ZCode.exe'
    $registered = (Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\App Paths\\ZCode.exe' -ErrorAction SilentlyContinue).'(default)'
    $menu = Join-Path ([Environment]::GetFolderPath('CommonPrograms')) 'ZCode.lnk'
    $shared = if (Test-Path -LiteralPath $menu) {(New-Object -ComObject WScript.Shell).CreateShortcut($menu).TargetPath}
    $store = $null
    if ('ZCode' -eq 'ChatGPT') {
      $pkg = Get-AppxPackage -Name OpenAI.Codex -ErrorAction SilentlyContinue | Select-Object -First 1
      if ($pkg) { $store = Join-Path $pkg.InstallLocation 'app\\ChatGPT.exe' }
    }
    foreach ($file in @($store,$shortcut,$registered,$shared,$default,(Join-Path $env:ProgramFiles 'ZCode\\ZCode.exe'),'D:\\ZCode\\ZCode.exe')) {
      if ($file -and [IO.Path]::GetFileName($file) -eq 'ZCode.exe' -and (Test-Path -LiteralPath $file -PathType Leaf)) { $file; break }
    }
  `);
  if (!exe) return null;
  const port = await freePort();
  const args = ['--remote-debugging-address=127.0.0.1', '--remote-debugging-port=' + port];
  const child = spawn(exe, args, { cwd:path.dirname(exe), detached:true, stdio:'ignore' });
  await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject)});
  child.unref();
  log('正在等待应用启动…');
  for(let n=0;n<100;n++) {
    if(await probeDebuggerPort(port,{timeoutMs:500})) {
      const app=await findApp();
      if(app?.port===port) return app;
    }
    if(n===20 || n===55) {
      const app=await findApp();
      if(app?.port && app.port!==port) return app;
    }
    await sleep(350);
  }
  return findApp();
}

// 只在偏好文件中记录选择和会话编号。
const PREF = path.join(process.env.LOCALAPPDATA || HERE, 'ZCodeBookmarks', 'save-policy.json');
export function startSession(file = PREF) {
  let pref = {};
  try { pref = JSON.parse(readFileSync(file, 'utf8')); } catch {}
  return { id: randomUUID(), changed: new Set(), always: pref?.always === true, discard: pref?.discard || null };
}
const REOPEN = 'Local\\ZCodeBookmarks.Resume.' + (opt('--mutex-port') || MUTEX_PORT);
export const SAVE_DIALOG = `
  ${WINDOWS_UI}
  Add-Type -AssemblyName System.Drawing
  $resume = [Threading.EventWaitHandle]::new($false, 'AutoReset', ${psQuote(REOPEN)})
  $form = New-Object Windows.Forms.Form
  $form.Text = 'ZCode 对话标记'
  $form.AutoScaleMode = 'None'
  $form.StartPosition = 'CenterScreen'
  $form.FormBorderStyle = 'FixedDialog'
  $form.MaximizeBox = $false
  $form.MinimizeBox = $false
  $form.TopMost = $true
  function Set-DialogBounds($control, $left, $top, $width, $height) {
    $control.SetBounds(($left*$scale), ($top*$scale), ($width*$scale), ($height*$scale))
  }
  $label = New-Object Windows.Forms.Label
  $label.Text = '是否保留所有对话的标记和想法？'
  $once = New-Object Windows.Forms.RadioButton
  $once.Text = '只保存这一次'
  $once.Checked = $true
  $always = New-Object Windows.Forms.RadioButton
  $always.Text = '以后都保存（不再询问）'
  $save = New-Object Windows.Forms.Button
  $save.Text = '是，保存'
  $save.DialogResult = 'Yes'
  $no = New-Object Windows.Forms.Button
  $no.Text = '不保存本次更改'
  $no.DialogResult = 'No'
  $form.Controls.AddRange(@($label,$once,$always,$save,$no))
  $form.AcceptButton = $save
  # 每次按 96 DPI 的原始布局重算，跨屏往返时不会反复累乘。
  function Update-DialogLayout([int]$dpi) {
    if ($dpi -le 0 -or $form.Tag -eq $dpi) { return }
    $form.Tag = $dpi
    $scale = $dpi / 96.0
    $form.SuspendLayout()
    try {
      $form.Font = [Drawing.Font]::new('Microsoft YaHei UI', [single](14*$scale), [Drawing.GraphicsUnit]::Pixel)
      $form.ClientSize = [Drawing.Size]::new((410*$scale),(196*$scale))
      Set-DialogBounds $label 22 18 360 28
      Set-DialogBounds $once 24 52 350 26
      Set-DialogBounds $always 24 85 350 26
      Set-DialogBounds $save 276 140 110 34
      Set-DialogBounds $no 108 140 155 34
    } finally { $form.ResumeLayout() }
  }
  Update-DialogLayout (Get-DialogDpi $form)
  $form.Add_ResizeEnd({ Update-DialogLayout (Get-DialogDpi $form) })
  # 隐藏 PowerShell 控制台时，Windows 也可能隐藏第一次显示的窗体。
  $form.Add_Shown({
    $null = [Mark.Native]::ShowWindow($form.Handle,5)
    $form.Activate()
  })
  $timer = New-Object Windows.Forms.Timer
  $timer.Interval = 200
  $timer.Add_Tick({
    Update-DialogLayout (Get-DialogDpi $form)
    if ($resume.WaitOne(0)) { $form.DialogResult = 'Cancel' }
  })
  $timer.Start()
  try { $result = $form.ShowDialog(); $keepAlways = $always.Checked }
  finally { $timer.Dispose(); $resume.Dispose(); $form.Dispose() }
  if ($result -eq 'No') { 'discard' }
  elseif ($result -eq 'Yes' -and $keepAlways) { 'always' }
  else { 'once' }
`;
export async function finishSession(session, file = PREF, choose = () => powershell(SAVE_DIALOG, { timeoutMs: 86400000 })) {
  if (!session || session.always || !session.changed.size) return;
  const answer = await choose();
  const policy = { always: answer === 'always', discard: answer === 'discard' ? session.id : null };
  writePolicy(file, policy);
  return answer === 'discard';
}
export function setSavePolicy(session, always, file = PREF) {
  if (!session || typeof always !== 'boolean') throw new Error('保存设置无效');
  // 尚未打开的窗口仍需要上一次的撤销编号，切换偏好不能丢掉它。
  writePolicy(file, { always, discard: session.discard });
  session.always = always;
}
function writePolicy(file, policy) {
  mkdirSync(path.dirname(file), { recursive: true });
  const json = JSON.stringify(policy);
  const temp = file + '.tmp';
  writeFileSync(temp, json);
  try { renameSync(temp, file); }
  catch (error) {
    // 部分 Windows 加密目录即使文件同目录也会拒绝重命名。
    if (error.code !== 'EXDEV') throw error;
    writeFileSync(file, json, { flush: true });
    unlinkSync(temp);
  }
}

// 只有正在等待上次退出选择的助手才创建事件。重新启动时按关窗的默认行为保留本次更改。
export async function resumePendingExit() {
  const result = await powershell(`
    try {
      $resume = [Threading.EventWaitHandle]::OpenExisting(${psQuote(REOPEN)})
      try { $resume.Set() } finally { $resume.Dispose() }
    } catch [Threading.WaitHandleCannotBeOpenedException] { $false }
  `).catch(() => '');
  return result === 'True';
}

async function requireApp() {
  const notice = '请先启动 ZCode。';
  log(notice);
  if (!flag('--no-wait')) await showInfo(notice, TITLE);
  return 2;
}

async function activateApp() {
  const status = await powershell(`$p = Get-Process ZCode -ErrorAction SilentlyContinue | Where-Object MainWindowHandle | Select-Object -First 1
    if ($p) { (New-Object -ComObject WScript.Shell).AppActivate([int]$p.Id) }`).catch(() => '');
  if (status !== 'True') {
    // 托盘里可能没有可见窗口。让应用自己的单实例逻辑唤起主窗口。
    const running = await findApp().catch(()=>null);
    if (running?.exe && path.basename(running.exe).toLowerCase()===APP_EXE.toLowerCase()) {
      const child = spawn(running.exe, [], {cwd:path.dirname(running.exe),detached:true,stdio:'ignore'});
      child.on('error',()=>{}); child.unref();
    }
  }
}

async function acquireMutex(port) {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(null));
    s.listen(port, '127.0.0.1', () => resolve(s));
  });
}

// ---------- 主流程 ----------
export async function main() {
  const launch = flag('--launch') && !DRY;
  const pid = opt('--pid');
  const lockPort = Number(opt('--mutex-port') || MUTEX_PORT);
  let mutex = await acquireMutex(lockPort);
  // 快速重开时，上一轮助手可能还在收尾。等待它释放端口，避免错过本次启动。
  if (!mutex && !pid && (flag('--attach') || (launch && !(await findApp().catch(() => true))))) {
    for (let n = 0; n < 20 && !mutex; n++) {
      await sleep(100);
      mutex = await acquireMutex(lockPort);
    }
  }
  if (!mutex && launch && await resumePendingExit()) {
    log('已保留上次标记和想法，正在重新连接。');
    for (let n = 0; n < 40 && !mutex; n++) {
      await sleep(100);
      mutex = await acquireMutex(lockPort);
    }
  }
  if (!mutex && launch && !pid) await activateApp();
  if (!mutex) { log('助手已经在运行了，不重复启动。'); return 0; }
  const re = opt('--match') ? new RegExp(opt('--match')) : null;   // 检验时用来限定只注入模拟页
  const match = re ? (url) => re.test(url) : DEFAULT_MATCH;
  const resident = flag('--resident') && !launch, once = flag('--once');

  let waited = 0;
  for (;;) {
    let app = await findApp(pid).catch((e) => { log(`查找桌面版出错：${e.message}`); return null; });
    const started = !app && launch && !pid;
    if (started) app = await launchInstalled();
    if (!app) {
      if (flag('--attach')) return 0;
      if (resident) { if (waited++ % 150 === 0) log('守候中：等 ZCode 桌面版启动…'); await sleep(2000); continue; }
      return requireApp();
    }
    if (launch && !pid && !started) await activateApp();
    log(`找到桌面版${app.pid ? '（进程 ' + app.pid + '）' : ''}${app.port ? `，调试端口 ${app.port}` : '，但没有开调试通道'}`);
    if (DRY) { log('试运行：到此为止，没有做任何改动。'); return 0; }

    const port = app.port;
    if (!port) {
      log('当前应用没有开启本机通道，保留正在进行的工作。下次从桌面应用图标启动即可。');
      if (!resident) return 3;
      while ((await findApp(app.pid).catch(()=>null))?.pid===app.pid) await sleep(5000);
      continue;
    }
    for(let n=0;!(await probeDebuggerPort(port,{timeoutMs:800}));n++) {
      if(n>=50) {log('应用通道暂不可用，未重启应用。');return 3}
      await sleep(350);
    }
    const cdp = await Cdp.connect(`http://127.0.0.1:${port}`);
    log('已连上桌面版的调试通道，开始注入…');
    const session = !once && !NO_PROMPT && !pid ? startSession() : null;
    const shots = createShots(path.join(path.dirname(PREF), 'screenshots.json'));
    const boards = createBoards(path.join(path.dirname(PREF), 'boards.json'), 'ZCode');
    const options = { boards, shots, source: loadScript(session), match, log, policy: session,
      setPolicy: always => setSavePolicy(session, always) };
    const watcher = await watchAndInject(cdp, options);
    if (once) {
      for (let i = 0; i < 50 && watcher.count() === 0; i++) await sleep(200);
      log(`完成：已给 ${watcher.count()} 个页面加上标记功能。`);
      watcher.stop();
      cdp.close();
      return watcher.count() > 0 ? 0 : 4;
    }
    const reason = await cdp.whenClosed();
    watcher.stop();
    let manualExit = watcher.quitRequested();
    if (!manualExit) log(`和桌面版的连接断了（${reason}）`);
    if (session) {
      // 调试连接比进程早关。等待实际退出，不能在退出途中重启 ZCode。
      while (!manualExit) {
        await sleep(650);
        const running = await findApp();
        if (!running || running.port !== port) break;
        if (await probeDebuggerPort(port, { timeoutMs: 800 })) {
          log('调试连接已恢复，继续等待应用退出。');
          const connection = await Cdp.connect(`http://127.0.0.1:${port}`);
          const renewed = await watchAndInject(connection, { ...options, source: loadScript(session) });
          await connection.whenClosed();
          renewed.stop();
          manualExit = renewed.quitRequested();
        }
      }
      // 手动退出与关闭 ZCode 共用一次保存选择，包括重连后的会话。
      let discard=false;
      try { discard = await finishSession(session); }
      catch (e) { log('未能更新退出偏好，标记和想法仍保留在应用中。' + (e.code || '')); }
      try { await shots.settle(!!discard); }
      catch (e) { log('未能完成截图处理，恢复文件已保留在助手数据目录。' + (e.code || '')); }
    }
    if (manualExit) { log('已从面板退出助手，ZCode 继续运行。'); return 0; }
    if (!resident) { log('桌面版已退出，助手也退出。下次从应用图标启动即可。'); return 0; }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    // 「只运行一个」的锁占着一个端口，会让进程不肯退出，所以这里明确结束进程
    (code) => process.exit(code),
    (e) => {
      log(`出错：${e.message}`);
      const done = () => process.exit(1);
      if (NO_PROMPT || DRY || flag('--attach')) done(); else showInfo(`出了点问题：${e.message}\n详细信息见「日志」文件夹里的「助手.log」。`, TITLE).then(done, done);
    },
  );
}
