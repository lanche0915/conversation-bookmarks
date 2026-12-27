// 桌面版检验.mjs
// 桌面版助手的检验（全程不碰真实的 ChatGPT 桌面版，用的是模拟页和一个冒充桌面版的无头浏览器）：
//   A. 用助手的注入器把脚本送进仿网页版模拟页，跑公共场景（基础 / 长对话 / 旧版结构 / 普通脚本）
//   B. 在仿桌面版结构的模拟页上，跑桌面版专属场景（对话识别、隐藏的旧对话、虚拟滚动、刷新后自动重注入）
//   C. 以助手命令行的真实形态运行：试运行、没开调试通道时带通道重启、只允许运行一个、应用退出后助手退出
//
// 用法：node 桌面版检验.mjs ["<浏览器 exe 路径>"] [-v] [--only=A|B|C]（调试时只跑某一块）
import { spawn, execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Cdp } from '../桌面版/cdp.mjs';
import { scenarioProjects } from './场景.mjs';
import { watchAndInject, loadScript } from '../桌面版/注入器.mjs';
import { startSession, finishSession } from '../桌面版/ChatGPT标记助手.mjs';
import { HERE, ROOT, sleep, createChecker, freePort, startServer, newPage, logPageEvents, connectBrowser } from './检验基础.mjs';
import { HELPERS, READY, openPanel, selectAndMark, hoverAndMark, jumpTo, toBottom, scenarioBasic, scenarioVirtual, scenarioLegacy, scenarioPlain } from './场景.mjs';

const args = process.argv.slice(2);
const VERBOSE = args.includes('-v');
const BROWSER = args.find((a) => !a.startsWith('-')) || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const HELPER = path.join(ROOT, '桌面版', 'ChatGPT标记助手.mjs');
const SHOTS = path.join(HERE, '截图', '桌面版链路');
const HL_COLOR = 'rgba(250, 204, 21, 0.45)';   // 与 content.js 里 HL_CSS 的 cbkmMark 一致
const DESK_URL = '/desk?threads=A:40,B:12,C:2&virtual=A';
const { check, summary } = createChecker();
const runFile = promisify(execFile);

// 桌面版模拟页的辅助函数：滚动容器换成对话自己的滚动容器
const HELPERS_D = HELPERS.replace("scroller: () => document.querySelector('.scroller'),", "scroller: () => document.querySelector('.threadPane:not([hidden]) .thread-scroll-container'),");
const visibleRowsOf = (page, pane) => page.ev(`Array.from(document.querySelectorAll('#pane-${pane} [data-history-message-id]')).filter((e) => e.getClientRects().length > 0).length`);

// ---------- 运行助手命令行 / 调 PowerShell ----------
function runHelper(args, { timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [HELPER, ...args], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let out = '';
    const t = setTimeout(() => { p.kill(); resolve({ code: 'timeout', out }); }, timeoutMs);
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    p.on('close', (code) => { clearTimeout(t); resolve({ code, out }); });
  });
}
const ps = (script) => runFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[Console]::OutputEncoding=[Text.Encoding]::UTF8; ${script}`], { windowsHide: true, maxBuffer: 1 << 24 }).then((r) => r.stdout.trim(), () => '');
// 找出用某个用户数据目录启动的「主进程」（不带 --type= 的那个），以及它带的调试端口
async function mainProcessesOf(profileDir) {
  const out = await ps(`Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('--user-data-dir=${profileDir}') -and $_.CommandLine -notmatch '--type=' } | Select-Object ProcessId, CommandLine | ConvertTo-Json -Compress`);
  if (!out) return [];
  const rows = JSON.parse(out.startsWith('[') ? out : `[${out}]`);
  return rows.map((r) => ({ pid: r.ProcessId, port: Number((r.CommandLine.match(/--remote-debugging-port=(\d+)/) || [])[1]) || null }));
}

// ---------- 场景 B：桌面版结构 ----------
let server, readStorage, writeStorage, resync;
async function openDesk(page) {
  await page.goto(`${server.base}${DESK_URL}`);
  await page.wait(READY, 15000, '脚本注入桌面版模拟页');
  await page.ev(HELPERS_D);
}
async function clickThread(page, id) {   // 像用户那样点侧边栏里的对话
  const r = await page.ev(`__t.rect(document.getElementById('side-${id}'))`);
  await page.click(r.x, r.y);
  await page.wait(`__t.host().dataset.conv === "${id}"`, 4000, `切到对话 ${id}`);
  await sleep(180);
  await openPanel(page);
}
async function clickHome(page) {        // 点「返回 ChatGPT」
  const r = await page.ev('__t.rect(document.getElementById("back"))');
  await page.click(r.x, r.y);
  await page.wait('__t.host().dataset.conv === "new"', 4000, '回到首页');
}
// 保存有 300ms 防抖：轮询存储直到满足条件
async function waitStorage(pred) {
  for (let i = 0; i < 40; i++) {
    const d = (await readStorage()) || {};
    if (pred(d)) return d;
    await sleep(100);
  }
  return (await readStorage()) || {};
}

async function scenarioDesktop(ctx) {
  const page = await ctx.newPage();
  try {
    await openDesk(page);
    check('D1 首页（没打开对话）：脚本已注入，右侧有 🔖，当前算作「新对话」', (await page.ev('__t.root().querySelector(".cbkm-launcher") !== null')) && (await page.ev('__t.host().dataset.conv')) === 'new');
    await openPanel(page);
    check('D1b 首页面板为空', (await page.ev('__t.items().length')) === 0);

    await clickThread(page, 'B');
    const storedB = await waitStorage((d) => (d.order?.B || []).length === 24);
    check('D3 打开对话 B：当前对话识别为 B，认得出它的 24 条消息', (await page.ev('__t.host().dataset.conv')) === 'B' && (storedB.order?.B || []).length === 24, { conv: await page.ev('__t.host().dataset.conv'), order: (storedB.order?.B || []).length });

    const quote = await selectAndMark(page, '〔B2P2〕', 24);
    await page.wait('__t.items().length === 1', 2000, '面板出现第 1 条');
    const [item1] = await page.ev('__t.items()');
    check('D4 桌面版结构下选中文字 → 点「标记这段」→ 条目带所选原文和对应的提问', item1.text.includes(quote.slice(0, 12)) && item1.text.includes('第 3 个问题'), item1.text);
    check('D4a 原文高亮样式生效', (await page.ev('__t.hlStyle("〔B2P2〕")')) === HL_COLOR, await page.ev('__t.hlStyle("〔B2P2〕")'));
    await page.ev('__t.scroller().scrollTop = 0');
    await sleep(240);
    await openPanel(page);
    await page.wait('__t.items()[0].text.includes("第 3 轮回答")', 3000, '翻到顶部后显示轮次');
    check('D4b 翻到过顶部后，条目显示「第 3 轮回答」', true, (await page.ev('__t.items()[0].text')).slice(0, 44));

    await hoverAndMark(page, '〔B4P3〕');
    await page.wait('__t.items().length === 2', 2000, '悬停标记后出现第 2 条');
    await hoverAndMark(page, '〔UB5〕');
    await page.wait('__t.items().length === 3', 2000, '标记用户提问后出现第 3 条');
    const items = await page.ev('__t.items()');
    check('D5 悬停段落可标记整段；悬停自己的提问可标记整条提问（标成「我的提问」）', items[1].text.includes('〔B4P3〕') && items[2].text.includes('我的提问') && items[2].text.includes('〔UB5〕'), items.map((i) => i.text.slice(0, 22)));
    await page.ev('__t.show("〔B4P3〕")');
    await sleep(200);
    await openPanel(page);
    await page.shot('D1 桌面版面板与高亮.png');

    await clickThread(page, 'A');
    await page.wait('__t.items().length === 0', 3000, '切到对话 A 后面板清空');
    check('D6 切到对话 A：面板只显示 A 的标记（0 条），旧对话 B 的消息留在页面里但不再被当成当前对话', (await page.ev('__t.host().dataset.conv')) === 'A' && (await page.ev('document.querySelectorAll("#pane-B [data-history-message-id]").length')) === 24 && (await visibleRowsOf(page, 'B')) === 0);
    await clickThread(page, 'B');
    await page.wait('__t.items().length === 3', 3000, '切回对话 B 后 3 条恢复');
    check('D7 切回对话 B：3 条标记恢复', true);
    const storedB2 = await waitStorage((d) => (d.marks?.B || []).length === 3);
    check('D7b 对话 B 的「消息顺序表」里只有 B 自己的 24 条消息，没混进别的对话', (storedB2.order?.B || []).length === 24 && (storedB2.order?.B || []).every((m) => /^msg_B-|^B-/.test(m.id)), (storedB2.order?.B || []).filter((m) => !/^msg_B-|^B-/.test(m.id)).map((m) => m.id));

    await toBottom(page);
    const closed = await jumpTo(page, item1.id);
    check('D8 从对话底部点条目 → 跳回标记处并闪烁，面板自动收起', (await page.ev('__t.inViewport("〔B2P2〕")')) && (await page.ev('__t.flash()')) && closed);

    await page.reload();
    await page.wait(READY, 15000, '整页刷新后脚本自动重新注入');
    await page.ev(HELPERS_D);
    check('D9 整页刷新后，脚本自动重新注入（不用再运行助手）', (await page.ev('__t.host().dataset.conv')) === 'new');
    await clickThread(page, 'B');
    await openPanel(page);
    await page.wait('__t.items().length === 3', 3000, '刷新并重新打开对话 B 后标记恢复');
    check('D9b 刷新后重新打开对话 B：3 条标记都还在（存在桌面版页面自己的存储里）', true);

    await clickThread(page, 'A');
    await page.ev('__t.scroller().scrollTop = 2 * __mock.EST');
    await sleep(700);
    await selectAndMark(page, '〔A2P2〕', 20);
    await page.wait('__t.items().length === 1', 2000, '对话 A 出现 1 条标记');
    await clickThread(page, 'C');
    await page.wait('__t.items().length === 0', 3000, '切到对话 C');
    await clickThread(page, 'A');
    await page.wait('__t.items().length === 1', 3000, '回到对话 A');
    check('D10 长对话 A 是虚拟滚动的：切走再切回停在底部，被标记的那一轮不在页面里', (await page.ev('__t.node("〔A2P2〕")')) === null);
    let t0 = Date.now();
    await jumpTo(page, (await page.ev('__t.items()[0].id')), 30000);
    check('D10b 点条目 → 自己翻回去找到并定位', (await page.ev('__t.inViewport("〔A2P2〕")')) && (await page.ev('__t.flash()')), `耗时 ${Date.now() - t0} ms`);
    await page.shot('D2 桌面版长对话定位.png');

    // 抹掉位置记录，只靠顺序表搜（页面里还留着别的对话的不可见消息，不能被带偏）
    await sleep(500);   // 等保存防抖完成
    const d = await readStorage();
    if (!d.marks?.A?.length) {
      console.log('诊断：marks.A 为空，存储内容：', JSON.stringify(Object.keys(d.marks || {})));
    }
    delete d.marks.A[0].frac;
    await writeStorage(d);
    await resync(page);
    await page.ev(HELPERS_D);
    await clickThread(page, 'A');
    await openPanel(page);
    await page.wait('__t.items().length === 1', 3000, '重新打开对话 A');
    t0 = Date.now();
    await jumpTo(page, (await page.ev('__t.items()[0].id')), 60000);
    check('D11 没有位置记录时，也能按消息顺序逐步搜寻找到', (await page.ev('__t.inViewport("〔A2P2〕")')) && (await page.ev('__t.flash()')), `耗时 ${Date.now() - t0} ms`);

    await clickHome(page);
    check('D12 点「返回 ChatGPT」回到首页：面板清空，记作新对话', (await page.ev('__t.items().length')) === 0 && (await page.ev('__t.host().dataset.conv')) === 'new');
    await page.ev(`document.getElementById('project-B').click()`);
    await page.ev('__t.root().querySelector(".cbkm-all").click()');
    check('D13 全部对话按项目和对话分组', await page.ev(`['项目 A','项目 B'].every(label=>__t.root().querySelector('.cbkm-list').textContent.includes(label))`));
    await jumpTo(page, item1.id);
    check('D14 从首页展开折叠项目，按独立的侧栏 ID 打开对话 B', await page.ev(`__mock.visibleThreadId()==='B' && __t.inViewport('〔B2P2〕') && __t.flash() && !document.getElementById('side-B').hidden`));
    await page.ev('__t.root().querySelector(".cbkm-all").click()');
    await jumpTo(page, d.marks.A[0].id, 30000);
    check('D15 从项目 B 跳回项目 A 的长对话并找回原文', await page.ev(`__mock.visibleThreadId()==='A' && __t.inViewport('〔A2P2〕') && __t.flash()`));
  } catch (e) {
    check('桌面版结构场景', false, (e.stack || e.message).split('\n').slice(0, 4).join(' | '));
  } finally { await page.close(); }
}

async function scenarioMany(ctx) {
  const page = await ctx.newPage();
  try {
    await page.goto(server.base + '/desk?threads=L:120,Q:4&virtual=L');
    await page.wait(READY);
    await page.ev(HELPERS_D);
    await clickThread(page, 'L');
    const result = await page.ev(`(async () => {
      const sc = __t.scroller(), root = __t.root();
      const frame = () => new Promise(r => requestAnimationFrame(r));
      const ids = new Set();
      for(let i=0;i<120;i++){
        sc.scrollTop=i*__mock.EST;
        await frame(); await frame();
        const p = __t.node('〔L'+i+'P1〕').parentElement;
        ids.add(p.closest('[data-history-message-id]').dataset.contentSearchUnitKey.split(':')[0]);
        p.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
        root.querySelector('.cbkm-hover').click();
        if(+root.querySelector('.cbkm-launcher .cbkm-count').textContent !== i+1) return {failed:i};
      }
      return {turns:ids.size, earlierGone:!__t.node('〔L0P1〕')};
    })()`);
    check('L1 同一长对话的 120 个不同轮次逐段标记，每次计数都连续', result.turns===120 && result.earlierGone, result);
    await openPanel(page);
    const items = await page.ev('__t.items()');
    check('L2 底部仍列出开头、中间和末尾的所有标记', items.length===120 && items[0].text.includes('〔L0P1〕') && items[119].text.includes('〔L119P1〕'));
    await page.ev(`__t.root().querySelector('.cbkm-list').scrollTop=1200`);
    await sleep(250);
    check('L3 只滚动面板列表时面板保持展开', await page.ev(`__t.host().dataset.panel==='open' && __t.root().querySelector('.cbkm-list').scrollTop>0`));
    const saved = await waitStorage(d=>d.marks?.L?.length===120);
    check('L4 120 条全部写入同一对话', saved.marks?.L?.length===120);
    await clickThread(page,'Q');
    check('L5 不会把 120 条带到其他对话', await page.ev('__t.items().length===0'));
    await page.reload();
    await page.wait(READY);
    await page.ev(HELPERS_D);
    await clickThread(page,'L');
    check('L6 重载并重新打开对话后仍有全部标记',await page.ev('__t.items().length===120'));
    for(const i of [0,59,119]){
      await jumpTo(page,items[i].id);
      check('L7 第 '+(i+1)+' 条定位回原段落', await page.ev(`__t.inViewport("〔L${i}P1〕") && __t.flash()`));
    }
    const data = await readStorage();
    for (const i of [1,35,80]) {
      const key='L-turn-'+i;
      data.marks[key]=data.marks.L.filter(m=>m.id===items[i].id);
      data.marks.L=data.marks.L.filter(m=>m.id!==items[i].id);
      data.routes[key]=data.routes.L;
    }
    await writeStorage(data);
    await resync(page);
    await page.ev(HELPERS_D);
    await clickThread(page,'L');
    const migrated=await waitStorage(d=>d.marks?.L?.length===120);
    check('L8 自动归并旧版按轮次分散的标记，原记录 ID 全部保留', items.every(i=>migrated.marks.L.some(m=>m.id===i.id)) && await page.ev('__t.items().length===120'));
  } catch(e) { check('120 轮长对话测试',false,e.message); }
  finally { await page.close(); }
}

async function scenarioExit(ctx) {
  const site = await startServer(()=>path.join(HERE,'模拟桌面版.html'));
  const file = path.join(profile, 'test-save-policy.json');
  let page;
  async function enter(session) {
    page=await ctx.newPage();
    await page.goto(site.base+'/desk?threads=X:8,Y:6');
    await page.ev(loadScript(session));
    await page.wait(READY);
    await page.ev(HELPERS_D);
    await clickThread(page,'X');
  }
  try {
    const absent = await runHelper(['--launch','--pid','2147483646','--no-prompt','--mutex-port','0']);
    check('E1 ChatGPT 未启动时只提示并退出',absent.code===2 && absent.out.includes('请先启动 ChatGPT'),absent);
    let session=startSession(file);
    await enter(session);
    await selectAndMark(page,'〔X1P1〕',25);
    await clickThread(page,'Y');
    await selectAndMark(page,'〔Y1P2〕',20);
    await page.close(); page=null;
    await finishSession(session,file,async()=>'once');
    session=startSession(file);
    await enter(session);
    await page.ev('__t.root().querySelector(".cbkm-all").click()');
    check('E2 只保存这一次会保留所有对话，下次仍询问', !session.always && await page.ev('__t.items().length===2'));
    await page.ev('__t.tool("全部清空").click(); __t.tool("确认清空全部？").click()');
    await page.ev('__t.root().querySelector(".cbkm-current").click()');
    await selectAndMark(page,'〔X2P2〕',20);
    await page.close(); page=null;
    await finishSession(session,file,async()=>'discard');
    session=startSession(file);
    await enter(session);
    await page.ev('__t.root().querySelector(".cbkm-all").click()');
    check('E3 不保存时撤销本次增删，之前两个对话的标记仍在',await page.ev(`__t.items().length===2 && JSON.parse(localStorage.cbkmData).marks.X[0].mid==="msg_X-a-1"`));
    await page.close(); page=null;
    await finishSession(session,file,async()=>'always');
    session=startSession(file);
    await enter(session);
    await selectAndMark(page,'〔X3P1〕',25);
    await page.close(); page=null;
    let asked=false;
    await finishSession(session,file,async()=>{asked=true;return 'once'});
    await enter(startSession(file));
    check('E4 以后都保存可跨进程记住选择，不再询问且保留新标记', !asked && session.always && await page.ev('__t.items().length===2 && !localStorage.cbkmBeforeSession'));
  }catch(e){check('退出保存测试',false,e.message)}
  finally{await page?.close().catch(()=>{});await site.close();}
}

// ---------- 场景 C：助手命令行 ----------
async function scenarioCli() {
  let standIn = null, standProfile = null, gone = null, back = null;
  try {
    // 用一个没带调试通道的无头浏览器冒充桌面版
    standProfile = mkdtempSync(path.join(tmpdir(), 'cbkm-standin-'));
    standIn = spawn(BROWSER, ['--headless=new', `--user-data-dir=${standProfile}`, '--no-first-run', '--window-size=1280,900', `${server.base}${DESK_URL}`], { stdio: 'ignore' });
    await sleep(3000);
    const match = '^' + server.base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/';
    const common = ['--no-prompt', '--match', match, '--mutex-port', String(await freePort())];

    let r = await runHelper(['--pid', String(standIn.pid), '--dry-run', ...common]);
    check('C1 试运行：发现「桌面版」没开调试通道，只报告不改动', r.code === 0 && /没有开调试通道/.test(r.out) && /试运行/.test(r.out), r);
    let procs = await mainProcessesOf(standProfile);
    check('C1b 试运行后「桌面版」原样还在（没有被重启）', procs.length === 1 && procs[0].pid === standIn.pid && procs[0].port === null, procs);

    r = await runHelper(['--pid', String(standIn.pid), '--once', '--yes', ...common]);
    procs = await mainProcessesOf(standProfile);
    check('C2 「桌面版」没开调试通道 → 用原启动参数加上调试通道重启它 → 连上并注入', r.code === 0 && /已给 1 个页面加上标记功能/.test(r.out) && procs.length === 1 && procs[0].pid !== standIn.pid && procs[0].port > 0, { helper: r, procs });
    if (procs[0] && procs[0].port) {
      const c2 = await Cdp.connect(`http://127.0.0.1:${procs[0].port}`);
      const t = (await c2.targets()).find((x) => x.url.startsWith(server.base));
      const ok = t ? await (await c2.attach(t.targetId)).evaluate(`!!document.getElementById('cbkm-root') && document.documentElement.getAttribute('data-cbkm') === 'ready'`) : false;
      check('C2b 重启后的「桌面版」页面里确实有标记功能', ok);
      // 「只注入一次」的助手注入完就退出、连接断开：之后整页刷新，标记功能不会自己回来（要再运行一次助手）
      if (t) {
        const s = await c2.attach(t.targetId);
        await s.evaluate('window.__old = true');
        await s.send('Page.reload');
        await s.waitFor('!window.__old && document.readyState === "complete"', { timeoutMs: 8000 }).then(() => true, () => false);
        await sleep(500);
        gone = (await s.evaluate(`!!document.getElementById('cbkm-root')`)) === false;
      }
      c2.close();
    }
    check('C2c 「只注入一次」的助手退出后，整页刷新不会自己把标记功能带回来（符合「只注入一次」）', gone);

    const pid2 = procs[0] && procs[0].pid;
    if (pid2) {
      // C2c 里刷新过：再运行一次「只注入一次」的助手，已带调试通道 → 直接连上注入，不重启
      r = await runHelper(['--pid', String(pid2), '--once', ...common]);
      check('C3 「桌面版」已带调试通道 → 直接连上注入，不重启', r.code === 0 && /已给 1 个页面加上标记功能/.test(r.out) && (await mainProcessesOf(standProfile))[0]?.pid === pid2, r);

      // 平时的用法：助手守着不走。先起一个守着的，再起第二个应当立即退出；「桌面版」退出后第一个也跟着退出
      const keeper = runHelper(['--pid', String(pid2), ...common], { timeoutMs: 60000 });
      await sleep(2500);
      const second = await runHelper(['--pid', String(pid2), ...common]);
      check('C4 已有一个助手在运行时，第二个不重复启动', second.code === 0 && /已经在运行/.test(second.out), second);

      // 助手守着的时候：整页刷新后标记功能自动回来（不用再运行助手）
      const port2 = (await mainProcessesOf(standProfile))[0]?.port;
      if (port2) {
        const c4 = await Cdp.connect(`http://127.0.0.1:${port2}`);
        const t4 = (await c4.targets()).find((x) => x.url.startsWith(server.base));
        if (t4) {
          const s = await c4.attach(t4.targetId);
          await s.evaluate('window.__old = true');
          await s.send('Page.reload');
          back = await s.waitFor('!window.__old && !!document.getElementById("cbkm-root") && document.documentElement.getAttribute("data-cbkm") === "ready"', { timeoutMs: 8000 }).then(() => true, () => false);
        }
        c4.close();
      }
      check('C4b 助手守着时，整页刷新后标记功能自动回来（不用再运行助手）', back);
      await ps(`Stop-Process -Id ${pid2} -Force -ErrorAction SilentlyContinue`);
      const k = await keeper;
      check('C5 「桌面版」退出后，助手自己退出', k.code === 0 && /助手也退出/.test(k.out), k);
    }
  } catch (e) {
    check('助手命令行场景', false, e.message);
  } finally {
    if (standProfile) {
      await ps(`Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and $_.CommandLine.Contains('--user-data-dir=${standProfile}') } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`);
      await sleep(800);
      try { rmSync(standProfile, { recursive: true, force: true }); } catch (e) { /* 被占用就算了 */ }
    }
  }
}

// ---------- 主流程 ----------
// 本地静态服务：/desk 是桌面版模拟页，/content.js 是标记脚本，其他路径都是网页版模拟页
server = await startServer((p) => (p === '/content.js' ? path.join(ROOT, '插件', 'content.js') : p === '/desk' ? path.join(HERE, '模拟桌面版.html') : undefined), path.join(HERE, '模拟对话.html'));
const profile = mkdtempSync(path.join(tmpdir(), 'cbkm-desk-profile-'));
const dbgPort = await freePort();
const browser = spawn(BROWSER, [
  '--headless=new', `--remote-debugging-port=${dbgPort}`, `--user-data-dir=${profile}`,
  '--no-first-run', '--no-default-browser-check', '--window-size=1280,900', 'about:blank',
], { stdio: 'ignore' });

let cdp = null, watcher = null, exitCode = 1;
try {
  cdp = await connectBrowser(dbgPort);
  logPageEvents(cdp, VERBOSE);
  // 助手的注入器：盯着这个浏览器里所有模拟页，出现一个注入一个
  watcher = await watchAndInject(cdp, { match: (url) => url.startsWith(server.base), log: (m) => { if (VERBOSE) console.log('   [注入器]', m); } });

  // 不走扩展时标记存在页面的 localStorage 里：借一个同源页面读写
  const store = await newPage(cdp, `${server.base}/store`);
  readStorage = () => store.ev('JSON.parse(localStorage.getItem("cbkmData") || "{}")');
  writeStorage = (data) => store.ev(`localStorage.setItem("cbkmData", ${JSON.stringify(JSON.stringify(data))})`);
  resync = async (page) => { await page.reload(); await page.wait(READY, 15000, '重新加载后脚本重新注入'); await page.ev(HELPERS); };
  const ctx = { check, cdp, base: server.base, shotsDir: SHOTS, newPage: () => newPage(cdp, null, { shotsDir: SHOTS }), readStorage, writeStorage, resync };

  // 调试时可以只跑其中一块：node 桌面版检验.mjs --only=B
  const only = (args.find((a) => a.startsWith('--only=')) || '').slice(7);
  const want = (part) => !only || only.toUpperCase().includes(part);
  // A. 注入链路 + 公共场景
  if (want('A')) { await scenarioBasic(ctx); await scenarioProjects(ctx); await scenarioVirtual(ctx); await scenarioLegacy(ctx); await scenarioPlain(ctx, server.base); }
  // B. 桌面版结构
  if (want('B')) await scenarioDesktop(ctx);
  if (want('L')) await scenarioMany(ctx);
  if (want('E')) await scenarioExit(ctx);
  // C. 助手命令行
  if (want('C')) await scenarioCli();

  exitCode = process.exitCode || 0;
} catch (e) {
  console.error('检验过程出错：', e.stack || e.message);
  check('检验脚本完整跑完', false, e.message);
} finally {
  watcher?.stop();
  cdp?.close();
  browser.kill();
  await server.close();
  await sleep(500);
  try { rmSync(profile, { recursive: true, force: true }); } catch (e) { /* 浏览器还占着文件就算了 */ }
}
summary('截图保存在「检验/截图/桌面版链路」。');
process.exit(exitCode);
