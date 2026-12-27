// 检验脚本.mjs
// 网页版扩展的端到端检验：用本机真实 Chrome / Edge 加载「插件」文件夹，在模拟对话页上跑公共场景（场景.mjs）。
// 只用 Node 自带模块，不需要安装任何第三方包。
//
// 用法：
//   node 检验脚本.mjs                          默认用 Chrome
//   node 检验脚本.mjs "<浏览器 exe 的路径>"     换成 Edge 等
//   加 -v 打开脚本的详细日志
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, cpSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { HERE, ROOT, sleep, createChecker, freePort, startServer, newPage, logPageEvents, connectBrowser } from './检验基础.mjs';
import { scenarioBasic, scenarioVirtual, scenarioLegacy, scenarioPlain, scenarioProjects } from './场景.mjs';

const EXT_SRC = path.join(ROOT, '插件');
const SHOTS = path.join(HERE, '截图');
const args = process.argv.slice(2);
const VERBOSE = args.includes('-v');
const BROWSER = args.find((a) => !a.startsWith('-')) || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const { check, summary } = createChecker();

// 本地静态服务：/content.js 取自插件目录，其他任何路径都返回模拟对话页（模仿 /c/<id> 这种对话链接）
const serve = (name) => startServer((p) => (p === '/content.js' ? path.join(EXT_SRC, 'content.js') : undefined), path.join(HERE, name));
const server = await serve('模拟对话.html');
const plainServer = await serve('模拟对话.html');   // 给「普通脚本」场景单独用：端口不同，扩展的匹配规则就管不到它

// 复制一份插件到临时目录，只给检验用：唯一改动是让内容脚本也匹配本机地址（正式版只匹配 chatgpt.com）
const profile = mkdtempSync(path.join(tmpdir(), 'cbkm-profile-'));
const extDir = path.join(mkdtempSync(path.join(tmpdir(), 'cbkm-ext-')), '插件');
cpSync(EXT_SRC, extDir, { recursive: true });
const manifest = JSON.parse(readFileSync(path.join(extDir, 'manifest.json'), 'utf8'));
manifest.content_scripts[0].matches.push(`${server.base}/*`);
writeFileSync(path.join(extDir, 'manifest.json'), JSON.stringify(manifest, null, 2));

const dbgPort = await freePort();
const browser = spawn(BROWSER, [
  '--headless=new', `--remote-debugging-port=${dbgPort}`, `--user-data-dir=${profile}`,
  '--enable-unsafe-extension-debugging',
  '--no-first-run', '--no-default-browser-check', '--window-size=1280,900', 'about:blank',
], { stdio: 'ignore' });

let cdp = null;
let exitCode = 1;
try {
  cdp = await connectBrowser(dbgPort);
  logPageEvents(cdp, VERBOSE);

  // 加载扩展：走浏览器的调试通道 Extensions.loadUnpacked（正式版 Chrome 已封掉 --load-extension 命令行加载；
  // 而且那组旧开关反而会让调试通道加载的扩展处于未启用状态，所以这里一律不用）
  const r = await cdp.send('Extensions.loadUnpacked', { path: extDir }).catch((e) => ({ error: e.message }));
  if (!r.id) throw new Error('浏览器拒绝加载未打包的扩展：' + r.error);
  const extId = r.id;
  await sleep(500);
  const extPage = await newPage(cdp, `chrome-extension://${extId}/manifest.json`);
  const manifestText = await extPage.ev('document.body.innerText');
  const browserInfo = await (await fetch(`http://127.0.0.1:${dbgPort}/json/version`)).json();
  check(`0.1 浏览器成功加载并启用扩展「${JSON.parse(manifestText).name}」`, manifestText.trim().startsWith('{') && JSON.parse(manifestText).name === 'ChatGPT 对话标记跳转', { id: extId, 浏览器: browserInfo.Browser });

  // 扩展环境里，标记存在浏览器的扩展存储中：借扩展自己的页面读写
  const withExtPage = async (fn) => { try { return await fn(extPage); } finally { /* 留着复用 */ } };
  const ctx = {
    check, cdp, base: server.base, shotsDir: SHOTS,
    newPage: () => newPage(cdp, null, { shotsDir: SHOTS }),
    readStorage: () => withExtPage((p) => p.ev('chrome.storage.local.get("cbkmData")').then((r) => (r && r.cbkmData) || {})),
    writeStorage: (data) => withExtPage((p) => p.ev(`chrome.storage.local.set({ cbkmData: ${JSON.stringify(data)} })`)),
    resync: () => sleep(800),   // 扩展存储一变，内容脚本自己会重新读
  };

  await scenarioBasic(ctx);
  await scenarioProjects(ctx);
  await scenarioVirtual(ctx);
  await scenarioLegacy(ctx);
  await scenarioPlain(ctx, plainServer.base);

  exitCode = process.exitCode || 0;
} catch (e) {
  console.error('检验过程出错：', e.message);
  check('检验脚本完整跑完', false, e.message);
} finally {
  cdp?.close();
  browser.kill();
  await server.close();
  await plainServer.close();
  await sleep(500);
  for (const dir of [profile, path.dirname(extDir)]) { try { rmSync(dir, { recursive: true, force: true }); } catch (e) { /* 浏览器还占着文件就算了 */ } }
}

summary('截图保存在「检验/截图」。');
process.exit(exitCode);
