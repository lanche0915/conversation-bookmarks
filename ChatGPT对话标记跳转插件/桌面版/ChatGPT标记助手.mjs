// ChatGPT标记助手.mjs
// 给 ChatGPT 桌面版（Windows）加上「对话标记跳转」功能的本地助手。
//
// 原理：桌面版是 Chromium 内核。它启动时若带上 --remote-debugging-port，本机会开一个调试通道；
// 助手连上这个通道，把「插件/content.js」注入到桌面版的对话页面里。不改动应用的任何文件，
// 标记数据存在桌面版自己的页面存储（localStorage）里。
//
// 用法（一般直接双击「启动 ChatGPT 标记.cmd」）：
//   node ChatGPT标记助手.mjs              桌面版在运行就注入；不在运行就提示打开并等待；桌面版退出后助手也退出
//   node ChatGPT标记助手.mjs --resident   一直守着：桌面版一启动就自动注入（配合开机自启）
//   node ChatGPT标记助手.mjs --once       注入完就退出（检验用）
//   node ChatGPT标记助手.mjs --dry-run    只报告将要做什么，不做任何改动
//
// 可选参数：--quiet 不在窗口里打印  --no-wait 桌面版不在运行时直接退出  --yes 需要重启桌面版时不再询问
//           --match <正则> 只注入网址匹配的页面（默认：桌面版壳页面和 chatgpt.com）
//           --pid <进程号> 把这个进程当作桌面版主进程（检验时拿别的程序代替桌面版用）
import { spawn } from 'node:child_process';
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import net from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { Cdp, probeDebuggerPort } from './cdp.mjs';
import { loadScript, watchAndInject, DEFAULT_MATCH } from './注入器.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const LOG_FILE = path.join(HERE, '日志', '助手.log');
const APP_EXE = 'ChatGPT.exe';          // 桌面版主程序名（包名 OpenAI.Codex，窗口标题 ChatGPT）
const MUTEX_PORT = 47931;               // 用一个固定的本机端口当「只允许运行一个助手」的锁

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
    const ps = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command',
      `[Console]::OutputEncoding=[Text.Encoding]::UTF8; $ErrorActionPreference='Stop'; ${script}`], { windowsHide: true });
    let out = '', err = '';
    const timer = setTimeout(() => { ps.kill(); reject(new Error('PowerShell 没有在规定时间内返回')); }, timeoutMs);
    ps.stdout.on('data', (d) => { out += d; });
    ps.stderr.on('data', (d) => { err += d; });
    ps.on('error', (e) => { clearTimeout(timer); reject(e); });
    ps.on('close', (code) => { clearTimeout(timer); if (code === 0) resolve(out.trim()); else reject(new Error(err.trim() || `PowerShell 退出码 ${code}`)); });
  });
}
async function askYesNo(text, title) {
  if (flag('--yes')) return true;
  if (NO_PROMPT) return false;
  const out = await powershell(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show(${psQuote(text)}, ${psQuote(title)}, [System.Windows.Forms.MessageBoxButtons]::YesNo, [System.Windows.Forms.MessageBoxIcon]::Question)`, { timeoutMs: 600000 });
  return /^\s*yes/i.test(out);
}
const showInfo = (text, title) => NO_PROMPT || DRY ? Promise.resolve() : powershell(`Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.MessageBox]::Show(${psQuote(text)}, ${psQuote(title)})`, { timeoutMs: 600000 }).catch(() => {});
const TITLE = 'ChatGPT 对话标记';

// ---------- 找桌面版 ----------
export async function findApp(pid) {
  const filter = pid ? `ProcessId=${Number(pid)}` : `Name='${APP_EXE}'`;
  const out = await powershell(`Get-CimInstance Win32_Process -Filter "${filter}" | Where-Object { $_.CommandLine -and $_.CommandLine -notmatch '--type=' } | Select-Object ProcessId, ExecutablePath, CommandLine | ConvertTo-Json -Compress`);
  if (!out) return null;
  const rows = JSON.parse(out.startsWith('[') ? out : `[${out}]`);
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

// 桌面版在运行但没开调试通道：把它重启一次，带上调试参数。其余启动参数（比如代理）原样保留
async function restartWithDebug(app, { ask }) {
  const args = splitCommandLine(app.cmdline).slice(1).filter((a) => !/^--remote-debugging-(port|pipe)/.test(a));
  const port = await freePort();
  const newArgs = [...args, `--remote-debugging-port=${port}`];
  log(`需要重启桌面版并带上调试参数：${path.basename(app.exe)} ${newArgs.join(' ')}`);
  if (DRY) return port;
  if (ask && !(await askYesNo('ChatGPT 桌面版正在运行，但没有开调试通道。\n需要把它重启一次才能加上「对话标记」功能，输入框里还没发出去的内容可能会丢。\n\n现在重启吗？', TITLE))) return null;
  // 先请求正常关闭；它可能只是缩到托盘，所以过几秒还没退就直接结束进程
  await powershell(`$p = Get-Process -Id ${app.pid} -ErrorAction SilentlyContinue; if ($p) { $null = $p.CloseMainWindow() }`).catch(() => {});
  for (let i = 0; i < 10; i++) { if (!(await findApp(app.pid).catch(() => null))) break; await sleep(500); }
  await powershell(`Get-Process -Id ${app.pid} -ErrorAction SilentlyContinue | Stop-Process -Force`).catch(() => {});
  await sleep(1500);
  const child = spawn(app.exe, newArgs, { detached: true, stdio: 'ignore' });
  child.on('error', (e) => log(`启动失败：${e.message}`));
  child.unref();
  log('正在等桌面版重新启动…');
  for (let i = 0; i < 120; i++) {
    if (await probeDebuggerPort(port, { timeoutMs: 800 })) return port;
    await sleep(500);
  }
  throw new Error('重启后没有等到调试通道');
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
  const mutex = await acquireMutex(Number(opt('--mutex-port') || MUTEX_PORT));
  if (!mutex) { log('助手已经在运行了，不重复启动。'); return 0; }
  const re = opt('--match') ? new RegExp(opt('--match')) : null;   // 检验时用来限定只注入模拟页
  const match = re ? (url) => re.test(url) : DEFAULT_MATCH;
  const pid = opt('--pid');
  const resident = flag('--resident'), once = flag('--once'), noWait = flag('--no-wait');

  let waited = 0;
  for (;;) {
    const app = await findApp(pid).catch((e) => { log(`查找桌面版出错：${e.message}`); return null; });
    if (!app) {
      if (resident) { if (waited++ % 150 === 0) log('守候中：等 ChatGPT 桌面版启动…'); await sleep(2000); continue; }
      if (noWait || waited >= 300) {
        log('ChatGPT 桌面版没有在运行。请先照平时的方式打开它，再运行本助手。');
        return 2;
      }
      if (waited++ === 0) { log('ChatGPT 桌面版没有在运行，等你打开它（最多等 10 分钟）…'); showInfo('请打开 ChatGPT 桌面版，我会自动给它加上「对话标记」功能。', TITLE); }
      await sleep(2000);
      continue;
    }
    log(`找到桌面版（进程 ${app.pid}）${app.port ? `，调试端口 ${app.port}` : '，但没有开调试通道'}`);
    if (DRY) { log('试运行：到此为止，没有做任何改动。'); return 0; }

    let port = app.port;
    if (!port || !(await probeDebuggerPort(port, { timeoutMs: 800 }))) {
      if (port) log(`调试端口 ${port} 连不上`);
      port = await restartWithDebug(app, { ask: true });
      if (!port) { log('没有重启桌面版，这次不注入。'); return 3; }
    }

    const cdp = await Cdp.connect(`http://127.0.0.1:${port}`);
    log('已连上桌面版的调试通道，开始注入…');
    const watcher = await watchAndInject(cdp, { source: loadScript(), match, log });
    if (once) {
      for (let i = 0; i < 50 && watcher.count() === 0; i++) await sleep(200);
      log(`完成：已给 ${watcher.count()} 个页面加上标记功能。`);
      watcher.stop();
      cdp.close();
      return watcher.count() > 0 ? 0 : 4;
    }
    const reason = await cdp.whenClosed();
    watcher.stop();
    log(`和桌面版的连接断了（${reason}）`);
    if (!resident) { log('桌面版已退出，助手也退出。下次启动桌面版后，再运行一次「启动 ChatGPT 标记」即可。'); return 0; }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(
    // 「只运行一个」的锁占着一个端口，会让进程不肯退出，所以这里明确结束进程
    (code) => process.exit(code),
    (e) => {
      log(`出错：${e.message}`);
      const done = () => process.exit(1);
      if (NO_PROMPT || DRY) done(); else showInfo(`出了点问题：${e.message}\n详细信息见「日志」文件夹里的「助手.log」。`, TITLE).then(done, done);
    },
  );
}
