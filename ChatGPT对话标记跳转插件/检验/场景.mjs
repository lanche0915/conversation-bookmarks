// 检验/场景.mjs —— 与「脚本是怎么进到页面里的」无关的检验场景（在仿 chatgpt.com 结构的模拟对话页上）。
// 网页版扩展的检验和桌面版助手的检验共用这一份，只是 ctx 里「读写存储、写入后怎么让脚本重新读」各走各的。
//
// ctx = { check, base, newPage, cdp, readStorage, writeStorage, resync(page), shotsDir }
import { setTimeout as sleep } from 'node:timers/promises';

// ---------- 注入到页面里的辅助函数（在页面主世界里跑） ----------
export const HELPERS = `window.__t = {
  host: () => document.getElementById('cbkm-root'),
  root: () => { const h = document.getElementById('cbkm-root'); return h && h.shadowRoot; },
  scroller: () => document.querySelector('.scroller'),
  rect(el) { if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, top: r.top, bottom: r.bottom, left: r.left, right: r.right, w: r.width, h: r.height }; },
  // 找到含记号（如〔A1P2〕）的文本节点
  node(token) { const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT); let n; while ((n = w.nextNode())) { if (n.data.includes(token)) return n; } return null; },
  show(token) { const n = this.node(token); if (!n) return false; n.parentElement.scrollIntoView({ block: 'center', behavior: 'instant' }); return true; },
  clearSelection() { getSelection().removeAllRanges(); },
  // 选中记号后面的 len 个字，并模拟松开鼠标
  select(token, len) { const n = this.node(token); if (!n) return null; const i = n.data.indexOf(token) + token.length; const r = document.createRange(); r.setStart(n, i); r.setEnd(n, Math.min(n.data.length, i + len)); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true })); return r.toString(); },
  tokenRect(token) { const n = this.node(token); if (!n) return null; const i = n.data.indexOf(token); const r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + token.length); return this.rect(r); },
  inViewport(token) { const r = this.tokenRect(token); return !!r && r.top >= 0 && r.bottom <= innerHeight; },
  // 含记号的文字上，高亮规则实际算出来的背景色（验证样式真的挂上了）
  hlStyle(token) { const n = this.node(token); return n ? getComputedStyle(n.parentElement, '::highlight(cbkmMark)').backgroundColor : null; },
  items() { const s = this.root(); if (!s) return []; return Array.from(s.querySelectorAll('.cbkm-item'), (el) => ({ id: el.dataset.id, text: (el.closest('.cbkm-turn')?.querySelector('.cbkm-turn-toggle')?.textContent || '') + el.textContent })); },
  markCount() { const h = CSS.highlights.get('cbkmMark'); return h ? h.size : -1; },
  flash() { return CSS.highlights.has('cbkmFlash') || CSS.highlights.has('cbkmFlashSoft'); },
  badges() { return Array.from(this.root().querySelectorAll('.cbkm-badge')).filter((b) => b.style.display !== 'none').map((b) => b.textContent); },
  tool(text) { return Array.from(this.root().querySelectorAll('.cbkm-tool')).find((b) => b.textContent === text) || null; },
};`;
export const READY = `!!document.getElementById('cbkm-root') && document.documentElement.getAttribute('data-cbkm') === 'ready'`;
const HL_COLOR = 'rgba(250, 204, 21, 0.45)';   // 与 content.js 里 HL_CSS 的 cbkmMark 一致

// ---------- 操作流程（按用户真实用法） ----------
export async function openPanel(page) {
  if (await page.ev('__t.host().dataset.panel === "open"')) return;
  await page.ev('__t.root().querySelector(".cbkm-launcher").click()');
  await page.wait('__t.host().dataset.panel === "open"', 2000, '面板打开');
}
export async function openConv(ctx, page, query) {
  await page.goto(`${ctx.base}/${query}`);
  await page.wait(READY, 15000, '脚本注入');
  await page.ev(HELPERS);
  await openPanel(page);
}
export async function selectAndMark(page, token, len) {
  await page.ev(`__t.show(${JSON.stringify(token)})`);
  await sleep(80);
  const quote = await page.ev(`__t.select(${JSON.stringify(token)}, ${len})`);
  await page.wait('__t.root().querySelector(".cbkm-selpop").style.display !== "none"', 2000, '选中后弹出标记工具条');
  await page.ev('(__t.root().querySelector(".cbkm-mark") || __t.root().querySelector(".cbkm-selpop")).click()');
  await page.wait('__t.root().querySelector(".cbkm-selpop").style.display === "none"', 2000, '点完后弹窗消失');
  await openPanel(page);
  return quote;
}
export async function hoverAndMark(page, token) {
  await page.ev(`__t.show(${JSON.stringify(token)})`);
  await page.ev('__t.clearSelection()');
  await sleep(100);
  const r = await page.ev(`__t.tokenRect(${JSON.stringify(token)})`);
  await page.mouse('mouseMoved', r.x, r.y - 3);
  await sleep(40);
  await page.mouse('mouseMoved', r.x, r.y);
  // 桌面版的整段操作已移至选文工具条，浏览器扩展仍使用旧入口。
  if (await page.ev('!!__t.root().querySelector(".cbkm-mark-paragraph")')) {
    if (await page.ev('!!__t.root().querySelector(".cbkm-hover") || !!__t.root().querySelector(".cbkm-selpop").offsetWidth')) throw Error('鼠标悬停时不应出现操作');
    await page.ev('__t.select('+JSON.stringify(token)+', 2)');
    await page.wait('__t.root().querySelector(".cbkm-mark-paragraph").offsetWidth>0',2000);
    await page.ev('__t.root().querySelector(".cbkm-mark-paragraph").click()');
    await openPanel(page);
    return;
  }
  await page.wait('__t.root().querySelector(".cbkm-hover").style.display !== "none"', 2000, '悬停时出现左侧 🔖');
  const hv = await page.ev('__t.rect(__t.root().querySelector(".cbkm-hover"))');
  await page.ev('__t.root().querySelector(".cbkm-hover").click()');
  await openPanel(page);
}
// 点面板里的某一条 → 等定位完成；面板会自动收起，之后再打开方便后续核对
export async function jumpTo(page, id, timeout = 20000) {
  await openPanel(page);
  await page.ev('delete __t.host().dataset.located');
  await page.ev(`__t.root().querySelector('.cbkm-item[data-id="${id}"]').click()`);
  await page.wait(`__t.host().dataset.located === "${id}"`, timeout, '定位完成');
  const closed = (await page.ev('__t.host().dataset.panel')) === 'closed';
  await openPanel(page);
  return closed;
}
export const toBottom = async (page) => { await page.ev('__t.scroller().scrollTop = 1e9'); await sleep(600); };
export const waitConv = (page, id) => page.wait(`__t.host().dataset.conv === "${id}"`, 3000, `脚本切换到对话 ${id}`);
// 轮询存储，直到满足条件（保存有 300ms 防抖，不能动作一做完就读）
async function waitStorage(ctx, pred) {
  for (let i = 0; i < 40; i++) {
    const d = (await ctx.readStorage()) || {};
    if (pred(d)) return d;
    await sleep(100);
  }
  return null;
}
async function run(ctx, label, fn) {
  const page = await ctx.newPage();
  try { await fn(page); } catch (e) { ctx.check(label, false, e.message); } finally { await page.close(); }
}

// ---------- 场景 ----------
export const scenarioBasic = (ctx) => run(ctx, '基础场景（新结构、12 轮、不虚拟）', async (page) => {
  const { check } = ctx;
  await openConv(ctx, page, '?conv=conv-basic&turns=12');
  check('1.1 脚本被注入到对话页（右侧出现 🔖 按钮）', await page.ev('__t.root().querySelector(".cbkm-launcher") !== null'));
  check('1.2 面板能打开，新对话里是空的', (await page.ev('__t.items().length')) === 0 && (await page.ev('__t.root().querySelector(".cbkm-empty").textContent')).includes('还没有标记'));

  const quote = await selectAndMark(page, '〔A1P2〕', 24);
  await page.wait('__t.items().length === 1', 2000, '面板出现第 1 条');
  const [item1] = await page.ev('__t.items()');
  check('1.3 选中文字 → 标记选文 → 面板出现条目（所选原文 + 对应的提问）', item1.text.includes(quote.slice(0, 12)) && item1.text.includes('第 2 个问题'), item1.text);
  check('1.4 原文被高亮，左侧出现 1 号角标', (await page.ev('__t.markCount()')) === 1 && (await page.ev('__t.badges()'))[0] === '🔖1', await page.ev('[__t.markCount(), __t.badges()]'));
  check('1.4a 高亮样式确实生效（算出来的背景色是标记黄）', (await page.ev('__t.hlStyle("〔A1P2〕")')) === HL_COLOR, await page.ev('__t.hlStyle("〔A1P2〕")'));
  await page.ev('__t.scroller().scrollTop = 0');
  await sleep(240);
  await openPanel(page);
  await page.wait('__t.items()[0].text.includes("第 2 轮回答")', 3000, '翻到顶部后显示轮次');
  check('1.4b 翻到过对话顶部后，条目能准确显示「第 2 轮回答」', true, (await page.ev('__t.items()[0].text')).slice(0, 40));

  await hoverAndMark(page, '〔A3P3〕');
  await page.wait('__t.items().length === 2', 2000, '面板出现第 2 条');
  const items = await page.ev('__t.items()');
  check('1.5 整段标记（第 4 轮），按对话顺序排在后面', items[1].text.includes('〔A3P3〕') && items[1].text.includes('第 4 轮回答') && items[0].id === item1.id, items.map((i) => i.text.slice(0, 16)));
  await page.mouse('mouseMoved', 5, 5);
  await hoverAndMark(page, '〔A3P3〕');
  check('1.5a 重复标记整段不加深高亮、不新增条目', await page.ev('__t.items().length === 2 && __t.markCount() === 2 && __t.root().querySelector(".cbkm-toast").textContent.includes("已经标记")'));
  await selectAndMark(page, '〔A1P2〕', 24);
  check('1.5b 相同选区也会去重', await page.ev('__t.items().length === 2 && __t.markCount() === 2'));
  await page.ev('__t.show("〔A3P3〕")');
  await sleep(200);
  check('1.5c 正文滚动收起面板并保留圆形入口', await page.ev(`__t.host().dataset.panel==="closed" && !!__t.root().querySelector(".cbkm-launcher").getClientRects().length`));
  await openPanel(page);
  await page.shot('01 面板与高亮.png');

  await toBottom(page);
  check('1.6 跳转前：滚到对话最底部，第 2 轮的原文不在视口里', !(await page.ev('__t.inViewport("〔A1P2〕")')));
  const closedAfterJump = await jumpTo(page, item1.id);
  check('1.7 点面板条目 → 自动跳回，标记处出现在视口里', await page.ev('__t.inViewport("〔A1P2〕")'), await page.ev('__t.tokenRect("〔A1P2〕")'));
  check('1.7b 跳转后面板自动收起，不挡住原文', closedAfterJump);
  check('1.8 跳到后原文闪烁高亮', await page.ev('__t.flash()'));
  await page.shot('02 跳转后闪烁高亮.png');

  // 持久化
  await page.reload();
  await page.wait(READY, 15000, '刷新后脚本重新注入');
  await page.ev(HELPERS);
  await openPanel(page);
  await page.wait('__t.items().length === 2', 3000, '刷新后条目恢复');
  check('2.1 刷新页面后 2 条标记都还在', true);
  const d = (await ctx.readStorage()) || {};
  check('2.2 存进存储里：conv-basic 有 2 条标记、24 条消息的顺序表', (d.marks?.['conv-basic'] || []).length === 2 && (d.order?.['conv-basic'] || []).length === 24,
    { marks: (d.marks?.['conv-basic'] || []).length, order: (d.order?.['conv-basic'] || []).length });
  check('2.3 刷新后原文高亮恢复', (await page.ev('__t.markCount()')) === 2, await page.ev('__t.markCount()'));

  // 原文被改动
  await page.ev('(function(){ var n = __t.node("〔A1P2〕"); n.parentElement.textContent = "〔A1P2〕这段话后来被整个改掉了，和原来完全不一样。"; })()');
  // 段落变短时 Chrome 可能调整滚动位置并触发面板收起。
  await sleep(300);
  await openPanel(page);
  const labelled = await page.wait('__t.items()[0].text.includes("原文有改动")', 3000, '条目标注原文有改动').then(() => true, () => false);
  check('3.1 回答原文被改动后，面板条目自动标注「原文有改动」', labelled, (await page.ev('__t.items()[0].text')).slice(0, 40));
  await toBottom(page);
  await jumpTo(page, item1.id);
  check('3.2 对不上原文时，仍能跳到那条回答', await page.ev('__t.inViewport("〔A1P2〕")') && (await page.ev('__t.flash()')));
  await page.ev('__mock.rebuild()');
  await sleep(800);
  await openPanel(page);
  check('3.3 原文恢复后，标注自动消失', !(await page.ev('__t.items()[0].text')).includes('原文有改动'));

  // 切换对话（页面不刷新，只改网址）
  await page.ev('history.pushState(null, "", "/c/conv-other")');
  await waitConv(page, 'conv-other');
  await page.wait('__t.items().length === 0', 3000, '切到别的对话后面板清空');
  check('4.1 网址切到另一个对话 → 面板只显示那个对话的标记（0 条）', true);
  await page.ev('history.pushState(null, "", "/c/conv-basic")');
  await waitConv(page, 'conv-basic');
  await page.wait('__t.items().length === 2', 3000, '切回后面板恢复');
  check('4.2 切回来 → 2 条标记恢复', true);

  // 还没有链接的新对话（网址是 /）
  await page.ev('history.pushState(null, "", "/")');
  await waitConv(page, 'new');
  await page.wait('__t.items().length === 0', 3000, '切到新对话');
  await selectAndMark(page, '〔A5P1〕', 30);
  await page.wait('__t.items().length === 1', 2000, '新对话里出现标记');
  check('5.1 还没有链接的新对话（网址为 /）也能标记', (await page.ev('__t.items()[0].text')).includes('第 6 个问题'));
  await page.ev('history.pushState(null, "", "/c/conv-migrated")');
  await waitConv(page, 'conv-migrated');
  const d2 = await waitStorage(ctx, (d) => (d.marks?.new || []).length === 0 && (d.marks?.['conv-migrated'] || []).length === 1);
  check('5.2 新对话拿到链接后，临时标记自动搬到该对话名下（并已存盘）', !!d2, d2 ? undefined : await ctx.readStorage());
  await page.wait('__t.items().length === 1', 3000, '搬迁后面板仍是 1 条');

  // 删除、清空
  await page.ev('history.pushState(null, "", "/c/conv-basic")');
  await waitConv(page, 'conv-basic');
  await page.wait('__t.items().length === 2', 3000, '回到 conv-basic');
  const second = (await page.ev('__t.items()'))[1];
  const del = await page.ev(`__t.rect(__t.root().querySelector('.cbkm-item[data-id="${second.id}"] .cbkm-del'))`);
  await page.click(del.x, del.y);
  await page.wait('__t.items().length === 1', 2000, '删除后剩 1 条');
  check('6.1 点条目上的 ✕ 删除该标记', (await page.ev('__t.items()[0].id')) === item1.id);
  await page.ev('__t.tool("清空").click()');
  check('6.2 第一次点「清空」先要求确认', (await page.ev('__t.tool("确认清空？")')) !== null);
  await page.ev('__t.tool("确认清空？").click()');
  await page.wait('__t.items().length === 0', 2000, '清空');
  const d3 = await waitStorage(ctx, (d) => (d.marks?.['conv-basic'] || []).length === 0);
  check('6.3 确认后清空，存储同步', !!d3);
});

export const scenarioProjects = (ctx) => run(ctx, '网页跨项目', async (page) => {
  const {check} = ctx;
  await openConv(ctx, page, 'g/g-p-one/c/cross-one');
  await selectAndMark(page, '〔A1P2〕', 24);
  const first = await page.ev('__t.items()[0].id');
  await waitStorage(ctx, (d) => d.marks?.['cross-one']?.length === 1);
  await openConv(ctx, page, 'g/g-p-two/c/cross-two');
  await selectAndMark(page, '〔A1P2〕', 24);
  const second = await page.ev('__t.items()[0].id');
  await page.ev('__t.root().querySelector(".cbkm-all").click()');
  await page.ev('__t.root().querySelectorAll(".cbkm-category-bulk[data-action=expand]").forEach(b=>b.click())');
  check('P1 两个项目中相同消息编号和选区都保留，全部对话有清空按钮', first !== second &&
    await page.ev(`__t.items().some(i => i.id === "${first}") && __t.items().some(i => i.id === "${second}") && !__t.tool("全部清空").hidden`));
  await page.ev(`__t.root().querySelector('[data-id="${first}"]').click()`);
  await page.wait(`location.pathname === "/g/g-p-one/c/cross-one" && document.getElementById("cbkm-root")?.dataset.located === "${first}"`, 12000, '跨项目定位');
  await page.ev(HELPERS);
  check('P2 完整导航保留项目路径，自动定位并高亮选区', await page.ev('__t.inViewport("〔A1P2〕") && __t.flash()'));
  await openPanel(page);
  await page.ev('__t.root().querySelector(".cbkm-all").click()');
  await page.ev(`__t.root().querySelector('[data-id="${second}"] .cbkm-del').click()`);
  check('P3 从全部对话删除另一项目的一条，当前标记仍在', !!await waitStorage(ctx, d => d.marks?.['cross-two']?.length === 0 && d.marks?.['cross-one']?.length === 1));
  const d = await ctx.readStorage();
  const marks = d.marks['cross-one'];
  marks.push({...marks[0], id:'old-copy'});
  await ctx.writeStorage(d);
  await page.reload();
  await page.wait(READY);
  await page.ev(HELPERS);
  await openPanel(page);
  check('P4 历史重复数据保留原记录，仅绘制一次', await page.ev('__t.items().length === 1 && __t.markCount() === 1') && (await ctx.readStorage()).marks['cross-one'].length === 2);
  const other = await ctx.newPage();
  try {
    await openConv(ctx, other, 'g/g-p-two/c/cross-two');
    await Promise.all([selectAndMark(page, '〔A3P3〕', 25), selectAndMark(other, '〔A3P3〕', 25)]);
    const both = await waitStorage(ctx, d => d.marks?.['cross-one']?.length === 3 && d.marks?.['cross-two']?.length === 1);
    check('P5 两个标签页同时标记不同项目，两个改动都保存', !!both);
    await page.ev('__t.root().querySelector(".cbkm-all").click()');
    await page.wait(`__t.root().querySelector('.cbkm-item[data-conv="cross-two"]')`, 3000, '另一标签页标记');
    check('P6 无需刷新就能在全部对话看到另一项目的新标记', true);
    await page.ev('__t.tool("全部清空").click()');
    check('P7 清空全部前需要确认', await page.ev('!!__t.tool("确认清空全部？") && __t.items().length >= 3'));
    await page.ev('__t.tool("确认清空全部？").click()');
    check('P8 确认后跨项目清空，存储和面板都为空', !!await waitStorage(ctx, d=>Object.values(d.marks).every(a=>!a.length)) && await page.ev('__t.items().length===0'));
  } finally { await other.close(); }
});

export const scenarioVirtual = (ctx) => run(ctx, '长对话场景（虚拟滚动、40 轮）', async (page) => {
  const { check } = ctx;
  await openConv(ctx, page, '?conv=conv-v&turns=40&virtual=1');
  const rendered = await page.ev('document.querySelectorAll("article[data-turn=assistant]").length');
  check('7.1 虚拟滚动模式下，40 轮里只有视口附近的几轮在 DOM 里', rendered > 0 && rendered < 40, rendered);
  await page.ev('__t.scroller().scrollTop = 2 * __mock.EST');
  await sleep(600);
  await selectAndMark(page, '〔A2P2〕', 20);
  await hoverAndMark(page, '〔A3P1〕');
  await page.wait('__t.items().length === 2', 2000, '虚拟滚动下出现 2 条');
  const items = await page.ev('__t.items()');
  check('7.2 虚拟滚动下两种标记方式都可用，并用「对应的提问」标明是哪轮（第 3、第 4 个问题）', items[0].text.includes('第 3 个问题') && items[1].text.includes('第 4 个问题'), items.map((i) => i.text.slice(0, 30)));
  await toBottom(page);
  check('7.3 滚到最底后，被标记的两轮已经不在 DOM 里', (await page.ev('__t.node("〔A2P2〕")')) === null && (await page.ev('__t.node("〔A3P1〕")')) === null);
  let t0 = Date.now();
  await jumpTo(page, items[0].id, 30000);
  check('7.4 点条目 → 自己翻回去找到并定位（按记录的位置比例）', await page.ev('__t.inViewport("〔A2P2〕")') && (await page.ev('__t.flash()')), `耗时 ${Date.now() - t0} ms`);

  // 抹掉位置记录，只靠「消息顺序表」一步步搜
  const d = await ctx.readStorage();
  delete d.marks['conv-v'][1].frac;
  await ctx.writeStorage(d);
  await ctx.resync(page);
  await toBottom(page);
  t0 = Date.now();
  await jumpTo(page, items[1].id, 60000);
  check('7.5 没有位置记录时，也能按消息顺序逐步搜寻找到', await page.ev('__t.inViewport("〔A3P1〕")') && (await page.ev('__t.flash()')), `耗时 ${Date.now() - t0} ms`);
  await page.shot('03 长对话定位.png');
});

export const scenarioLegacy = (ctx) => run(ctx, '旧版结构场景', async (page) => {
  const { check } = ctx;
  await openConv(ctx, page, '?conv=conv-legacy&layout=legacy&turns=8');
  check('8.1 旧版页面结构（没有 article）也能注入并识别对话', (await page.ev('document.querySelectorAll("article[data-turn]").length')) === 0 && (await page.ev('__t.items().length')) === 0);
  await selectAndMark(page, '〔A1P2〕', 24);
  await hoverAndMark(page, '〔A4P2〕');
  await page.wait('__t.items().length === 2', 2000, '旧版结构下出现 2 条');
  const items = await page.ev('__t.items()');
  check('8.2 旧版结构下两种标记方式都可用', items[0].text.includes('第 2 个问题') && items[1].text.includes('第 5 个问题'), items.map((i) => i.text.slice(0, 30)));
  await toBottom(page);
  await jumpTo(page, items[0].id);
  check('8.3 旧版结构下点条目能跳回并闪烁', await page.ev('__t.inViewport("〔A1P2〕")') && (await page.ev('__t.flash()')));
});

export const scenarioPlain = (ctx, plainBase) => run(ctx, '普通脚本场景', async (page) => {
  const { check } = ctx;
  await page.goto(`${plainBase}/?conv=conv-plain&plain=1&turns=6`);
  await page.wait(READY, 15000, '普通脚本方式注入');
  await page.ev(HELPERS);
  check('9.1 普通脚本方式只启动了一个实例', (await page.ev('document.querySelectorAll("#cbkm-root").length')) === 1 && (await page.ev('document.documentElement.getAttribute("data-cbkm")')) === 'ready');
  await openPanel(page);
  await selectAndMark(page, '〔A2P1〕', 20);
  await page.wait('__t.items().length === 1', 2000, '普通脚本下出现标记');
  await page.wait('Object.keys((JSON.parse(localStorage.getItem("cbkmData") || "{}").marks || {})).includes("conv-plain")', 3000, '写入 localStorage');
  const saved = JSON.parse(await page.ev('localStorage.getItem("cbkmData")') || '{}');
  check('9.2 不走扩展、当普通脚本加载时也能用（数据存 localStorage）', (saved.marks?.['conv-plain'] || []).length === 1);
});
