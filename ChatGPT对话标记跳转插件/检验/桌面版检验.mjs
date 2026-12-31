import {testLauncher} from './悬浮球检验.mjs';
// 桌面版检验.mjs
// 桌面版助手的检验（全程不碰真实的 ChatGPT 桌面版，用的是模拟页和一个冒充桌面版的无头浏览器）：
//   A. 用助手的注入器把脚本送进仿网页版模拟页，跑公共场景（基础 / 长对话 / 旧版结构 / 普通脚本）
//   B. 在仿桌面版结构的模拟页上，跑桌面版专属场景（对话识别、隐藏的旧对话、虚拟滚动、刷新后自动重注入）
//   C. 以助手命令行的真实形态运行：试运行、没开调试通道时带通道重启、只允许运行一个、应用退出后助手退出
//
// 用法：node 桌面版检验.mjs ["<浏览器 exe 路径>"] [-v] [--only=A|B|C]（调试时只跑某一块）
import { spawn, execFile } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Cdp } from '../桌面版/cdp.mjs';
import { scenarioProjects } from './场景.mjs';
import { watchAndInject, loadScript } from '../桌面版/注入器.mjs';
import { startSession, finishSession, setSavePolicy } from '../桌面版/ChatGPT标记助手.mjs';
import { saveMarkdown } from '../桌面版/保存文档.mjs';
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
    check('D4 桌面版结构下选中文字 → 点「标记」→ 条目带所选原文和对应的提问', item1.text.includes(quote.slice(0, 12)) && item1.text.includes('第 3 个问题'), item1.text);
    check('D4a 原文高亮样式生效', (await page.ev('__t.hlStyle("〔B2P2〕")')) === HL_COLOR, await page.ev('__t.hlStyle("〔B2P2〕")'));
    await page.ev('__t.scroller().scrollTop = 0');
    await sleep(240);
    await openPanel(page);
    await page.wait('__t.items()[0].text.includes("第 3 轮回答")', 3000, '翻到顶部后显示轮次');
    check('D4b 翻到过顶部后，条目显示「第 3 轮回答」', true, (await page.ev('__t.items()[0].text')).slice(0, 44));

    await hoverAndMark(page, '〔B4P3〕');
    await page.wait('__t.items().length === 2', 2000, '整段标记后出现第 2 条');
    await hoverAndMark(page, '〔UB5〕');
    await page.wait('__t.items().length === 3', 2000, '标记用户提问后出现第 3 条');
    const items = await page.ev('__t.items()');
    check('D5 「标记这段」能标记整段回答和整条提问（标成「我的提问」）', items[1].text.includes('〔B4P3〕') && items[2].text.includes('我的提问') && items[2].text.includes('〔UB5〕'), items.map((i) => i.text.slice(0, 22)));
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

    // 已结束的轮次把过程消息留在折叠区里，展开时客户端还可能替换原节点。
    await page.ev(`(() => {
      window.openedTurns = [];
      for (const i of [1, 2]) {
        const row = document.querySelector('[data-history-message-id="msg_B-a-' + i + '"]');
        const turn = row.closest('[data-turn-transcript]');
        const activity = row.closest('[data-transcript-key]');
        activity.dataset.turnActivityWindow = '';
        activity.hidden = true;
        const button = document.createElement('button');
        button.dataset.turnDisclosureButton = '';
        button.ariaExpanded = 'false';
        button.textContent = '用时 1 分钟';
        button.onclick = () => {
          window.openedTurns.push(i);
          turn.dataset.turnTranscript = 'expanded';
          button.ariaExpanded = 'true';
          setTimeout(() => {
            row.replaceWith(row.cloneNode(true));
            activity.hidden = false;
          }, 240);
        };
        turn.prepend(button);
      }
    })()`);
    await toBottom(page);
    await jumpTo(page, item1.id, 5500);
    check('D8a 自动展开目标轮次的用时详情，等消息重建后精确高亮', await page.ev(`
      openedTurns.join() === '2' && __t.inViewport('〔B2P2〕') &&
      [...(CSS.highlights.get('cbkmFlash') || CSS.highlights.get('cbkmFlashSoft') || [])]
        .some(r => r.toString() === ${JSON.stringify(quote)})`));
    await jumpTo(page, item1.id, 4000);
    check('D8b 再次跳转保持详情展开，不点击其他轮次', await page.ev(`openedTurns.join() === '2' && __t.inViewport('〔B2P2〕')`));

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
    check('D12a 点击侧栏时面板收起，返回首页的点击正常生效',await page.ev('__t.host().dataset.panel==="closed" && __t.host().dataset.conv==="new"'));
    await openPanel(page);
    check('D12 点「返回 ChatGPT」回到首页：面板清空，记作新对话', (await page.ev('__t.items().length')) === 0 && (await page.ev('__t.host().dataset.conv')) === 'new');
    const input = await page.ev('__t.rect(document.querySelector("#home .ProseMirror"))');
    await page.click(input.x,input.y);
    check('D12b 点输入框收起面板并正常获得焦点',await page.ev('__t.host().dataset.panel==="closed" && document.activeElement.matches(".ProseMirror")'));
    await openPanel(page);
    await page.click(310,60);
    check('D12c 点空白处收起，右侧入口仍然可用',await page.ev('__t.host().dataset.panel==="closed" && __t.root().querySelector(".cbkm-launcher").offsetWidth>0'));
    const launch=await page.ev('__t.rect(__t.root().querySelector(".cbkm-launcher"))');
    await page.click(launch.x,launch.y);
    await page.click(launch.x,launch.y);
    check('D12d 点击入口能依次打开和关闭面板',await page.ev('__t.host().dataset.panel==="closed"'));
    await openPanel(page);
    await page.ev(`document.getElementById('project-B').click()`);
    await page.ev('__t.root().querySelector(".cbkm-all").click()');
    check('D13 全部对话按项目和对话分组', await page.ev(`['项目 A','项目 B'].every(label=>__t.root().querySelector('.cbkm-list').textContent.includes(label))`));
    await page.ev('__t.root().querySelector(".cbkm-projects-bulk[data-action=expand]")?.click()');
    await jumpTo(page, item1.id);
    check('D14 从首页展开折叠项目，按独立的侧栏 ID 打开对话 B', await page.ev(`__mock.visibleThreadId()==='B' && __t.inViewport('〔B2P2〕') && __t.flash() && !document.getElementById('side-B').hidden`));
    await page.ev('__t.root().querySelector(".cbkm-all").click()');
    await jumpTo(page, d.marks.A[0].id, 30000);
    check('D15 从项目 B 跳回项目 A 的长对话并找回原文', await page.ev(`__mock.visibleThreadId()==='A' && __t.inViewport('〔A2P2〕') && __t.flash()`));

    // 同一对话同时有折叠的项目入口和可见的最近入口。旧的侧栏 ID 已发生变化。
    await page.ev(`(() => {
      const row = document.getElementById('side-B');
      const stale = row.cloneNode(true);
      stale.removeAttribute('id');
      stale.hidden = true;
      stale.onclick = () => window.staleClick = true;
      row.before(stale);
      row.dataset.appActionSidebarThreadId = 'local:B';
      __t.root().querySelector('.cbkm-all').click();
    })()`);
    await jumpTo(page, item1.id, 6000);
    check('D16 按对话 ID 选择可见入口，跳过旧的隐藏副本', await page.ev(`!window.staleClick && __mock.visibleThreadId()==='B' && __t.inViewport('〔B2P2〕')`));

    // 项目需要分两次展开。原文比首屏晚到，顶部没有进度条，也没有轮次下标。
    await page.ev(`(() => {
      const row = document.getElementById('side-A');
      const list = document.createElement('div');
      list.dataset.appActionSidebarProjectListId = 'project:A';
      row.before(list);
      row.hidden = true;
      list.appendChild(row);
      const more = document.createElement('button');
      more.textContent = '展开显示';
      list.appendChild(more);
      window.pagesLoaded = 0;
      more.onclick = () => {
        more.disabled = true;
        setTimeout(() => {
          if (++window.pagesLoaded === 2) { more.remove(); row.hidden = false; return; }
          const extra = document.createElement('div');
          extra.dataset.appActionSidebarThreadId = 'local:other';
          list.prepend(extra);
          more.disabled = false;
          more.textContent = '显示更多';
        }, 1100);
      };
      const sc = document.querySelector('#pane-A .thread-scroll-container');
      const turns = sc.querySelector('.turns');
      row.addEventListener('click', () => {
        const old = sc.cloneNode(false);
        sc.replaceWith(old);
        const part = document.createElement('div');
        part.innerHTML = [...turns.querySelectorAll('.vturn')].at(-1).outerHTML;
        part.firstChild.removeAttribute('data-turn-index');
        part.style.minHeight='1100px';
        old.appendChild(part);
        window.kicks = 0;
        let start;
        old.addEventListener('wheel', e => {
          if (e.deltaY >= 0 || old.scrollTop > 1) return;
          start ??= Date.now();
          if (Date.now()-start < 1100 || ++window.kicks < 2) return;
          old.replaceWith(sc);
          sc.scrollTop = 0;
          sc.dispatchEvent(new Event('scroll'));
        });
      }, {once:true});
      __t.root().querySelector('.cbkm-all').click();
    })()`);
    await jumpTo(page, d.marks.A[0].id, 14000);
    check('D17 自动展开两页旧对话，等无加载提示的历史补齐后定位原文', await page.ev(`window.pagesLoaded===2 && window.kicks>=2 && __t.inViewport('〔A2P2〕') && __t.flash()`));

    await page.ev(`(() => {
      const sc = __t.scroller();
      const pane = sc.parentNode;
      sc.remove();
      setTimeout(() => { pane.appendChild(sc); sc.scrollTop = sc.scrollHeight; }, 1800);
    })()`);
    await jumpTo(page, d.marks.A[0].id, 9000);
    check('D18 当前对话暂时空白，时间线重新挂载后仍能定位', await page.ev(`__t.inViewport('〔A2P2〕') && __t.flash()`));

    await page.ev(`(() => {
      document.getElementById('side-B').hidden = true;
      __t.root().querySelector('.cbkm-all').click();
      __t.root().querySelector('.cbkm-item[data-id="${item1.id}"]').click();
      window.dispatchEvent(new WheelEvent('wheel'));
      document.getElementById('side-B').hidden = false;
    })()`);
    await sleep(700);
    check('D19 用户滚动后取消等待，不再自动切换到迟到的对话', await page.ev(`__mock.visibleThreadId()==='A'`));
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
        __t.select('〔L'+i+'P1〕', 2);
        await new Promise(r=>setTimeout(r,0));
        root.querySelector('.cbkm-mark-paragraph').click();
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
  let page, track;
  async function enter(session) {
    track?.stop();
    // 等上一个被关闭的标签从目标列表中移除，避免和下一次附加竞争。
    for(let i=0;i<30 && (await ctx.cdp.targets()).some(t=>t.url.startsWith(site.base+'/'));i++)await sleep(50);
    track=await watchAndInject(ctx.cdp,{match:url=>url.startsWith(site.base+"/"),source:loadScript(session),policy:session});
    page=await ctx.newPage();
    await page.goto(site.base+'/desk?threads=X:8,Y:6');

    await page.wait(READY);
    await page.ev(HELPERS_D);
    await clickThread(page,'X');
  }
  try {
    const absent = await runHelper(['--launch','--pid','2147483646','--no-prompt','--mutex-port','0']);
    check('E1 ChatGPT 未启动时只提示并退出',absent.code===2 && absent.out.includes('请先启动 ChatGPT'),absent);
    let session=startSession(file);
    await enter(session);
    let prompts=0;
    const question=async()=>{prompts++;return 'once'};
    await finishSession(session,file,question);
    check('E0 空会话不询问',prompts===0);
    await selectAndMark(page,'〔X1P1〕',25);
    await openPanel(page);
    await page.ev('__t.root().querySelector(".cbkm-del").click()');
    await sleep(100);
    await finishSession(session,file,question);
    check('E0b 新建后删除最后一条不询问',prompts===0 && session.changed.size===0);
    await page.ev('if(document.getElementById("cbkm-root").dataset.panel==="open") __t.root().querySelector(".cbkm-launcher").click()');
    await selectAndMark(page,'〔X1P1〕',25);
    await clickThread(page,'Y');
    await selectAndMark(page,'〔Y1P2〕',20);
    await page.close(); page=null;
    await finishSession(session,file,question);
    check('E0c 关闭窗口后仍知道有编辑，只询问一次',prompts===1);
    session=startSession(file);
    await enter(session);
    await page.ev('__t.root().querySelector(".cbkm-all").click()');
    await page.ev('__t.root().querySelector(".cbkm-projects-bulk[data-action=expand]")?.click()');
    check('E2 只保存这一次会保留所有对话，下次仍询问', !session.always && await page.ev('__t.items().length===2'));
    const recolor = async id => {
      await page.ev('__t.root().querySelector(".cbkm-num").click()');
      await page.ev('Array.from(__t.root().querySelectorAll(".cbkm-swatch")).find(el=>el.dataset.color==='+JSON.stringify(id)+').click()');
      await sleep(120);
    };
    await recolor('05');
    check('E色1 单独修改颜色视为本次编辑',session.changed.size===1 && await page.ev('CSS.highlights.has("cbkmMark-05")'));
    await recolor('01');
    check('E色2 改回原色不再询问',session.changed.size===0);
    await recolor('04');
    await page.close();page=null;
    let colorPrompts=0;
    await finishSession(session,file,async()=>{colorPrompts++;return 'discard'});
    session=startSession(file);
    await enter(session);
    check('E色3 放弃本次改色后恢复原色',colorPrompts===1 && await page.ev('CSS.highlights.has("cbkmMark") && __t.root().querySelector(".cbkm-item").dataset.color==="01"'));
    await page.ev('__t.root().querySelector(".cbkm-all").click()');
    await page.ev('__t.tool("全部清空").click(); __t.tool("确认清空全部？").click()');
    await page.ev('__t.root().querySelector(".cbkm-current").click()');
    await selectAndMark(page,'〔X2P2〕',20);
    await page.close(); page=null;
    await finishSession(session,file,async()=>'discard');
    session=startSession(file);
    await enter(session);
    await page.ev('__t.root().querySelector(".cbkm-all").click()');
    check('E3 不保存时撤销本次增删，之前两个对话的标记仍在',await page.ev(`__t.items().length===2 && JSON.parse(localStorage.cbkmData).marks.X[0].mid==="msg_X-a-1"`));
    await finishSession(session,file,question);
    check('E3b 只有历史标记，浏览后不询问',prompts===1);
    await page.ev('__t.root().querySelector(".cbkm-note").click()');
    await page.session.send('Input.insertText',{text:'只编辑想法'});
    await page.ev('__t.root().querySelector(".cbkm-done").click()');
    await sleep(300);
    check('E3c 只编辑想法也询问',session.changed.size===1);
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
  finally{track?.stop();await page?.close().catch(()=>{});await site.close();}
}

// 只替换文件选择步骤，仍走实际按钮、助手连接和文件写入。
let exportPath = '', exportCalls = 0;
async function scenarioSettings(ctx) {
  const site=await startServer(()=>path.join(HERE,'模拟桌面版.html'));
  const file=path.join(profile,'prefs.json');
  const policy=startSession(file);
  setSavePolicy(policy,true,file);
  const watch=await watchAndInject(ctx.cdp, {match:url=>url.startsWith(site.base+'/'),source:loadScript(policy),policy,setPolicy:always=>setSavePolicy(policy,always,file)});
  const page=await ctx.newPage(), peer=await ctx.newPage();
  const mode='document.getElementById("cbkm-root").shadowRoot.querySelector(".cbkm-prefs input:checked").value';
  const click=async cls=>{
    const r=await page.ev(`__t.rect(__t.root().querySelector('${cls}'))`);
    await page.click(r.x,r.y);
  };
  try {
    for (const tab of [page,peer]) { await tab.goto(site.base+'/desk'); await tab.wait(READY); await tab.ev(HELPERS_D); }
    await page.session.send('Page.bringToFront');
    await openPanel(page);
    await click('.cbkm-settings');
    check('S1 已选以后都保存时，设置显示正确',await page.ev(mode)==='always');
    await click('.cbkm-prefs input[value=ask]');
    await peer.wait(mode+'==="ask"',4000);
    check('S2 切回每次询问，当前会话、其他窗口和偏好文件同步',!policy.always&&!startSession(file).always);
    await page.shot('S1 退出设置.png');
    await peer.reload();await peer.wait(mode+'==="ask"',4000);
    let asked=0;
    await finishSession(policy,file,async()=>{asked++;return 'once'});
    check('S2b 只切换设置不询问',asked===0);
    policy.changed.add(site.base);
    await finishSession(policy,file,async()=>{asked++;return 'once'});
    check('S3 重载仍显示询问，当次退出显示保存框',asked===1);
    await click('.cbkm-prefs input[value=always]');
    await peer.wait(mode+'==="always"',4000);
    await finishSession(policy,file,async()=>{asked++;return 'once'});
    check('S4 反向切换为自动保存，下次启动保持选择',asked===1&&startSession(file).always);
  } catch(e){check('设置测试',false,e.message)}
  finally {await page.close();await peer.close();watch.stop();await site.close()}
}

async function scenarioColors(ctx) {
  const page = await ctx.newPage();
  const site=await startServer(()=>path.join(HERE,'模拟桌面版.html'));
  const file=path.join(profile,'colors.json');
  const policy=startSession(file);
  const watcher=await watchAndInject(ctx.cdp,{match:url=>url.startsWith(site.base+'/'),source:loadScript(policy),policy});
  const click=async sel=>{
    const q='__t.root().querySelector('+JSON.stringify(sel)+')';
    await page.wait(q+'?.offsetWidth>0',2500);
    const r=await page.ev('__t.rect('+q+')');
    await page.click(r.x,r.y);
  };
  const choose=id=>click('.cbkm-swatch[data-color="'+id+'"]');
  const ids=['01','03','04','05','08','10','12'];
  const data='JSON.parse(localStorage.cbkmData || "{}")';
  const highlights='[...CSS.highlights.keys()].filter(k=>k.startsWith("cbkmMark")).sort()';
  try {
    await page.goto(site.base+'/desk?threads=T:10');
    await page.wait(READY);await page.ev(HELPERS_D);await clickThread(page,'T');await click('.cbkm-launcher');
    for (const [i,id] of ids.entries()) {
      const token='〔T'+i+'P2〕';
      await page.ev('__t.show('+JSON.stringify(token)+')');
      await sleep(170);
      const quote=await page.ev('__t.select('+JSON.stringify(token)+', 13)');
      await click('.cbkm-color');
      if(!i){
        check('P色1 只有选定的七种颜色，原版黄为默认色',await page.ev('Array.from(__t.root().querySelectorAll(".cbkm-swatch"),e=>e.dataset.color).join(",")==="01,03,04,05,08,10,12" && __t.root().querySelector(".cbkm-color").dataset.color==="01"'));
      }
      if(i===3)await page.shot('色板 选文工具条.png');
      await choose(id);
      if(await page.ev('getSelection().toString()')!==quote)throw Error('选色后丢失选区');
      if(!i)check('P色2 只选颜色不产生标记和退出询问',!policy.changed.size);
      await click(i===1?'.cbkm-mark-note':i===2?'.cbkm-mark-paragraph':'.cbkm-mark');
      if(i===1){
        await page.session.send('Input.insertText',{text:'保留这条想法'});
        await click('.cbkm-done');
      }
      await page.wait(data+'.marks?.T?.['+i+']?.color==='+JSON.stringify(id),2500);
    }
    check('P色3 三种操作共用当前颜色，七种高亮同时存在',(await page.ev(highlights)).length===7);
    await openPanel(page);
    check('P色4 标记面板颜色与选色一致',await page.ev('Array.from(__t.root().querySelectorAll(".cbkm-item"),e=>e.dataset.color).join(",")==="01,03,04,05,08,10,12"'));
    await page.shot('色板 标记面板.png');
    await click('.cbkm-item[data-color="03"] .cbkm-num');
    await choose('08');
    await page.wait(data+'.marks.T[1].color==="08"',2000);
    check('P色5 改色后想法、数量和上次选色保留',await page.ev(data+'.marks.T[1].note==="保留这条想法" && __t.items().length===7 && '+data+'.settings.markColor==="12" && CSS.highlights.get("cbkmMark-08").size===2 && !CSS.highlights.has("cbkmMark-03")'));
    await page.ev('(()=>{const d='+data+';delete d.marks.T[0].color;localStorage.cbkmData=JSON.stringify(d)})()');
    await page.reload();await page.wait(READY);await page.ev(HELPERS_D);await clickThread(page,'T');
    check('P色6 重载后恢复工具条颜色和旧标记，旧版默认黄色',await page.ev('__t.root().querySelector(".cbkm-color").dataset.color==="12" && __t.root().querySelector(".cbkm-item").dataset.color==="01" && CSS.highlights.get("cbkmMark-08").size===2'));
    await page.ev('__t.root().querySelector(".cbkm-tools button").click()');
    check('P色7 关闭高亮会移除所有颜色',(await page.ev(highlights)).length===0);
  }catch(e){check('标记配色场景',false,e.message)}
  finally {watcher.stop();await page.close();await site.close()}
}

async function scenarioNotes(ctx) {
  const page = await ctx.newPage();
  const file = path.join(profile, '我的标记 测试.md');
  const note = '第一行想法\n第二行 **验证** <b>原样</b> 💡';
  const field = '__t.root().querySelector("textarea")';
  const button = '__t.root().querySelector(".cbkm-export")';
  const click = async selector => {
    const r = await page.ev(`__t.rect(__t.root().querySelector("${selector}"))`);
    await page.click(r.x, r.y);
  };
  async function enter(modifiers = 0) {
    const key = {key:'Enter',code:'Enter',windowsVirtualKeyCode:13,modifiers};
    await page.session.send('Input.dispatchKeyEvent',{...key,type:'keyDown',text:'\r'});
    await page.session.send('Input.dispatchKeyEvent',{...key,type:'keyUp'});
  }
  const closed = '__t.root().querySelector(".cbkm-editor").hidden';
  async function add(token, paragraph = false, only = false) {
    await page.ev(`__t.show("${token}")`);
    await sleep(160);
    if (paragraph) {
      const r = await page.ev('__t.tokenRect('+JSON.stringify(token)+')');
      await page.mouse('mouseMoved', r.x, r.y);
      check('K0 悬停无红标签或工具条', await page.ev('!__t.root().querySelector(".cbkm-hover") && !__t.root().querySelector(".cbkm-selpop").offsetWidth'));
    }
    await page.ev('__t.select('+JSON.stringify(token)+', '+(paragraph?2:800)+')');
    const selector = paragraph ? '.cbkm-mark-paragraph' : only ? '.cbkm-mark' : '.cbkm-mark-note';
    await page.wait(`__t.root().querySelector("${selector}").offsetWidth>0`, 2000);
    if (only) {
      check('K0a 四个图标标签及顺序',await page.ev('Array.from(__t.root().querySelectorAll(".cbkm-selpop button:not(.cbkm-color):not([hidden])"),b=>b.getAttribute("aria-label")).join("/") === "标记/复制/写想法/标记这段"'));
      await page.shot('N0 选文工具条.png');
    }
    await click(selector);
    if (only || paragraph) {
      check(paragraph ? 'K2 整段标记不打开想法框' : 'K1 只标记不打开想法框', await page.ev(closed));
      return;
    }
    await page.wait(`__t.root().activeElement===${field}`, 2000, '输入框获得焦点');
  }
  async function write(fileName) {
    exportPath = fileName;
    const before = exportCalls;
    await click('.cbkm-export');
    await page.wait(`!${button}.disabled`, 8000, '另存为结束');
    if (exportCalls !== before + 1) throw Error('没有收到保存请求，面板提示为 ' + await page.ev('__t.root().querySelector(".cbkm-toast").textContent'));
  }
  try {
    await writeStorage({});
    await page.goto(server.base + '/desk?threads=N:5,M:4');
    await page.wait(READY);
    await page.ev(HELPERS_D);
    await clickThread(page,'N');
    check('N1 没有标记时禁用保存',await page.ev(button+'.disabled'));
    await page.ev('__t.show("〔N1P2〕")');
    await sleep(250);
    await openPanel(page);
    const textRect=await page.ev('__t.tokenRect("〔N1P2〕")');
    await page.click(textRect.x,textRect.y);
    check('N1a 点击对话正文收起标记面板',await page.ev('__t.host().dataset.panel==="closed"'));
    await page.ev('__t.node("〔N1P2〕").appendData("长选文".repeat(120) + "结尾标识")');
    await add('〔N1P2〕',false,true);
    await page.wait('JSON.parse(localStorage.cbkmData).marks.N?.length===1');
    await add('〔N1P2〕');
    check('K3 已标记的选区可补写想法，默认 Enter 完成',await page.ev('__t.root().querySelector(".cbkm-key").value==="enter" && JSON.parse(localStorage.cbkmData).marks.N.length===1'));
    await page.ev(field+'.dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",isComposing:true,bubbles:true}))');
    check('K4 输入法选词不会完成',!await page.ev(closed));
    await enter(8);
    check('K5 Shift + Enter 换行',await page.ev(field+'.value')==='\n' && !await page.ev(closed));
    await page.ev(field+'.select()');
    await page.session.send('Input.insertText', {text:note});
    await page.shot('N1 选文旁的想法.png');
    await enter();
    check('K6 按 Enter 完成',await page.ev(closed));
    await add('〔N2P1〕',true);
    await openPanel(page);
    check('N2 选文和段落均可标记，想法保留换行及字面文本',await page.ev(`__t.items().length===2 && __t.root().querySelector('.cbkm-note').textContent===${JSON.stringify(note)} && !__t.root().querySelector('.cbkm-note b')`));
    await page.reload();
    await page.wait(READY);
    await page.ev(HELPERS_D);
    await clickThread(page,'N');
    await click('.cbkm-note');
    await click('.cbkm-editor textarea');
    check('N3a 点击想法编辑框及面板内部保持展开',await page.ev('__t.host().dataset.panel==="open" && !__t.root().querySelector(".cbkm-editor").hidden'));
    await page.ev(field+'.setSelectionRange('+note.length+','+note.length+')');
    check('N3 刷新后想法可再次编辑',await page.ev(field+'.value')===note);
    await page.ev('(()=>{const k=__t.root().querySelector(".cbkm-key"); k.value="ctrl"; k.dispatchEvent(new Event("change"))})()');
    await enter();
    check('K7 切换到 Ctrl + Enter 后可用 Enter 换行',!await page.ev(closed) && await page.ev(field+'.value')===note+'\n');
    await page.ev(field+'.setSelectionRange('+note.length+','+(note.length+1)+')');
    await page.session.send('Input.insertText',{text:'补充'});
    await enter(2);
    check('K8 Ctrl + Enter 完成',await page.ev(closed));
    check('N4 编辑后面板同步且没有生成 Markdown', !exportCalls && !existsSync(file) && await page.ev('__t.items()[0].text.includes("补充")'));
    await write('');
    check('N5 取消保存时文件不存在',!existsSync(file));
    await write(file);
    const md=readFileSync(file,'utf8');
    check('N6 单份 Markdown 包含完整长原文、想法和空想法',md.includes('结尾标识\n\n**我的想法**\n\n'+note+'补充') && md.includes('（未填写）') && (md.match(/^### 标记 /gm)||[]).length===2);
    await clickThread(page,'M');
    await page.reload();
    await page.wait(READY);
    await page.ev(HELPERS_D);
    await clickThread(page,'M');
    await add('〔M1P2〕');
    check('K9 重载后记住快捷键',await page.ev('__t.root().querySelector(".cbkm-key").value==="ctrl"'));
    await page.session.send('Input.insertText',{text:'另一组想法'});
    await click('.cbkm-done');
    await openPanel(page);
    check('N7 新增想法不会改写已保存文档',readFileSync(file,'utf8')===md);
    await write(file);
    check('N8 当前对话单独导出',!readFileSync(file,'utf8').includes('结尾标识') && readFileSync(file,'utf8').includes('另一组想法'));
    await click('.cbkm-all');
    await page.ev('__t.root().querySelector(".cbkm-projects-bulk[data-action=expand]")?.click()');
    await page.shot('N2 全部对话的想法.png');
    check('N9 全部对话列表展示所有想法',await page.ev('__t.items().length===3 && __t.items().some(m=>m.text.includes("补充")) && __t.items().some(m=>m.text.includes("另一组想法"))'));
    await write(file);
    const all=readFileSync(file,'utf8');
    check('N10 跨对话分组写入同一份文档',all.includes(note+'补充') && all.includes('另一组想法') && (all.match(/^## /gm)||[]).length===2);
    await write(file+'.txt');
    check('N11 拒绝意外扩展名且保留已有文档',!existsSync(file+'.txt') && readFileSync(file,'utf8')===all);
  } catch(e) { check('想法与 Markdown', false, e.stack); }
  finally { await page.close(); }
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

    r = await runHelper(['--pid', String(standIn.pid), '--once', ...common]);
    check('C1c 未开通道时不重启也不弹窗',r.code===3 && (await mainProcessesOf(standProfile))[0]?.pid===standIn.pid);
    standIn.kill();
    await sleep(900);
    standIn = spawn(BROWSER, ['--headless=new', '--user-data-dir='+standProfile, '--no-first-run', '--window-size=1280,900',
      '--remote-debugging-address=127.0.0.1','--remote-debugging-port='+await freePort(),server.base+DESK_URL],{stdio:'ignore'});
    await sleep(1500);
    r = await runHelper(['--pid', String(standIn.pid), '--once', ...common]);
    procs = await mainProcessesOf(standProfile);
    check('C2 启动时带上本机调试参数，连上并注入', r.code === 0 && /已给 1 个页面加上标记功能/.test(r.out) && procs.length === 1 && procs[0].pid === standIn.pid && procs[0].port > 0, { helper: r, procs });
    if (procs[0] && procs[0].port) {
      const c2 = await Cdp.connect(`http://127.0.0.1:${procs[0].port}`);
      const t = (await c2.targets()).find((x) => x.url.startsWith(server.base));
      const ok = t ? await (await c2.attach(t.targetId)).evaluate(`!!document.getElementById('cbkm-root') && document.documentElement.getAttribute('data-cbkm') === 'ready'`) : false;
      check('C2b 正常启动的「桌面版」页面里确实有标记功能', ok);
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
      const client = await Cdp.connect(`http://127.0.0.1:${port2}`);
      const test = await newPage(client, server.base + '/desk?threads=Q:4', {shotsDir:SHOTS});
      const other = (await client.targets()).find(t=>t.url.startsWith(server.base) && t.targetId!==test.targetId);
      const secondary = await client.attach(other.targetId);
      await test.wait(READY);
      await test.ev(HELPERS_D);
      await clickThread(test,'Q');
      await selectAndMark(test,'〔Q1P2〕',24);
      await test.ev('__t.root().querySelector(".cbkm-note").click()');
      await test.session.send('Input.insertText',{text:'退出助手后应保留这条想法'});
      await test.ev('__t.root().querySelector(".cbkm-done").click()');
      await test.ev('__t.root().querySelector(".cbkm-tools button:last-child").click()');
      check('Q1 叉号只收起面板',await test.ev('__t.host().dataset.panel==="closed" && !!__t.root().querySelector(".cbkm-launcher")'));
      await openPanel(test);
      await test.shot('Q1 退出助手.png');
      const quit = await test.ev('__t.rect(__t.root().querySelector(".cbkm-quit"))');
      await test.click(quit.x,quit.y);
      await test.wait('!document.getElementById("cbkm-root")',6000,'退出后移除面板');
      const quitResult = await keeper;
      check('Q2 点击退出助手结束进程，模拟应用仍在',quitResult.code===0 && quitResult.out.includes('已从面板退出助手') && (await mainProcessesOf(standProfile))[0]?.pid===pid2,quitResult);
      check('Q3 所有窗口都移除标记和高亮',await secondary.evaluate('!document.getElementById("cbkm-root")') &&
        await test.ev('!CSS.highlights.has("cbkmMark") && !document.documentElement.hasAttribute("data-cbkm") && !document.adoptedStyleSheets.some(s=>Array.from(s.cssRules).some(r=>r.cssText.includes("cbkmMark")))'));
      await secondary.send('Page.reload');
      await sleep(800);
      check('Q4 退出后刷新不会重新加载助手',await secondary.evaluate('!document.getElementById("cbkm-root")'));
      const restart = runHelper(['--pid', String(pid2), ...common], {timeoutMs:60000});
      await test.wait(READY,12000,'重新启动助手');
      await openPanel(test);
      check('Q5 不刷新即可重开，标记与想法仍在',await test.ev('__t.items().length===1 && __t.items()[0].text.includes("退出助手后应保留这条想法") && document.querySelectorAll("#cbkm-root").length===1'));
      client.close();
      await ps(`Stop-Process -Id ${pid2} -Force -ErrorAction SilentlyContinue`);
      const k = await restart;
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
server = await startServer((p) => (p === '/content.js' ? path.join(ROOT, '桌面版', '标记面板.js') : p === '/desk' ? path.join(HERE, '模拟桌面版.html') : undefined), path.join(HERE, '模拟对话.html'));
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
  watcher = await watchAndInject(cdp, { match: (url) => url.startsWith(server.base), log: (m) => { if (VERBOSE) console.log('   [注入器]', m); },
    save: text => saveMarkdown(text, async () => { exportCalls++; return exportPath; }) });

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
  if (want('F')) {
    const page=await ctx.newPage();
    try {
      await openDesk(page);
      await testLauncher(page,'cbkmData');
      check('F 悬浮球拖动与位置恢复',true);
    } finally { await page.close(); }
  }
  if (want('A')) { await scenarioBasic(ctx); await scenarioProjects(ctx); await scenarioVirtual(ctx); await scenarioLegacy(ctx); await scenarioPlain(ctx, server.base); }
  // B. 桌面版结构
  if (want('B')) await scenarioDesktop(ctx);
  if (want('L')) await scenarioMany(ctx);
  if (want('E')) await scenarioExit(ctx);
  if (want('S')) await scenarioSettings(ctx);
  if (want('P')) await scenarioColors(ctx);
  if (want('N')) await scenarioNotes(ctx);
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
