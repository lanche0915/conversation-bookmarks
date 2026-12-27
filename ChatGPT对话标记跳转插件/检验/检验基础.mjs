// 检验/检验基础.mjs —— 检验用的公共设施：断言计数、本地静态服务、把调试页面包装成顺手的 Page 对象
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

export { sleep };
export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '..');

// 浏览器刚启动时调试端口还没开，轮询直到能连上
export async function connectBrowser(port, timeoutMs = 15000) {
  const { Cdp } = await import('../桌面版/cdp.mjs');
  const t0 = Date.now();
  let last = null;
  for (;;) {
    try { return await Cdp.connect(`http://127.0.0.1:${port}`, { timeoutMs: 1500 }); }
    catch (e) { last = e; if (Date.now() - t0 > timeoutMs) throw new Error('连不上调试端口 127.0.0.1:' + port + '：' + e.message); await sleep(150); }
  }
}

// 断言：每条打印一行，失败时记下让进程以非 0 退出
export function createChecker() {
  const results = [];
  return {
    results,
    check(name, ok, detail) {
      results.push({ name, ok: !!ok });
      const d = !ok && detail !== undefined ? `   （${typeof detail === 'string' ? detail : JSON.stringify(detail)}）` : '';
      console.log(`${ok ? '通过' : '失败'}  ${name}${d}`);
      if (!ok) process.exitCode = 1;
    },
    summary(label) {
      const failed = results.filter((r) => !r.ok);
      console.log(`\n共 ${results.length} 项检查：通过 ${results.length - failed.length} 项，失败 ${failed.length} 项。${label || ''}`);
      return failed.length === 0;
    },
  };
}

export async function freePort() {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
  });
}

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png' };
// 起一个只监听本机的静态服务。resolve(pathname) 返回要发送的文件路径；返回 undefined 就发 fallback（模拟「任何路径都是对话页」的网站）
export async function startServer(resolve, fallback) {
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const file = resolve(url.pathname) || fallback;
    try {
      const buf = readFileSync(file);
      res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
      res.end(buf);
    } catch (e) { res.writeHead(404); res.end('not found'); }
  });
  const port = await freePort();
  await new Promise((r) => server.listen(port, '127.0.0.1', r));
  return { port, base: `http://127.0.0.1:${port}`, close: () => new Promise((r) => {
    server.close(r);
    server.closeAllConnections();
  }) };
}

// 把一个调试目标包装成 Page：求值、等待、导航、真实鼠标事件、截图
export async function newPage(cdp, url, { shotsDir } = {}) {
  const { targetId } = await cdp.send('Target.createTarget', { url: 'about:blank' });
  const session = await cdp.attach(targetId);
  await session.send('Page.enable');
  await session.send('Runtime.enable');   // 打开后才能收到页面里的日志和异常
  const page = {
    targetId,
    sessionId: session.sessionId,
    session,
    ev: (expr) => session.evaluate(expr),
    async wait(expr, timeout = 15000, label = expr) {
      const t0 = Date.now();
      while (Date.now() - t0 < timeout) {
        if (await page.ev(expr).catch(() => false)) return true;
        await sleep(80);
      }
      throw new Error('等待超时：' + label);
    },
    async goto(u) {
      await session.send('Page.navigate', { url: u });
      await page.wait('document.readyState === "complete"', 15000, '页面加载');
    },
    async reload() {
      await page.ev('window.__cbkmOldDoc = true');
      await session.send('Page.reload');
      await page.wait('!window.__cbkmOldDoc && document.readyState === "complete"', 15000, '页面重新加载');
    },
    async mouse(type, x, y, extra = {}) {
      await session.send('Input.dispatchMouseEvent', { type, x: Math.round(x), y: Math.round(y), ...extra });
    },
    async click(x, y) {
      await page.mouse('mouseMoved', x, y);
      await page.mouse('mousePressed', x, y, { button: 'left', clickCount: 1 });
      await page.mouse('mouseReleased', x, y, { button: 'left', clickCount: 1 });
    },
    async shot(name) {
      const { data } = await session.send('Page.captureScreenshot', { format: 'png' });
      if (!shotsDir) return;
      mkdirSync(shotsDir, { recursive: true });
      writeFileSync(path.join(shotsDir, name), Buffer.from(data, 'base64'));
    },
    async close() {
      await session.detach();
      await cdp.send('Target.closeTarget', { targetId }).catch(() => {});
    },
  };
  if (url) await page.goto(url);
  return page;
}

// 页面里的报错一律打印；verbose 时再打印脚本的普通日志
export function logPageEvents(cdp, verbose) {
  cdp.onEvent((m) => {
    if (m.method === 'Runtime.exceptionThrown') console.log('   [页面异常]', m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text);
    else if (verbose && m.method === 'Runtime.consoleAPICalled') console.log('   [页面日志]', ...m.params.args.map((a) => a.value ?? a.description));
  });
}
