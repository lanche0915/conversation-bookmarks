/*
 * ChatGPT 对话标记跳转 —— content script
 *
 * 用法
 *   1. 选中文字后点「标记」「写想法」或「标记这段」，分别标记选文、给选文写想法或标记整段。
 *   2. 点右侧的 🔖 按钮打开面板，点任一条目 → 直接跳回那段原文并高亮。
 *
 * 实现要点
 *   - 不改动 ChatGPT 自己的 DOM：界面全在 Shadow DOM 里；原文高亮用 CSS Custom Highlight API。
 *   - 标记按「对话 id + 消息 id + 原文」记录；ChatGPT 重渲染后按原文重新定位。
 *   - 长对话里较早的轮次不在 DOM 中（滚过去才渲染），跳转时按已知顺序分段搜寻。
 *   - 同一份脚本认得两种页面：
 *       网页版   chatgpt.com：article[data-turn] / [data-message-author-role]，对话 id 在网址里；
 *       桌面版   app:// 壳页面：用回复的线程 ID 和侧栏定位对话，消息行的搜索键前缀仅代表轮次。
 *     桌面版由「桌面版/ChatGPT标记助手.mjs」通过调试通道注入，没有清单文件，所以高亮样式由脚本自己带上。
 */
(() => {
  'use strict';

  // ===== 常量 =====
  const HOST_ID = 'cbkm-root';
  const HL_MARK = 'cbkmMark';
  const HL_FLASH = 'cbkmFlash';
  const HL_FLASH_SOFT = 'cbkmFlashSoft';
  const DATA_KEY = 'cbkmData';
  const JUMP_KEY = 'cbkmJump';
  const THREAD = '[data-app-action-sidebar-thread-id]';
  const PROJECT = '[data-app-action-sidebar-project-id]';
  const LEGACY_QUOTE_LIMIT = 300;
  const URL_POLL_MS = 500;
  // 网页版的消息选择器；桌面版的消息行选择器
  const WEB_MSG_SEL = 'article[data-turn], [data-message-author-role]';
  const DESK_ROW_SEL = '[data-history-message-id]';
  // 原文高亮的样式（::highlight 规则必须挂在文档级样式表上，这里用构造式样式表挂上去）
  // 颜色只保存稳定的编号。旧版没有颜色字段，按原版黄显示。
  const COLORS = [
    ['01', '原版黄', '#FACC15', 0.45],
    ['03', '浅草绿', '#81D65A', 0.36],
    ['04', '薄荷绿', '#34D399', 0.31],
    ['05', '浅珊瑚红', '#FF5C5C', 0.32],
    ['08', '浅天蓝', '#44ADFF', 0.32],
    ['10', '薰衣草紫', '#A179FB', 0.33],
    ['12', '蓝灰色', '#8DA1BD', 0.35],
  ].map(([id, label, hex, alpha]) => {
    const rgb = hex.slice(1).match(/../g).map(part => parseInt(part, 16)).join(', ');
    const suffix = id === '01' ? '' : '-' + id;
    return {id, label, hex, rgb, alpha, mark: HL_MARK + suffix,
      flash: HL_FLASH + suffix, soft: HL_FLASH_SOFT + suffix};
  });
  const colorOf = id => COLORS.find(c => c.id === id) || COLORS[0];
  const currentColor = () => colorOf(S.data.settings.markColor);
  const HL_CSS = COLORS.map(c =>
    '::highlight(' + c.mark + ') { background-color: rgba(' + c.rgb + ', ' + c.alpha + '); }' +
    '::highlight(' + c.flash + ') { background-color: ' + c.hex + '; color:#111827; }' +
    '::highlight(' + c.soft + ') { background-color: rgba(' + c.rgb + ', 0.65); }'
  ).join('\n');

  // ===== 小工具 =====
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const uid = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
  const nextFrames = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  const safeParse = (s) => { try { return JSON.parse(s); } catch (e) { return null; } };
  const HL = typeof CSS !== 'undefined' && CSS.highlights ? CSS.highlights : null;
  const HAS_HIGHLIGHT = typeof Highlight !== 'undefined';
  const exitPolicy = typeof cbkmExitPolicy !== 'undefined' ? cbkmExitPolicy : null;
  const UNDO_KEY = 'cbkmBeforeSession';

  // ===== 状态 =====
  const S = {
    loaded: false,
    data: { marks: {}, order: {}, orderPos: {}, orderTop: {}, settings: {} },   // marks[对话id] = 标记数组；order[对话id] = [{ id, role }]（见过的消息顺序）；orderPos[对话id] = 上次看消息时滚到了多高；orderTop[对话id] = 是否翻到过对话顶部；settings = 用户偏好
    conv: null,                       // 当前对话 id
    showHighlight: true,
    panelOpen: false,
    all: false,
    pending: null,
    resolved: new Map(),              // 标记 id → { range, el }（当前已渲染出来的高亮）
    elCache: new WeakMap(),           // 消息元素 → Map(标记 id → Range)
    badges: new Map(),                // 标记 id → 页面上的序号角标
    selTarget: null,
    locating: false,
    rev: 0,          // 本地改动计数；和 savedRev 不一致说明还有改动没存盘
    savedRev: 0,
  };
  const ui = {};
  const lifetime = new AbortController();
  function listen(target, type, handler, options = {}) {
    const opts = typeof options === 'boolean' ? {capture: options} : options;
    target.addEventListener(type, handler, {...opts, signal: lifetime.signal});
  }
  let saveTimer = 0, moTimer = 0, scrollT = 0, flashT1 = 0, flashT2 = 0, toastT = 0;
  let scrollerCache = null;

  // ===== 桌面应用本地存储 =====
  let baseline;
  function decode(raw) {
    const d = typeof raw === 'string' ? safeParse(raw) : raw;
    return { marks: d?.marks || {}, order: d?.order || {}, orderPos: d?.orderPos || {}, orderTop: d?.orderTop || {}, settings: d?.settings || {}, routes: d?.routes || {} };
  }
  // 应用完全退出后页面已不存在。实时落盘防止异常退出丢数据，只有明确选择“不保存”才回退本次更改。
  function prepareSession() {
    if (!exitPolicy) return;
    const old = safeParse(localStorage.getItem(UNDO_KEY));
    if (old?.id === exitPolicy.id) return;
    if (old?.id && old.id === exitPolicy.discard && old.marks && old.routes) {
      const data = decode(localStorage.getItem(DATA_KEY));
      data.marks = old.marks;
      data.routes = old.routes;
      localStorage.setItem(DATA_KEY, JSON.stringify(data));
    }
    if (old) localStorage.removeItem(UNDO_KEY);
  }
  function saveBeforeEdit() {
    if (!exitPolicy) return true;
    try {
      if (safeParse(localStorage.getItem(UNDO_KEY))?.id !== exitPolicy.id) {
        const { marks, routes } = decode(localStorage.getItem(DATA_KEY));
        localStorage.setItem(UNDO_KEY, JSON.stringify({id: exitPolicy.id, marks, routes}));
      }
      return true;
    } catch { if (exitPolicy.always) return true; toast('本地空间不足，未能保留退出前的恢复记录'); return false; }
  }
  // 仅比较用户能编辑的内容。滚动、补齐原文和设置变化都不属于编辑。
  // 只上报“是否值得询问”，标记和想法留在应用本地。
  let reportEdit = false;
  function reportChanges(marks) {
    if (!exitPolicy || typeof window.cbkmEdited !== 'function') return;
    const before = safeParse(localStorage.getItem(UNDO_KEY));
    const entries = groups => Object.values(groups || {}).flat().map(m => [m.id, m.note || '', colorOf(m.color).id])
      .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
    const current = entries(marks);
    const changed = current.length > 0 && before?.id === exitPolicy.id &&
      JSON.stringify(current) !== JSON.stringify(entries(before.marks));
    window.cbkmEdited(exitPolicy.id + ':' + (changed ? '1' : '0'));
  }
  function saveEdit() {
    reportEdit = true;
    scheduleSave();
    if (exitPolicy) saveNow();
  }
  async function loadData() {
    const rev = S.rev;
    try {
      const raw = localStorage.getItem(DATA_KEY);
      if (rev !== S.rev) return;
      S.data = decode(raw);
      baseline = structuredClone(S.data);
    } catch { toast('本地标记读取失败，请刷新页面'); }
  }
  // 两个项目可以同时打开。只把本页相对上次读取有改动的记录写到最新数据上。
  function mergeChanges(base, local, latest) {
    const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
    for (const field of ['order', 'orderPos', 'orderTop', 'settings', 'routes']) {
      for (const key of new Set([...Object.keys(base[field]), ...Object.keys(local[field])])) {
        if (equal(base[field][key], local[field][key])) continue;
        if (Object.hasOwn(local[field], key)) latest[field][key] = local[field][key];
        else delete latest[field][key];
      }
    }
    for (const conv of new Set([...Object.keys(base.marks), ...Object.keys(local.marks)])) {
      const before = new Map((base.marks[conv] || []).map(m => [m.id, m]));
      const after = new Map((local.marks[conv] || []).map(m => [m.id, m]));
      const merged = new Map((latest.marks[conv] || []).map(m => [m.id, m]));
      for (const id of before.keys()) if (!after.has(id)) merged.delete(id);
      for (const [id, m] of after) {
        if (!before.has(id)) merged.set(id, m);
        else if (merged.has(id) && !equal(before.get(id), m)) {
          // 一扇窗口修正原文位置时，保留另一扇窗口刚输入的想法。
          const prev = before.get(id), target = merged.get(id);
          for (const key of Object.keys(m)) if (m[key] !== prev[key]) target[key] = m[key];
        }
      }
      if (merged.size || Object.hasOwn(local.marks, conv)) latest.marks[conv] = [...merged.values()];
      else delete latest.marks[conv];
    }
    return latest;
  }
  function scheduleSave() {
    if (lifetime.signal.aborted) return;
    S.rev++; clearTimeout(saveTimer); saveTimer = setTimeout(saveNow, 300);
  }
  async function persist() {
    if (!baseline) return false;
    if (S.rev === S.savedRev) return true;
    try {
      const raw = localStorage.getItem(DATA_KEY);
      const rev = S.rev;
      const local = structuredClone(S.data);
      const merged = mergeChanges(baseline, local, decode(raw));
      localStorage.setItem(DATA_KEY, JSON.stringify(merged));
      if (reportEdit) {
        reportEdit = false;
        try { reportChanges(merged.marks); } catch { /* 不影响本地保存 */ }
      }
      S.savedRev = rev;
      baseline = structuredClone(merged);
      S.data = rev === S.rev ? merged : mergeChanges(local, S.data, merged);
      S.showHighlight = S.data.settings.highlight !== false;
      refreshHighlights();
    } catch (e) { console.warn('[对话标记] 保存失败', e); toast('保存失败，请检查本地存储空间'); return false; }
    return true;
  }
  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    return persist();
  }
  const marksOf = (conv) => S.data.marks[conv] || (S.data.marks[conv] = []);
  const orderOf = (conv) => S.data.order[conv] || (S.data.order[conv] = []);

  // ===== 对话 id =====
  function convIdFromUrl(url) {
    const m = url.match(/^(?:https?:\/\/[^/]+)([^?#]*)/);
    const path = m ? m[1] : '/';
    const mm = path.match(/\/(?:c|chat)\/([A-Za-z0-9_-]+)/);
    return mm ? mm[1] : 'new';
  }
  const activeThread = () => firstVisible('[data-app-action-sidebar-thread-active="true"]');
  const sidebarId = (row) => row?.dataset.sidebarArchiveThreadId || row?.dataset.appActionSidebarThreadId?.split(':').pop();
  const paneIds = new WeakMap();
  // 桌面版会回收视野外的轮次。回答携带的线程 ID 在整个对话中保持不变。
  function currentConvId() {
    const pane = firstVisible('[data-thread-find-target="conversation"]');
    const row = firstVisible(DESK_ROW_SEL);
    if (!pane && !row && !desktop()) return convIdFromUrl(location.href);
    const response = firstVisible('[data-response-update-thread]');
    const thread = response?.dataset.responseUpdateThread || sidebarId(activeThread());
    if (pane && thread) paneIds.set(pane, thread);
    if (thread) return thread;
    if (pane && paneIds.has(pane)) return paneIds.get(pane);
    return convIdFromUrl(location.href);
  }

  // 旧版的同一对话可能散在很多轮次下。按侧栏记录或当前确实出现的消息合并，保留每条原始 ID。
  function reuniteTurns() {
    if (!desktop()) return;
    const { marks, order, routes, orderTop, orderPos } = S.data;
    const visible = new Set(getMessages().map(m => m.id));
    for (const key of Object.keys(marks)) {
      if (!marks[key].length) continue;
      const route = routes[key];
      const known = route?.archive || route?.thread?.split(':').pop();
      const target = known || (S.conv !== 'new' && marks[key].some(m => visible.has(m.mid)) ? S.conv : null);
      if (!target || key === target || target === 'new') continue;
      const list = marksOf(target);
      const ids = new Set(list.map(m => m.id));
      for (const m of marks[key]) if (!ids.has(m.id)) list.push(m);
      list.sort((a, b) => a.t - b.t);
      if (order[key]?.length) mergeOrder(orderOf(target), order[key], orderPos[key], orderPos[target]);
      if (orderTop[key]) orderTop[target] = true;
      if (orderPos[target] == null && orderPos[key] != null) orderPos[target] = orderPos[key];
      if (route && !routes[target]) routes[target] = route;
      for (const table of [marks, order, orderTop, orderPos, routes]) delete table[key];
      if (S.pending?.conv === key) S.pending.conv = target;
      scheduleSave();
    }
  }

  // ===== 找消息 =====
  const isVisible = (el) => !!(el && el.isConnected && el.getClientRects().length &&
    !el.closest('[data-app-shell-active-page="false"]') && (!el.checkVisibility || el.checkVisibility({ visibilityProperty: true })));
  function firstVisible(sel) {
    for (const el of document.querySelectorAll(sel)) if (isVisible(el)) return el;
    return null;
  }
  function messageIdOf(el) {
    const own = el.getAttribute('data-message-id');
    if (own) return own;
    const inner = el.querySelector('[data-message-id]');
    return inner ? inner.getAttribute('data-message-id') : null;
  }
  function roleOf(el) {
    const own = el.getAttribute('data-message-author-role') || el.getAttribute('data-turn');
    if (own) return own;
    const inner = el.querySelector('[data-message-author-role]');
    return inner ? inner.getAttribute('data-message-author-role') : '';
  }
  function bodyOf(el) {
    return el.matches('[data-message-author-role]') ? el : (el.querySelector('[data-message-author-role]') || el);
  }
  // 桌面版：角色写在这一行里的小标题上（给读屏软件用的「某某说」）；没有小标题时按有没有用户气泡判断
  function deskRole(row) {
    const heading = row.querySelector('[data-conversation-role]');
    if (heading) return heading.getAttribute('data-conversation-role') || '';
    return row.querySelector('[data-user-message-bubble]') ? 'user' : 'assistant';
  }
  // 页面里当前看得见的消息，按先后顺序。
  // 桌面版切换对话后，旧对话的 DOM 还留在页面里（只是不可见），所以一律只认看得见的
  function collectMessages() {
    const out = [];
    for (const node of document.querySelectorAll(WEB_MSG_SEL)) {
      const id = messageIdOf(node);
      const el = bodyOf(node);
      if (!id || !isVisible(el)) continue;
      out.push({ id, role: roleOf(node), el });
    }
    for (const row of document.querySelectorAll(DESK_ROW_SEL)) {
      if (!isVisible(row)) continue;
      out.push({ id: row.getAttribute('data-history-message-id'), role: deskRole(row), el: row });
    }
    return out;
  }
  // 同一个消息 id 可能有隐藏副本，优先取看得见的那个
  function dedupe(list) {
    const map = new Map();
    for (const rec of list) {
      const prev = map.get(rec.id);
      if (!prev || (!isVisible(prev.el) && isVisible(rec.el))) map.set(rec.id, rec);
    }
    return [...map.values()];
  }
  const getMessages = () => dedupe(collectMessages());
  const findMessage = (mid) => getMessages().find((m) => m.id === mid) || null;
  function messageFromNode(node) {
    const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : (node.nodeType === Node.ELEMENT_NODE ? node : null);
    if (!el) return null;
    const row = el.closest(DESK_ROW_SEL);   // 桌面版的消息行
    if (row) {
      const id = row.getAttribute('data-history-message-id');
      return id && isVisible(row) ? { id, role: deskRole(row), el: row } : null;
    }
    const hit = el.closest('[data-message-author-role], article[data-turn]');   // 网页版
    if (!hit) return null;
    const body = bodyOf(hit);
    const id = messageIdOf(hit) || messageIdOf(body);
    return id && isVisible(body) ? { id, role: roleOf(hit), el: body } : null;
  }
  const isStreamed = (el) => !!(el && (el.getAttribute('data-is-streaming') === 'true' || el.closest('[data-is-streaming="true"]')));

  // ===== 文本定位（把「第几个字」和 Range 互相换算） =====
  function textNodesOf(root) {
    const out = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
      acceptNode: (n) => (n.parentElement && n.parentElement.closest('script, style, noscript') ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
    });
    let n;
    while ((n = walker.nextNode())) out.push(n);
    return out;
  }
  function rootText(root) {
    let s = '';
    for (const n of textNodesOf(root)) s += n.data;
    return s;
  }
  // (container, offset) 这个点在 root 文本里是第几个字符
  function pointOffset(root, container, offset) {
    let count = 0;
    if (container.nodeType === Node.TEXT_NODE) {
      for (const node of textNodesOf(root)) {
        if (node === container) return count + offset;
        if (node.compareDocumentPosition(container) & Node.DOCUMENT_POSITION_FOLLOWING) count += node.data.length;
        else break;
      }
      return count;
    }
    const probe = document.createRange();
    probe.setStart(root, 0);
    probe.setEnd(container, offset);
    for (const node of textNodesOf(root)) {
      if (probe.intersectsNode(node)) count += node.data.length;
    }
    return count;
  }
  function offsetsToRange(root, s, e) {
    let count = 0, sn = null, so = 0, en = null, eo = 0;
    for (const node of textNodesOf(root)) {
      const len = node.data.length;
      if (!sn && count + len >= s) { sn = node; so = s - count; }
      if (count + len >= e) { en = node; eo = e - count; break; }
      count += len;
    }
    if (!sn || !en) return null;
    const r = document.createRange();
    r.setStart(sn, so);
    r.setEnd(en, eo);
    return r;
  }
  function normalizeWithMap(s) {
    let out = '';
    const map = [];
    for (let i = 0; i < s.length; i++) {
      if (/\s/.test(s[i])) continue;
      out += s[i];
      map.push(i);
    }
    return { out, map };
  }
  // 同一段原文出现多次时，选「前文」最吻合的那处
  function findBest(text, q, pre) {
    let best = -1, bestScore = -1, from = 0;
    for (let k = 0; k < 8; k++) {
      const i = text.indexOf(q, from);
      if (i < 0) break;
      let score = 0;
      const start = Math.max(0, i - pre.length);
      while (score < pre.length && text[start + score] === pre[score]) score++;
      if (score > bestScore) { bestScore = score; best = i; }
      from = i + 1;
    }
    return best;
  }
  // 根据标记里记的原文，在当前消息文本里找回位置
  function resolveOffsets(text, mk) {
    const len = mk.e - mk.s;
    if (len <= 0) return null;
    if (mk.s + len <= text.length && text.substr(mk.s, mk.q.length) === mk.q) return [mk.s, mk.e];
    const i = findBest(text, mk.q, mk.pre);
    if (i >= 0) return [i, Math.min(i + len, text.length)];
    const nq = mk.q.replace(/\s+/g, '');
    if (nq.length < 6) return null;
    const { out, map } = normalizeWithMap(text);
    const j = out.indexOf(nq);
    if (j >= 0) {
      const s = map[j];
      const e = map[j + nq.length - 1] + 1;
      return [s, Math.min(Math.max(e, s + len), text.length)];
    }
    const head = nq.slice(0, 24);
    if (head.length >= 8) {
      const k = out.indexOf(head);
      if (k >= 0) { const s = map[k]; return [s, Math.min(s + len, text.length)]; }
    }
    return null;
  }
  function resolveMarkOn(el, mk) {
    let cache = S.elCache.get(el);
    if (!cache) { cache = new Map(); S.elCache.set(el, cache); }
    const hit = cache.get(mk.id);
    if (hit) {
      // Range 是「活」的：原文节点被改动时它的端点会自己挪到父元素上，仍然算已连接，
      // 所以不能只看连接性，要核对里面的文字还是不是记下的原文
      const txt = hit.toString();
      if (hit.startContainer.isConnected && hit.endContainer.isConnected && txt.length >= mk.q.length && txt.slice(0, mk.q.length) === mk.q) return hit;
      cache.delete(mk.id);
    }
    const off = resolveOffsets(rootText(el), mk);
    if (!off) return null;
    const range = offsetsToRange(el, off[0], off[1]);
    if (!range) return null;
    cache.set(mk.id, range);
    if (off[0] !== mk.s || off[1] !== mk.e) { mk.s = off[0]; mk.e = off[1]; scheduleSave(); }
    return range;
  }

  // ===== 消息顺序表（长对话里旧轮次会滚出 DOM，靠它判断该往上还是往下找） =====
  const snippetOf = (el, n) => (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, n);
  function observeOrder() {
    const conv = S.conv;
    if (!conv) return;
    const cur = getMessages().map((m) => ({ id: m.id, role: m.role, t: m.role === 'user' ? snippetOf(m.el, 40) : undefined }));
    if (!cur.length) return;
    const sc = getScroller();
    const scrollable = !!sc && sc.scrollHeight > sc.clientHeight + 1;
    const frac = scrollable ? sc.scrollTop / (sc.scrollHeight - sc.clientHeight) : 0;
    const last = S.data.orderPos[conv];
    const changed = mergeOrder(orderOf(conv), cur, frac, last);
    // 翻到过对话最顶部（或整个对话一屏就放得下），才算数得清「这是第几轮回答」
    if (!S.data.orderTop[conv] && (!scrollable || sc.scrollTop <= 4)) { S.data.orderTop[conv] = true; scheduleSave(); }
    if (changed || typeof last !== 'number' || Math.abs(last - frac) > 0.05) {
      S.data.orderPos[conv] = frac;
      scheduleSave();
    }
  }
  // 把当前 DOM 里看到的一段连续消息，合并进已知顺序表；返回是否有新增
  function mergeOrder(ex, cur, frac, lastFrac) {
    const pos = new Map(ex.map((m, i) => [m.id, i]));
    if (cur.every((m) => pos.has(m.id))) return false;
    if (!ex.length) { ex.push(...cur); return true; }
    let first = -1, last = -1;
    cur.forEach((m, i) => { if (pos.has(m.id)) { if (first < 0) first = i; last = i; } });
    if (first < 0) {
      // 一个都不认识：在顶部就放前面、在底部就放后面；否则和上次看到的位置比，这次更靠上就放前面
      const atTop = frac <= 0.002, atBottom = frac >= 0.998;
      const before = atTop && !atBottom ? true : atBottom && !atTop ? false : typeof lastFrac === 'number' && frac < lastFrac;
      if (before) ex.unshift(...cur); else ex.push(...cur);
      return true;
    }
    const out = [];
    let k = 0;
    if (first > 0) {
      const anchor = pos.get(cur[first].id);
      out.push(...ex.slice(0, anchor), ...cur.slice(0, first));
      k = anchor;
    }
    for (let i = first; i <= last; i++) {
      const m = cur[i];
      if (pos.has(m.id)) {
        const p = pos.get(m.id);
        while (k < p) out.push(ex[k++]);
        if (k === p) { out.push(ex[k++]); }
        else out.push(m);
      } else {
        out.push(m);
      }
    }
    if (last < cur.length - 1) out.push(...cur.slice(last + 1));
    while (k < ex.length) out.push(ex[k++]);
    ex.length = 0;
    ex.push(...out);
    return true;
  }
  function roundOf(mid, conv) {
    const order = orderOf(conv);
    const i = order.findIndex((m) => m.id === mid);
    if (i < 0) return 0;
    let r = 0;
    for (let k = 0; k <= i; k++) if (order[k].role === 'assistant') r++;
    return r;
  }
  // 旧版允许反复标记同一位置。只合并显示，保留原始记录，直到用户主动删除这组标记。
  const markKey = (m) => JSON.stringify([m.mid, m.s, m.e, m.q]);
  function uniqueMarks(conv) {
    const seen = new Set();
    return marksOf(conv).filter((m) => {
      const key = markKey(m);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
  function sortedMarks(conv = S.conv) {
    const idx = new Map(orderOf(conv).map((m, i) => [m.id, i]));
    return uniqueMarks(conv).sort((a, b) => {
      const ia = idx.has(a.mid) ? idx.get(a.mid) : 1e9;
      const ib = idx.has(b.mid) ? idx.get(b.mid) : 1e9;
      return ia - ib || a.s - b.s || a.t - b.t;
    });
  }

  // ===== 滚动容器 =====
  function getScroller() {
    if (scrollerCache && scrollerCache.isConnected && scrollerCache !== document) return scrollerCache;
    // 从第一条看得见的消息往上找（桌面版里页面还留着不可见的旧对话，不能随便拿一条）
    const first = getMessages()[0];
    let p = first ? first.el.parentElement : null;
    while (p && p !== document.body) {
      const cs = getComputedStyle(p);
      if (/(auto|scroll)/.test(cs.overflowY) && p.scrollHeight > p.clientHeight + 1) { scrollerCache = p; return p; }
      p = p.parentElement;
    }
    return document.scrollingElement || document.documentElement;
  }
  function scrollByTo(elOrRect) {
    const sc = getScroller();
    const top = elOrRect.getBoundingClientRect ? elOrRect.getBoundingClientRect().top : elOrRect.top;
    sc.scrollTo({ top: sc.scrollTop + top - sc.getBoundingClientRect().top - sc.clientHeight * 0.3, behavior: 'instant' });
  }
  function waitRender(maxMs = 600) {
    return new Promise((resolve) => {
      let settled = false, t1 = 0;
      const t2 = setTimeout(fin, maxMs);
      function fin() { if (settled) return; settled = true; mo.disconnect(); clearTimeout(t1); clearTimeout(t2); resolve(); }
      const mo = new MutationObserver(() => { clearTimeout(t1); t1 = setTimeout(fin, 80); });
      mo.observe(document.body, { childList: true, subtree: true, characterData: true });
      nextFrames().then(() => { t1 = setTimeout(fin, 60); });
    });
  }
  // 目标消息相对当前可见消息的位置：方向(-1 上 / +1 下 / 0 判断不了) 和相隔几条消息
  function directionOf(mid) {
    const order = orderOf(S.conv);
    const pos = new Map(order.map((m, i) => [m.id, i]));
    const ti = pos.get(mid);
    if (ti === undefined) return { dir: 0, dist: 0 };
    let min = Infinity, max = -1;
    for (const m of getMessages()) {
      const k = pos.get(m.id);
      if (k !== undefined) { if (k < min) min = k; if (k > max) max = k; }
    }
    if (max < ti) return { dir: 1, dist: ti - max };
    if (min > ti) return { dir: -1, dist: min - ti };
    return { dir: 0, dist: 0 };
  }
  // 目标消息不在 DOM 里：先按记录的位置比例跳，再按顺序表分段搜寻
  async function seekMessage(mk, conv) {
    const sc = getScroller();
    if (!sc) return null;
    const maxScroll = () => sc.scrollHeight - sc.clientHeight;
    if (typeof mk.frac === 'number' && maxScroll() > 0) {
      sc.scrollTo({ top: mk.frac * maxScroll(), behavior: 'instant' });
      await waitRender(700);
      const m = findMessage(mk.mid);
      if (m) return m;
    }
    let lastDir = 0;
    const hits = { up: 0, down: 0 };   // 顶、底各撞到几次
    // 以实际内容高度估算最多往返两次的搜索步数，不用固定轮数截断很长的对话。
    const steps = Math.ceil(4 * sc.scrollHeight / Math.max(sc.clientHeight, 1)) + 12;
    for (let i = 0; i < steps; i++) {
      if (!S.loaded || currentConvId() !== conv) return null;
      observeOrder();                       // 把这一步新渲染出来的消息记入顺序表
      const { dir: d, dist } = directionOf(mk.mid);
      let dir = d;
      if (dir === 0) dir = lastDir || (typeof mk.frac === 'number' && mk.frac * maxScroll() > sc.scrollTop ? 1 : -1);
      // 某一边已经确认到头了，就只可能往另一边找；两边都到头则放弃
      if (dir < 0 && hits.up) dir = 1;
      if (dir > 0 && hits.down) dir = -1;
      if (dir < 0 ? hits.up : hits.down) break;
      // 离得远就迈大步（按平均每条消息的高度估），相邻时走小步，避免跨过去
      const avg = orderOf(S.conv).length ? sc.scrollHeight / orderOf(S.conv).length : 0;
      const step = clamp(dist * avg, sc.clientHeight * 0.8, sc.clientHeight * 6);
      const before = sc.scrollTop;
      sc.scrollTo({ top: before + dir * step, behavior: 'instant' });
      lastDir = dir;
      await waitRender(500);
      let m = findMessage(mk.mid);
      if (m) return m;
      if (Math.abs(sc.scrollTop - before) < 2) {
        // 撞到顶或底了：旧内容可能是滚过去才懒加载的，等一下
        const h = sc.scrollHeight;
        await sleep(1200);
        m = findMessage(mk.mid);
        if (m) return m;
        if (sc.scrollHeight !== h) continue;       // 等到了新内容，继续同方向
        const edge = dir < 0 ? 'up' : 'down';
        if (++hits[edge] >= 2) break;
        lastDir = -dir;                            // 掉头
      }
    }
    return findMessage(mk.mid);
  }
  async function locate(mk) {
    if (S.locating) return false;
    const conv = S.conv;
    S.locating = true;
    ui.host.dataset.busy = '1';
    try {
      let m = findMessage(mk.mid);
      if (!m) { toast('正在翻找这段原文…', true); m = await seekMessage(mk, conv); }
      if (!S.loaded || currentConvId() !== conv) return false;
      if (!m) { toast('没找到这段原文所在的对话，可能已被删除'); return false; }
      scrollByTo(m.el);
      await waitRender(400);
      if (!S.loaded || currentConvId() !== conv) return false;
      m = findMessage(mk.mid) || m;
      let range = resolveMarkOn(m.el, mk);
      for (let i = 0; i < 4 && !range; i++) { await sleep(150); range = resolveMarkOn(m.el, mk); }
      if (!S.loaded) return false;
      let fallback = null;   // 原文对不上时：按原来的字符位置就近找，并高亮它所在的段落
      if (range) {
        scrollByTo(range.getBoundingClientRect());
        await waitRender(300);
        const m2 = findMessage(mk.mid);
        if (m2) range = resolveMarkOn(m2.el, mk) || range;
      } else {
        const approx = approxRange(m.el, mk);
        if (approx) {
          scrollByTo(approx.getBoundingClientRect());
          await waitRender(300);
          const m2 = findMessage(mk.mid) || m;
          range = resolveMarkOn(m2.el, mk);
          const block = approx.startContainer.parentElement;
          if (block && m2.el.contains(block)) fallback = wholeRange(block);
        }
      }
      if (!S.loaded || currentConvId() !== conv) return false;
      flash(range || fallback || wholeRange(m.el), mk.color);
      toast(range ? '已定位到标记的原文' : '已跳到原文原来的位置（原文有改动，未能精确高亮）');
      ui.host.dataset.located = mk.id;
      return true;
    } finally {
      S.locating = false;
      delete ui.host.dataset.busy;
    }
  }
  function wholeRange(el) {
    const r = document.createRange();
    r.selectNodeContents(el);
    return r;
  }
  // 原文对不上时，按标记里记的字符位置在当前文本里取一个字的位置，用来就近滚动
  function approxRange(el, mk) {
    const text = rootText(el);
    if (!text.length) return null;
    const s = clamp(mk.s, 0, text.length - 1);
    return offsetsToRange(el, s, Math.min(s + 1, text.length));
  }
  function clearFlash() {
    clearTimeout(flashT1);
    clearTimeout(flashT2);
    for (const c of COLORS) { HL?.delete(c.flash); HL?.delete(c.soft); }
  }
  function flash(range, id) {
    if (!HL || !HAS_HIGHLIGHT) return;
    clearFlash();
    const c = colorOf(id);
    const highlight = new Highlight(range);
    highlight.priority = 1;
    HL.set(c.flash, highlight);
    flashT1 = setTimeout(() => {
      HL.delete(c.flash);
      if (range.startContainer.isConnected) HL.set(c.soft, highlight);
    }, 700);
    flashT2 = setTimeout(() => HL.delete(c.soft), 2200);
  }

  // ===== 高亮刷新 =====
  function refreshHighlights() {
    if (!S.loaded || !ui.host) return;
    const live = new Map();
    const msgs = getMessages();
    if (S.showHighlight) {
      const idx = new Map(msgs.map((m) => [m.id, m]));
      for (const mk of uniqueMarks(S.conv)) {
        const m = idx.get(mk.mid);
        if (!m || isStreamed(m.el)) continue;
        const range = resolveMarkOn(m.el, mk);
        if (range) live.set(mk.id, { range, el: m.el, color: colorOf(mk.color) });
      }
    }
    S.resolved = live;
    if (HL && HAS_HIGHLIGHT) {
      const ranges = new Map(COLORS.map(c => [c, []]));
      for (const info of live.values()) ranges.get(info.color).push(info.range);
      for (const [c, group] of ranges) {
        if (group.length) HL.set(c.mark, new Highlight(...group));
        else HL.delete(c.mark);
      }
    }
    syncColorButton();
    renderBadges();
    updateLauncher();
    applyTheme();
    // 面板开着时，只有条目的「已定位 / 原文有改动 / 未渲染」状态或文字变了才重画，避免闪烁
    if (S.panelOpen) {
      const present = new Set(msgs.map((m) => m.id));
      const sig = panelSig(present);
      if (sig !== S.panelSig) renderPanel(sig, present);
    }
  }
  function fullRefresh() {
    observeOrder();
    refreshHighlights();
  }
  function addMark(msg, range) {
    checkConv();
    if (!isVisible(msg.el) || !msg.el.contains(range.commonAncestorContainer)) return;
    const root = msg.el;
    const text = rootText(root);
    const [s, e] = trimBounds(text, pointOffset(root, range.startContainer, range.startOffset),
      pointOffset(root, range.endContainer, range.endOffset));
    if (!(e > s)) { toast('这段选不了，换个选法试试'); return null; }
    const list = marksOf(S.conv);
    for (const mark of list) {
      if (mark.mid !== msg.id) continue;
      const bounds = resolveOffsets(text, mark);
      if (!bounds) continue;
      const [start, end] = trimBounds(text, ...bounds);
      if (start === s && end === e) { toast('这段已经标记过了'); return mark; }
    }
    // 这条回答对应的提问（往前最近的一条用户消息），面板里用它帮人认出是哪一轮
    function askFor(m) {
      if (m.role === 'user') return null;
      const list = getMessages();
      const i = list.findIndex((x) => x.id === m.id);
      for (let k = (i < 0 ? list.length : i) - 1; k >= 0; k--) {
        if (list[k].role === 'user') return snippetOf(list[k].el, 40);
      }
      return null;
    }
    const quote = text.slice(s, e);
    const sc = getScroller();
    const frac = sc && sc.scrollHeight > sc.clientHeight ? sc.scrollTop / (sc.scrollHeight - sc.clientHeight) : 0;
    const mk = { id: uid(), color: currentColor().id, mid: msg.id, role: msg.role, s, e, q: quote, pre: text.slice(Math.max(0, s - 30), s), t: Date.now(), frac: Math.round(frac * 1000) / 1000, ask: askFor(msg) };
    if (!saveBeforeEdit()) return;
    list.push(mk);
    rememberRoute();
    saveEdit();
    fullRefresh();
    toast(`已标记（本对话共 ${uniqueMarks(S.conv).length} 个）`);
    return mk;
  }
  function trimBounds(text, start, end) {
    while (start < end && /\s/.test(text[start])) start++;
    while (end > start && /\s/.test(text[end - 1])) end--;
    return [start, end];
  }
  function removeMark(conv, mk) {
    if (!saveBeforeEdit()) return;
    closeEditor();
    S.data.marks[conv] = marksOf(conv).filter((m) => markKey(m) !== markKey(mk));
    if (!marksOf(conv).length) delete S.data.routes[conv];
    saveEdit();
    fullRefresh();
    toast('已删除这个标记');
  }
  function clearAll() {
    if (!saveBeforeEdit()) return;
    closeEditor();
    for (const conv of panelGroups()) {
      S.data.marks[conv] = [];
      delete S.data.routes[conv];
    }
    saveEdit();
    fullRefresh();
    toast(S.all ? '已清空所有对话的标记' : '已清空本对话的标记');
  }

  // ===== 跨项目跳转 =====
  const desktop = () => location.protocol === 'app:' || !!document.querySelector(THREAD + ', ' + DESK_ROW_SEL);
  const threadMatches = (el, conv) => el.dataset.sidebarArchiveThreadId === conv ||
    el.dataset.appActionSidebarThreadId.split(':').pop() === conv;
  const projectOf = (el) => el?.closest('[data-sidebar-project-container-id]')?.querySelector(PROJECT);
  function rememberRoute() {
    const conv = S.conv;
    if (conv === 'new' || !marksOf(conv).length) return;
    const old = S.data.routes[conv];
    let route;
    if (desktop()) {
      const rows = Array.from(document.querySelectorAll(THREAD));
      const row = rows.find((el) => threadMatches(el, conv)) ||
        rows.find((el) => el.dataset.appActionSidebarThreadActive === 'true' && isVisible(el));
      if (!row) return;
      const project = projectOf(row);
      route = {
        thread: row.dataset.appActionSidebarThreadId, archive: row.dataset.sidebarArchiveThreadId,
        title: (row.dataset.appActionSidebarThreadTitle || row.dataset.threadTitle || row.ariaLabel || '').slice(0, 90),
        project: project?.dataset.appActionSidebarProjectId,
        label: project?.dataset.appActionSidebarProjectLabel?.slice(0, 80),
      };
    } else {
      if (convIdFromUrl(location.href) !== conv) return;
      const path = location.pathname;
      const slug = path.match(/^\/g\/([^/]+)\//)?.[1];
      const label = slug && Array.from(document.querySelectorAll('a[href]')).find((el) =>
        el.pathname === '/g/' + slug + '/project')?.textContent?.trim();
      route = { path, title: document.title.replace(/^ChatGPT\s*[-–—]\s*/, '').slice(0, 90),
        label: label?.slice(0, 80) || slug?.replace(/^g-p-[a-f0-9]{16,}-?/, '') || (slug ? '项目' : '') };
    }
    if (JSON.stringify(route) !== JSON.stringify(old)) { S.data.routes[conv] = route; scheduleSave(); }
  }
  function groupName(conv, current = true) {
    const route = S.data.routes[conv];
    const title = route?.title && route.title !== 'ChatGPT' ? route.title :
      S.data.order[conv]?.find((m) => m.role === 'user' && m.t)?.t || '对话 ' + conv.slice(-8);
    return [current && conv === S.conv ? '当前' : '', route?.label, title].filter(Boolean).join(' · ');
  }
  function cancelJump() {
    S.pending = null;
    try { sessionStorage.removeItem(JUMP_KEY); } catch {}
  }
  function resumeJump() {
    const req = S.pending;
    if (!req) return;
    if (Date.now() > req.until) {
      cancelJump();
      toast('未能打开目标对话，请确认项目和对话仍可访问');
      return;
    }
    if (S.conv !== req.conv || S.locating || !getMessages().length ||
        Date.now() < req.ready) return;
    const mk = marksOf(req.conv).find((m) => m.id === req.id);
    cancelJump();
    if (mk) locate(mk);
  }
  async function openDesktop(req, route) {
    const find = () => {
      const rows = Array.from(document.querySelectorAll(THREAD));
      return rows.find((el) => el.dataset.appActionSidebarThreadId === route?.thread) ||
        rows.find((el) => threadMatches(el, req.conv) || (route?.archive && el.dataset.sidebarArchiveThreadId === route.archive));
    };
    const project = route?.project && Array.from(document.querySelectorAll(PROJECT))
      .find((el) => el.dataset.appActionSidebarProjectId === route.project);
    if (project?.dataset.appActionSidebarProjectCollapsed === 'true') {
      project.click();
      await waitRender();
    }
    // 某些版本将项目里的旧对话收在「显示全部」后面。
    for (let i = 0; i < 12 && S.pending === req; i++) {
      const row = find();
      if (row) { row.click(); return; }
      if (i === 3 && route?.project) {
        const list = Array.from(document.querySelectorAll('[data-app-action-sidebar-project-list-id]'))
          .find((el) => el.dataset.appActionSidebarProjectListId === route.project);
        const more = Array.from(list?.querySelectorAll('button,[role="button"]') || []).find((el) =>
          !el.closest(THREAD) && /^(显示全部|显示更多|查看更多|展开全部|show (all|more))$/i.test(el.textContent.trim()));
        more?.click();
      }
      await sleep(150);
    }
    if (S.pending === req) toast('侧栏里没找到「' + groupName(req.conv) + '」，请在一分钟内手动打开，助手会接着定位。', true);
  }
  async function jumpToMark(conv, mk) {
    cancelJump();
    if (conv === S.conv) { await locate(mk); return; }
    if (conv === 'new') { toast('这条标记还没有可用的对话链接'); return; }
    if (S.rev !== S.savedRev && !(await saveNow())) return;
    const route = S.data.routes[conv];
    const req = { conv, id: mk.id, until: Date.now() + 60000, ready: Date.now() + 350 };
    S.pending = req;
    toast('正在打开目标对话…', true);
    if (desktop()) { await openDesktop(req, route); return; }
    // 只允许当前站点上的对话路径，不保存查询串。完整导航后由当前标签页接续定位。
    const path = route?.path || '/c/' + encodeURIComponent(conv);
    const url = new URL(path, location.origin);
    if (url.origin !== location.origin || convIdFromUrl(url.href) !== conv ||
        !/^\/(?:g\/[^/]+\/)?(?:c|chat)\/[\w-]+\/?$/.test(url.pathname)) {
      cancelJump(); toast('对话地址不可用，请重新打开原对话'); return;
    }
    try {
      sessionStorage.setItem(JUMP_KEY, JSON.stringify(req));
      location.assign(url.pathname);
    } catch { cancelJump(); toast('无法跳转，请检查浏览器是否允许本地存储'); }
  }

  // ===== 界面 =====
  const UI_CSS = `
:host{all:initial;position:relative;z-index:2147483600;--bg:#fff;--fg:#1f2937;--muted:#6b7280;--line:#e5e7eb;--hover:#f3f4f6;--danger:#dc2626;--chip:#fde68a;--chipfg:#783508;--shadow:0 6px 24px rgba(0,0,0,.18)}
:host([data-theme="dark"]){--bg:#1f1f1f;--fg:#f3f4f6;--muted:#9ca3af;--line:#374151;--hover:#2d2d2d;--danger:#f87171;--chip:#b45309;--chipfg:#fef3c7;--shadow:0 6px 24px rgba(0,0,0,.5)}
*,*::before,*::after{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif}
button{font:inherit;color:inherit;cursor:pointer;background:none;border:0;padding:0}
.cbkm-launcher{position:fixed;touch-action:none;user-select:none;-webkit-app-region:no-drag;cursor:grab;opacity:1;transition:opacity 100ms ease;width:44px;height:44px;border-radius:22px;border:1px solid var(--line);background:var(--bg);color:var(--fg);box-shadow:var(--shadow);font-size:20px;display:flex;align-items:center;justify-content:center;z-index:2}
.cbkm-launcher:hover{background:var(--hover)}
:host([data-panel=closed]) .cbkm-launcher[data-idle=true]:not(:hover):not(:focus-visible){opacity:.30;transition-duration:650ms}
.cbkm-launcher[data-dragging=true]{cursor:grabbing;z-index:7}
.cbkm-launcher .cbkm-count{pointer-events:none}
@media(prefers-reduced-motion:reduce){.cbkm-launcher{transition:none}}
.cbkm-count{position:absolute;top:-5px;right:-5px;min-width:18px;height:18px;padding:0 5px;border-radius:9px;background:var(--danger);color:#fff;font-size:11px;line-height:18px;text-align:center;font-weight:600}
.cbkm-panel{position:fixed;-webkit-app-region:no-drag;background:var(--bg);color:var(--fg);border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow);display:none;flex-direction:column;overflow:auto;z-index:2}
:host([data-panel="open"]) .cbkm-panel{display:flex}
.cbkm-head{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;padding:10px 10px 8px 14px;border-bottom:1px solid var(--line)}
.cbkm-title{font-size:14px;font-weight:600;display:flex;align-items:center;gap:6px}
.cbkm-title .cbkm-count{position:static;background:var(--chip);color:var(--chipfg)}
.cbkm-tools{display:flex;gap:4px}
.cbkm-tool{border:1px solid var(--line);background:transparent;color:var(--muted);font-size:12px;padding:3px 8px;border-radius:8px}
.cbkm-tool:hover{background:var(--hover);color:var(--fg)}
.cbkm-tool[data-warn="1"]{color:var(--danger);border-color:var(--danger)}
.cbkm-tabs{display:flex;gap:4px;margin:9px 12px 3px;padding:3px;background:var(--hover);border-radius:10px}
.cbkm-tabs button{flex:1;padding:5px;font-size:12px;color:var(--muted);border-radius:8px}
.cbkm-tabs button[aria-pressed=true]{background:var(--bg);color:var(--fg);font-weight:600;box-shadow:0 1px 3px #0002}
.cbkm-group{padding:9px 10px 4px;font-size:12px;font-weight:600;color:var(--fg);overflow-wrap:anywhere;border-top:1px solid var(--line)}
.cbkm-group:first-child{border-top:0}
.cbkm-list{flex:1 1 auto;min-height:0;overflow-y:auto;padding:6px}
.cbkm-item{display:flex;align-items:flex-start;gap:10px;padding:8px 10px;border-radius:10px;cursor:pointer}
.cbkm-item:hover{background:var(--hover)}
.cbkm-num{flex:0 0 22px;height:22px;border-radius:11px;background:var(--chip);color:var(--chipfg);font-size:12px;font-weight:700;line-height:22px;text-align:center;margin-top:1px}
.cbkm-body{flex:1;min-width:0}
.cbkm-meta{font-size:11px;color:var(--muted);margin-bottom:2px}
.cbkm-snip{font-size:13px;line-height:1.45;color:var(--fg);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden;word-break:break-all}
.cbkm-del{flex:0 0 auto;color:var(--muted);font-size:13px;padding:2px 6px;border-radius:6px;opacity:0}
.cbkm-item:hover .cbkm-del{opacity:1}
.cbkm-del:hover{color:var(--danger);background:rgba(220,38,38,.12)}
.cbkm-empty{padding:18px 14px;font-size:13px;color:var(--muted);line-height:1.6;white-space:pre-line}
.cbkm-foot{flex:0 0 auto;padding:8px 14px 11px;border-top:1px solid var(--line);font-size:11px;line-height:1.5;color:var(--muted)}
.cbkm-selpop{position:fixed;z-index:3;padding:3px 5px;border-radius:20px;background:var(--bg);border:1px solid var(--line);color:var(--fg);font-size:13px;box-shadow:var(--shadow);display:none;align-items:center;white-space:nowrap;gap:3px}
.cbkm-selpop button{padding:0 11px;height:30px;border-radius:16px;font-weight:500}
.cbkm-selpop button:hover,.cbkm-selpop button:focus-visible{background:var(--hover)}
.cbkm-selpop span{width:1px;height:14px;background:var(--line)}
.cbkm-selpop .cbkm-color{display:flex;align-items:center;justify-content:center;gap:7px;padding:0 10px 0 8px}
.cbkm-color::before,.cbkm-swatch::before{content:"";background:var(--ink);border-radius:50%;box-shadow:inset 0 0 0 1px #00000012;width:16px;height:16px}
.cbkm-color::after{content:"";width:5px;height:5px;transform:translateY(-2px) rotate(45deg);border:solid var(--muted);border-width:0 1.5px 1.5px 0}
.cbkm-color[aria-expanded=true]{background:var(--hover)}
.cbkm-color[aria-expanded=true]::after{transform:translateY(1px) rotate(225deg)}
.cbkm-palette{position:fixed;display:flex;align-items:center;gap:2px;z-index:8;border-radius:24px;background:var(--bg);color:var(--fg);border:1px solid var(--line);padding:6px 8px;box-shadow:var(--shadow);pointer-events:auto;-webkit-app-region:no-drag}
.cbkm-palette[hidden]{display:none}
.cbkm-swatch{position:relative;display:grid;place-items:center;width:29px;height:29px;border-radius:50%}
.cbkm-swatch::before{width:21px;height:21px}
.cbkm-swatch:hover::before,.cbkm-swatch:focus-visible::before{transform:scale(1.12)}
.cbkm-swatch[aria-pressed=true]{box-shadow:inset 0 0 0 1.5px color-mix(in srgb,var(--ink) 72%,var(--fg))}
.cbkm-swatch[aria-pressed=true]::after{content:"";position:absolute;border:solid #172033;border-width:0 2px 2px 0;width:6px;height:11px;transform:translateY(-1px) rotate(45deg)}
.cbkm-item[data-color],.cbkm-badge[data-color],.cbkm-editor[data-color]{--chip:color-mix(in srgb,var(--ink) 44%,white);--chipfg:#192436}
:host([data-theme=dark]) :is(.cbkm-item,.cbkm-badge,.cbkm-editor)[data-color]{--chip:color-mix(in srgb,var(--ink) 40%,#1b1d21);--chipfg:#fff}
.cbkm-num{box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--ink) 50%,transparent)}
.cbkm-num:hover,.cbkm-num:focus-visible,.cbkm-num[aria-expanded=true]{outline:2px solid var(--ink);outline-offset:2px}
.cbkm-item[data-color] .cbkm-note.filled{border-left-color:var(--ink);background:color-mix(in srgb,var(--ink) 13%,transparent)}
.cbkm-editor[data-color] .cbkm-context{border-left-color:var(--ink)}
.cbkm-badge{position:fixed;z-index:1;height:20px;padding:0 6px;border-radius:10px;background:var(--chip);color:var(--chipfg);font-size:12px;font-weight:600;display:none;align-items:center;box-shadow:0 1px 3px rgba(0,0,0,.25)}
.cbkm-toast{position:fixed;left:50%;top:64px;transform:translateX(-50%);z-index:4;max-width:70vw;padding:8px 14px;border-radius:10px;background:rgba(17,17,17,.92);color:#fff;font-size:13px;display:none;box-shadow:var(--shadow)}
.cbkm-panel{width:min(384px,calc(100vw - 16px));max-height:78vh}
.cbkm-head{flex-wrap:wrap;gap:6px}
.cbkm-settings[aria-expanded=true]{background:var(--hover);color:var(--fg)}
.cbkm-prefs{padding:12px 14px;border-bottom:1px solid var(--line);font-size:13px;line-height:1.5}
.cbkm-prefs strong{font-weight:600}
.cbkm-prefs label{display:flex;align-items:center;gap:7px;cursor:pointer;margin-top:8px}
.cbkm-prefs input{margin:0;accent-color:var(--fg);width:15px;height:15px}
.cbkm-prefs small{display:block;color:var(--muted);font-size:11px;margin-top:8px}
.cbkm-list,.cbkm-editor textarea{overscroll-behavior:contain}
.cbkm-note{display:block;text-align:left;font-size:12px;color:var(--muted);margin-top:6px;line-height:1.6;max-width:100%;overflow-wrap:anywhere;white-space:pre-wrap}
.cbkm-note.filled{font-size:13px;width:100%;color:var(--fg);padding:4px 8px;border-left:3px solid var(--chip);background:color-mix(in srgb,var(--chip) 16%,transparent);border-radius:0 6px 6px 0}
.cbkm-note.filled::before{content:"我的想法";display:block;font-size:11px;font-weight:600;color:var(--muted)}
.cbkm-note:hover{color:var(--chipfg);background:var(--chip);border-radius:5px}
.cbkm-foot{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px;flex-wrap:wrap}
.cbkm-foot>span{margin-right:auto}
.cbkm-quit{padding:6px 10px;border:1px solid var(--line);border-radius:8px;font-size:12px;color:var(--fg)}
.cbkm-quit:enabled:hover{color:var(--danger);border-color:currentColor}
.cbkm-quit:disabled{opacity:.6;cursor:wait}
.cbkm-export,.cbkm-done{font-size:12px;font-weight:600;background:var(--fg);color:var(--bg);padding:7px 12px;border-radius:8px}
.cbkm-export:disabled{opacity:.45;cursor:default}
.cbkm-export:enabled:hover,.cbkm-done:hover{opacity:.82}
.cbkm-editor{position:fixed;z-index:5;display:grid;gap:9px;width:min(328px,calc(100vw - 16px));max-height:calc(100vh - 16px);overflow:auto;padding:12px 14px;border-radius:14px;border:1px solid var(--line);background:var(--bg);color:var(--fg);box-shadow:var(--shadow);font-size:13px}
.cbkm-editor[hidden]{display:none}
.cbkm-editor label{font-weight:600}
.cbkm-context{border-left:3px solid var(--chip);padding-left:8px;color:var(--muted);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cbkm-editor textarea{color:inherit;background:var(--bg);border:1px solid var(--line);border-radius:8px;padding:8px 10px;font-size:14px;line-height:1.55;height:min(96px,34vh);width:100%;resize:none;user-select:text}
.cbkm-editor textarea:focus{outline:2px solid var(--chip);outline-offset:0}
.cbkm-actions{display:flex;gap:8px;align-items:center;justify-content:space-between;font-size:11px;color:var(--muted)}
.cbkm-actions [role=status][data-error]{color:var(--danger)}
.cbkm-key{font:inherit;color:var(--fg);background:var(--hover);border:1px solid var(--line);border-radius:6px;padding:4px;cursor:pointer}
.cbkm-actions [role=status]{flex:1;min-width:0;line-height:1.45}
`;
  function h(tag, cls, text) {
    const d = document.createElement(tag);
    if (cls) d.className = cls;
    if (text != null) d.textContent = text;
    return d;
  }
  function applyTheme() {
    const dark = document.documentElement.classList.contains('dark') || matchMedia('(prefers-color-scheme: dark)').matches;
    const t = dark ? 'dark' : 'light';
    if (ui.host.dataset.theme !== t) ui.host.dataset.theme = t;
  }
  function tint(element, color) {
    if (element.dataset.color === color.id) return;
    element.dataset.color = color.id;
    element.style.setProperty('--ink', color.hex);
  }
  function syncColorButton() {
    const c = currentColor();
    tint(ui.color, c);
    ui.color.title = '标记颜色 · ' + c.label;
    ui.color.setAttribute('aria-label', ui.color.title);
  }
  function closePalette() {
    ui.palette.hidden = true;
    ui.anchor?.setAttribute('aria-expanded', 'false');
    ui.anchor = null;
    ui.colorTarget = null;
  }
  function togglePalette(anchor, target = null) {
    const wasOpen = ui.anchor === anchor;
    closePalette();
    if (wasOpen) return;
    ui.anchor = anchor;
    ui.colorTarget = target;
    anchor.setAttribute('aria-expanded', 'true');
    const color = target ? colorOf(target.color) : currentColor();
    const menu = ui.palette;
    menu.setAttribute('aria-label', target ? '修改此条标记的颜色' : '选择标记颜色');
    for (const option of menu.children) option.setAttribute('aria-pressed', String(option.dataset.color === color.id));
    menu.hidden = false;
    const rect = anchor.getBoundingClientRect();
    const side = target ? rect.left - 6 : rect.right - menu.offsetWidth;
    const below = rect.bottom + 10, above = rect.top - menu.offsetHeight - 10;
    const up = !target && ui.selPop.dataset.above === 'true';
    const top = above >= 8 && (up || below + menu.offsetHeight > innerHeight - 8) ? above : below;
    menu.style.left = clamp(side, 6, Math.max(6, innerWidth - menu.offsetWidth - 6)) + 'px';
    menu.style.top = clamp(top, 6, Math.max(6, innerHeight - menu.offsetHeight - 6)) + 'px';
  }
  function setMarkColor(conv, mk, color) {
    if (colorOf(mk.color) === color || !saveBeforeEdit()) return;
    const key = markKey(mk);
    for (const entry of marksOf(conv)) {
      if (markKey(entry) === key) entry.color = color.id;
    }
    clearFlash();
    saveEdit();
    refreshHighlights();
  }
  function buildPalette() {
    const menu = ui.palette = h('div', 'cbkm-palette');
    menu.hidden = true;
    menu.setAttribute('role', 'group');
    menu.addEventListener('mousedown', e => e.preventDefault());
    for (const c of COLORS) {
      const option = h('button', 'cbkm-swatch');
      tint(option, c);
      option.title = c.label;
      option.setAttribute('aria-label', c.label);
      option.addEventListener('click', () => {
        const target = ui.colorTarget;
        closePalette();
        if (target) {
          const mk = marksOf(target.conv).find(m => m.id === target.id);
          if (mk) setMarkColor(target.conv, mk, c);
        } else {
          S.data.settings.markColor = c.id;
          syncColorButton();
          scheduleSave();
          saveNow();
        }
      });
      menu.appendChild(option);
    }
    ui.shadow.appendChild(menu);
    ui.color = h('button', 'cbkm-color');
    ui.color.setAttribute('aria-expanded', 'false');
    ui.color.addEventListener('click', () => togglePalette(ui.color));
    ui.selPop.append(h('span'), ui.color);
    ui.list.addEventListener('scroll', closePalette, {passive:true});
    listen(window, 'pointerdown', e => {
      const path = e.composedPath();
      if (path.includes(menu)) return;
      if (!path.includes(ui.anchor)) closePalette();
      if (!path.includes(ui.selPop) && path.includes(ui.host)) hideSelPop();
    }, true);
  }
  // 悬浮球位置属于界面偏好，独立于标记的保存和撤销。
  function setupLauncher() {
    const ball = ui.launcher, panel = ui.panel;
    const key = DATA_KEY + '.launcher';
    const idleMs = 60000;
    let position = null, drag = null, suppressClick = false, timer;
    try {
      const saved = safeParse(localStorage.getItem(key));
      if (Number.isFinite(saved?.x) && Number.isFinite(saved?.y)) position = saved;
    } catch { /* 本地存储不可用时仍可在当前窗口拖动 */ }

    function wake() {
      clearTimeout(timer);
      delete ball.dataset.idle;
      if (S.panelOpen || drag) return;
      timer = setTimeout(() => { ball.dataset.idle = 'true'; }, idleMs);
    }
    function bounds() {
      const w = document.documentElement.clientWidth, h = document.documentElement.clientHeight;
      const dx = Math.max(0, w - ball.offsetWidth), dy = Math.max(0, h - ball.offsetHeight);
      const x = Math.min(8, dx / 2), y = Math.min(8, dy / 2);
      return {x, y, width:dx - 2*x, height:dy - 2*y};
    }
    function placePanel() {
      if (!S.panelOpen || !panel.isConnected) return;
      const rect = ball.getBoundingClientRect();
      const w = document.documentElement.clientWidth, h = document.documentElement.clientHeight;
      const pad = 8, gap = 10;
      panel.style.maxWidth = Math.max(0, w - 2*pad) + 'px';
      const pw = panel.offsetWidth;
      const left = rect.left - gap - pw, right = rect.right + gap;
      const beside = left >= pad || right + pw <= w - pad;
      const above = rect.top - gap - pad, below = h - rect.bottom - gap - pad;
      // 窄窗口中，侧面放不下时，优先在上下空间较多的一侧展开。
      const limit = beside ? '' : Math.min(h * 0.78, Math.max(0, above, below)) + 'px';
      if (panel.style.maxHeight !== limit) panel.style.maxHeight = limit;
      const ph = panel.offsetHeight;
      const x = beside ? (left >= pad ? left : right) : (rect.left + rect.right - pw) / 2;
      const y = beside ? (rect.top + rect.bottom - ph) / 2 :
        (below >= above ? rect.bottom + gap : rect.top - gap - ph);
      panel.style.left = clamp(x, pad, Math.max(pad, w - pw - pad)) + 'px';
      panel.style.top = clamp(y, pad, Math.max(pad, h - ph - pad)) + 'px';
    }
    function layout() {
      const b = bounds();
      const x = position ? b.width * clamp(position.x, 0, 1) : Math.max(0, b.width - 6);
      const y = position ? b.height * clamp(position.y, 0, 1) : b.height / 2;
      ball.style.left = Math.round(b.x + x) + 'px';
      ball.style.top = Math.round(b.y + y) + 'px';
      placePanel();
    }
    function move(e) {
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (!drag.moved && Math.hypot(dx, dy) < 5) return;
      if (!drag.moved) {
        drag.moved = true;
        ball.dataset.dragging = 'true';
        closePalette();
        hideSelPop();
      }
      const b = bounds();
      position = {
        x: b.width ? clamp((drag.left + dx - b.x) / b.width, 0, 1) : 0.5,
        y: b.height ? clamp((drag.top + dy - b.y) / b.height, 0, 1) : 0.5
      };
      layout();
    }
    function finish(e) {
      if (!drag || (e.pointerId != null && e.pointerId !== drag.id)) return;
      if (e.type === 'pointerup') move(e);
      const {id, moved} = drag;
      drag = null;
      suppressClick = moved;
      delete ball.dataset.dragging;
      if (ball.hasPointerCapture(id)) ball.releasePointerCapture(id);
      if (moved) {
        try { localStorage.setItem(key, JSON.stringify(position)); }
        catch { toast('未能记住悬浮球位置，本窗口仍可使用'); }
      }
      wake();
    }
    listen(ball, 'pointerdown', e => {
      if (drag || !e.isPrimary || e.button !== 0) return;
      e.preventDefault();
      const rect = ball.getBoundingClientRect();
      suppressClick = false;
      drag = {id:e.pointerId, x:e.clientX, y:e.clientY, left:rect.left, top:rect.top, moved:false};
      ball.setPointerCapture(e.pointerId);
      wake();
    });
    listen(ball, 'pointermove', e => drag ? move(e) : wake());
    for (const type of ['pointerup','pointercancel','lostpointercapture']) listen(ball, type, finish);
    listen(window, 'blur', finish);
    for (const type of ['pointerenter','pointerleave','focus','blur']) listen(ball, type, wake);
    listen(ball, 'click', e => {
      if (suppressClick && e.detail) { suppressClick = false; e.stopPropagation(); return; }
      setPanel(!S.panelOpen);
    });
    listen(window, 'resize', layout);
    const observer = new ResizeObserver(placePanel);
    observer.observe(panel);
    lifetime.signal.addEventListener('abort', () => { clearTimeout(timer); observer.disconnect(); }, {once:true});
    ui.placePanel = placePanel;
    ui.panelChanged = () => {
      ball.setAttribute('aria-expanded', String(S.panelOpen));
      wake();
      placePanel();
    };
    layout();
    wake();
  }
  function buildUi() {
    // 原文高亮的样式挂在文档上。用构造式样式表，不受页面内容安全策略限制（网页版和桌面版通用）
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(HL_CSS);
      ui.highlightSheet = sheet;
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    } catch (e) { console.warn('[对话标记] 高亮样式没能挂上', e); }
    const host = h('div');
    host.id = HOST_ID;
    host.dataset.version = '3.2.1';
    const shadow = host.attachShadow({ mode: 'open' });
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(UI_CSS);
      shadow.adoptedStyleSheets = [sheet];
    } catch (e) {
      const st = document.createElement('style');
      st.textContent = UI_CSS;
      shadow.appendChild(st);
    }
    ui.host = host; ui.shadow = shadow;

    ui.launcher = h('button', 'cbkm-launcher', '🔖');
    ui.launcher.title = '单击查看标记，按住拖动悬浮球';
    ui.launcher.setAttribute('aria-label', '对话标记');
    ui.launcher.appendChild(ui.count = h('span', 'cbkm-count', '0'));
    shadow.appendChild(ui.launcher);

    ui.panel = h('div', 'cbkm-panel');
    const head = h('div', 'cbkm-head');
    const title = h('div', 'cbkm-title');
    title.appendChild(document.createTextNode('🔖 对话标记'));
    title.appendChild(ui.pcount = h('span', 'cbkm-count', '0'));
    head.appendChild(title);
    const tools = h('div', 'cbkm-tools');
    ui.hlBtn = h('button', 'cbkm-tool', '高亮：开');
    ui.hlBtn.title = '显示 / 隐藏原文上的高亮';
    ui.clearBtn = h('button', 'cbkm-tool', '清空');
    ui.clearBtn.title = '删除本对话的全部标记';
    const closeBtn = h('button', 'cbkm-tool', '✕');
    closeBtn.title = '收起面板';
    ui.settings = h('button', 'cbkm-tool cbkm-settings', '设置');
    ui.settings.title = '设置退出时是否询问保存';
    ui.settings.setAttribute('aria-expanded', 'false');
    tools.append(ui.hlBtn, ui.settings, ui.clearBtn, closeBtn);
    head.appendChild(tools);
    ui.list = h('div', 'cbkm-list');
    ui.list.addEventListener('click', onListClick);
    const tabs = h('div', 'cbkm-tabs');
    ui.current = h('button', 'cbkm-current', '当前对话');
    ui.all = h('button', 'cbkm-all', '全部对话');
    for (const btn of [ui.current, ui.all]) {
      btn.addEventListener('click', () => { S.all = btn === ui.all; renderPanel(); ui.list.scrollTop = 0; });
      tabs.appendChild(btn);
    }
    ui.foot = h('div', 'cbkm-foot');
    ui.scope = h('span');
    ui.export = h('button', 'cbkm-export', '保存为 Markdown');
    ui.export.addEventListener('click', exportMarkdown);
    ui.quit = h('button', 'cbkm-quit', '退出助手');
    ui.quit.title = '按退出时的保存设置处理标记和想法，ChatGPT 继续运行。';
    ui.quit.addEventListener('click', requestQuit);
    ui.foot.append(ui.scope, ui.export, ui.quit);
    host.cbkmExit = {
      sync: syncExitSetting,
      take: id => {
        if (id !== ui.change?.id || ui.change.sent) return;
        ui.change.sent = true;
        return ui.change.always;
      },
      requested: id => Boolean(id && id === ui.quitId),
      prepare: async () => {
        if (ui.pendingExport) return 'export';
        if (ui.status.hasAttribute('data-error') && ui.editing) return 'storage';
        return S.rev === S.savedRev || await saveNow() ? 'ready' : 'storage';
      },
      cancel: cancelQuit,
      dispose,
    };
    listen(window, 'cbkm-export-result', exportResult);
    ui.panel.append(head, buildSettings(), tabs, ui.list, ui.foot);
    shadow.appendChild(ui.panel);
    ui.hlBtn.addEventListener('click', () => {
      S.showHighlight = !S.showHighlight;
      S.data.settings.highlight = S.showHighlight;
      scheduleSave();
      refreshHighlights();
      renderPanel();
    });
    ui.clearBtn.addEventListener('click', onClearClick);
    closeBtn.addEventListener('click', () => setPanel(false));

    ui.selPop = h('div', 'cbkm-selpop');
    ui.selPop.setAttribute('role', 'group');
    ui.selPop.setAttribute('aria-label', '选文操作');
    const mark = h('button', 'cbkm-mark', '标记');
    const withNote = h('button', 'cbkm-mark-note', '写想法');
    const paragraph = h('button', 'cbkm-mark-paragraph', '标记这段');
    mark.title = '只标记选中的文字';
    withNote.title = '标记选中的文字并写想法';
    paragraph.title = '标记选中文字所在的完整段落';
    ui.selPop.append(mark, h('span'), withNote, h('span'), paragraph);
    ui.selPop.addEventListener('mousedown', e => e.preventDefault());
    ui.selPop.addEventListener('click', e => {
      if (![mark, withNote, paragraph].includes(e.target)) return;
      const selection = S.selTarget;
      hideSelPop();
      if (!selection) return;
      const {msg, range} = selection;
      if (range.collapsed || !msg.el.contains(range.commonAncestorContainer) ||
          isStreamed(msg.el) || messageFromNode(range.startContainer)?.id !== msg.id) return;
      const target = e.target === paragraph ? paragraphRange(range, msg.el) : range;
      if (target) markRange(msg, target, e.target === withNote);
      else toast('没有找到段落，请重新选中文字');
    });
    shadow.appendChild(ui.selPop);
    buildPalette();
    buildEditor();

    ui.toast = h('div', 'cbkm-toast');
    shadow.appendChild(ui.toast);

    (document.body || document.documentElement).appendChild(host);
    setupLauncher();
  }
  function buildSettings() {
    ui.prefs = h('div', 'cbkm-prefs');
    ui.prefs.hidden = true;
    ui.prefs.append(h('strong', '', '退出时保存标记和想法'));
    ui.choices = [];
    for (const [value, title] of [['ask','每次退出时询问'], ['always','以后都保存，不再询问']]) {
      const choice = h('input');
      choice.type = 'radio';
      choice.name = 'cbkm-exit-mode';
      choice.value = value;
      choice.checked = !!exitPolicy?.always === (value === 'always');
      const label = h('label');
      label.append(choice, document.createTextNode(title));
      ui.prefs.append(label);
      ui.choices.push(choice);
      choice.addEventListener('change', e => {
        if (!e.isTrusted || !choice.checked || ui.change || !exitPolicy) return;
        const id = uid();
        ui.change = {id, always:value === 'always'};
        for (const option of ui.choices) option.disabled = true;
        ui.quit.disabled = true;
        ui.prefStatus.textContent = '正在保存设置…';
        const fail = () => syncExitSetting(exitPolicy.always, 'failed', id);
        ui.change.timer = setTimeout(fail, 5000);
        try { window.cbkmExitSetting(id); } catch { fail(); }
      });
    }
    ui.prefStatus = h('small');
    ui.prefStatus.setAttribute('role','status');
    ui.prefs.append(ui.prefStatus);
    ui.settings.addEventListener('click', () => {
      ui.prefs.hidden = !ui.prefs.hidden;
      ui.settings.setAttribute('aria-expanded', String(!ui.prefs.hidden));
      if (!ui.prefs.hidden && !ui.change) readExitSetting();
      ui.placePanel();
    });
    return ui.prefs;
  }
  function readExitSetting() {
    const connected = exitPolicy && typeof window.cbkmExitSetting === 'function';
    for (const choice of ui.choices) choice.disabled = !connected;
    ui.prefStatus.textContent = connected ? '更改立即生效，不影响 Markdown 导出。' : '请双击桌面的「ChatGPT」后再设置。';
    if (connected) window.cbkmExitSetting('read');
  }
  function syncExitSetting(always, status, id) {
    if (!exitPolicy || typeof always !== 'boolean') return;
    exitPolicy.always = always;
    if (ui.change && ui.change.id !== id) return;
    if (ui.change) {
      clearTimeout(ui.change.timer);
      ui.change = null;
      ui.quit.disabled = false;
      ui.prefStatus.textContent = status === 'saved' ? '已保存，当前会话生效。' : '设置未能保存，请重试。';
    }
    for (const choice of ui.choices) {
      choice.checked = always === (choice.value === 'always');
      choice.disabled = false;
    }
  }
  function requestQuit(event) {
    if (!event.isTrusted || ui.quitId) return;
    if (ui.pendingExport) return toast('请先完成或取消 Markdown 保存');
    if (typeof window.cbkmQuitAssistant !== 'function') return dispose();
    ui.quitId = uid();
    ui.quit.disabled = true;
    ui.quit.textContent = '退出中…';
    ui.quitTimeout = setTimeout(() => cancelQuit('offline'), 8000);
    try { window.cbkmQuitAssistant(ui.quitId); }
    catch { cancelQuit('offline'); }
  }
  function cancelQuit(reason) {
    clearTimeout(ui.quitTimeout);
    ui.quitId = null;
    ui.quit.disabled = false;
    ui.quit.textContent = '退出助手';
    const messages = {
      export: '请先完成或取消 Markdown 保存',
      storage: '有更改未能保留，请检查本地存储后重试',
    };
    toast(messages[reason] || '助手未响应，请重试');
  }
  function dispose() {
    if (lifetime.signal.aborted) return;
    if (S.rev !== S.savedRev) saveNow();
    S.loaded = false;
    lifetime.abort();
    cancelJump();
    ui.observer?.disconnect();
    clearInterval(ui.poll);
    for (const timer of [saveTimer, moTimer, scrollT, flashT1, flashT2, toastT,
      ui.clearTimer, ui.editing?.timer, ui.quitTimeout, ui.pendingExport?.timer, ui.change?.timer]) clearTimeout(timer);
    clearFlash();
    for (const c of COLORS) HL?.delete(c.mark);
    if (ui.highlightSheet) document.adoptedStyleSheets = document.adoptedStyleSheets.filter(s => s !== ui.highlightSheet);
    delete ui.host.cbkmExit;
    ui.host.remove();
    document.documentElement.removeAttribute('data-cbkm');
  }
  function buildEditor() {
    const editor = ui.editor = h('div', 'cbkm-editor');
    editor.hidden = true;
    editor.setAttribute('role', 'dialog');
    editor.setAttribute('aria-label', '我的想法');
    const label = h('label', '', '我的想法');
    label.htmlFor = 'cbkm-thought';
    ui.context = h('div', 'cbkm-context');
    ui.input = h('textarea');
    ui.input.id = label.htmlFor;
    ui.input.placeholder = '记下此刻的想法…';
    ui.status = h('span');
    ui.status.setAttribute('role', 'status');
    const done = h('button', 'cbkm-done', '完成');
    ui.key = h('select', 'cbkm-key');
    ui.key.setAttribute('aria-label', '设置完成快捷键');
    ui.key.title = '选择完成快捷键，Shift + Enter 始终换行';
    ui.key.add(new Option('Enter 完成', 'enter'));
    ui.key.add(new Option('Ctrl + Enter 完成', 'ctrl'));
    ui.key.addEventListener('change', () => {
      S.data.settings.noteKey = ui.key.value;
      scheduleSave();
      saveNow();
      ui.input.focus({ preventScroll: true });
    });
    const actions = h('div', 'cbkm-actions');
    actions.append(ui.status, ui.key, done);
    editor.append(label, ui.context, ui.input, actions);
    ui.shadow.appendChild(editor);
    done.addEventListener('click', closeEditor);
    ui.input.addEventListener('input', editNote);
    for (const type of ['keydown', 'keypress', 'keyup', 'input', 'paste', 'copy', 'cut']) {
      editor.addEventListener(type, e => {
        e.stopPropagation();
        if (type !== 'keydown' || e.isComposing || e.keyCode === 229 || e.target !== ui.input) return;
        const finish = e.key === 'Enter' && !e.shiftKey && !e.altKey &&
          (e.ctrlKey || e.metaKey || ui.key.value === 'enter');
        if (e.key === 'Escape' || finish) {
          e.preventDefault();
          closeEditor();
        }
      });
    }
    // 捕获阶段处理，侧栏和编辑器即使拦截冒泡也能收起面板。原点击仍交给 ChatGPT。
    listen(window, 'pointerdown', e => {
      const path = e.composedPath();
      if (path.includes(editor) || path.includes(ui.palette)) return;
      if (S.panelOpen && !path.includes(ui.panel) && !path.includes(ui.launcher)) setPanel(false);
      else if (ui.editing) closeEditor();
    }, true);
    // 桌面版的内嵌对话是独立页面，父页面收不到它的 pointerdown。
    listen(window, 'blur', () => {
      if (!S.panelOpen && !ui.editing) return;
      setTimeout(() => {
        if (S.loaded && !ui.pendingExport && document.activeElement?.matches('webview, iframe')) setPanel(false);
      }, 0);
    });
    listen(window, 'resize', closeEditor);
  }
  function markRange(msg, range, writeNote) {
    const rect = Array.from(range.getClientRects()).reverse().find(r => r.top < innerHeight && r.bottom > 0)
      || range.getBoundingClientRect();
    const mk = addMark(msg, range);
    if (!mk) return;
    window.getSelection()?.removeAllRanges();
    if (writeNote) {
      setPanel(false);
      openEditor(S.conv, mk, rect);
    }
  }
  function openEditor(conv, mk, rect) {
    hideSelPop();
    tint(ui.editor, colorOf(mk.color));
    ui.editing = { conv, id: mk.id };
    ui.context.textContent = snippet(mk.q);
    ui.input.value = mk.note || '';
    ui.key.value = S.data.settings.noteKey === 'ctrl' ? 'ctrl' : 'enter';
    ui.status.textContent = 'Shift + Enter 换行';
    delete ui.status.dataset.error;
    ui.editor.hidden = false;
    const w = ui.editor.offsetWidth, ht = ui.editor.offsetHeight;
    const panel = ui.panel.getBoundingClientRect();
    const x = !S.panelOpen ? rect.left : panel.left >= w + 18 ? panel.left - w - 10 : panel.right + 10;
    const y = S.panelOpen ? rect.top : rect.bottom + ht + 16 < innerHeight ? rect.bottom + 8 : rect.top - ht - 8;
    ui.editor.style.left = clamp(x, 8, Math.max(8, innerWidth - w - 8)) + 'px';
    ui.editor.style.top = clamp(y, 8, Math.max(8, innerHeight - ht - 8)) + 'px';
    ui.input.focus({ preventScroll: true });
    ui.input.setSelectionRange(ui.input.value.length, ui.input.value.length);
  }
  function editNote() {
    const edit = ui.editing;
    if (!edit) return;
    const mk = marksOf(edit.conv).find(m => m.id === edit.id);
    if (!mk || (!edit.changed && !saveBeforeEdit())) {
      ui.status.textContent = mk ? '本地空间不足，请先复制想法' : '标记已删除，请先复制想法';
      ui.status.dataset.error = '1';
      return;
    }
    edit.changed = true;
    mk.note = ui.input.value;
    reportEdit = true;
    scheduleSave();
    ui.status.textContent = '正在保留…';
    clearTimeout(edit.timer);
    edit.timer = setTimeout(async () => {
      const value = ui.input.value;
      const ok = await saveNow();
      if (ui.editing !== edit || ui.input.value !== value) return;
      ui.status.textContent = ok ? '已保留在标记中' : '保存失败，请先复制想法';
      ui.status.toggleAttribute('data-error', !ok);
    }, 220);
  }
  function closeEditor() {
    const edit = ui.editing;
    if (!edit) return;
    clearTimeout(edit.timer);
    ui.editing = null;
    ui.editor.hidden = true;
    if (edit.changed) saveNow();
  }

  function markdownFor(groups) {
    const lines = ['# ChatGPT 对话标记', ''];
    const messages = new Map(getMessages().map(m => [m.id, m.el]));
    const singleLine = s => s.replace(/\s+/g, ' ').trim();
    for (const { conv, marks } of groups) {
      if (!marks.length) continue;
      lines.push('## ' + singleLine(groupName(conv, false)), '');
      marks.forEach((mk, index) => {
        let quote = mk.q;
        const legacy = quote.length === LEGACY_QUOTE_LIMIT && mk.e - mk.s > quote.length;
        if (legacy && conv === S.conv && messages.has(mk.mid)) {
          const text = rootText(messages.get(mk.mid));
          if (text.length >= mk.e && text.startsWith(quote, mk.s)) quote = text.slice(mk.s, mk.e);
        }
        lines.push('### 标记 ' + (index + 1), '', ...quote.split(/\r\n?|\n/).map(line => '> ' + line), '');
        if (legacy && quote.length === LEGACY_QUOTE_LIMIT) lines.push('（旧版仅保留了前 300 个字符）', '');
        lines.push('**我的想法**', '', mk.note?.trim() ? mk.note : '（未填写）', '');
      });
    }
    return lines.join('\n');
  }
  function exportMarkdown(e) {
    if (!e.isTrusted || ui.pendingExport) return;
    closeEditor();
    if (typeof window.cbkmSaveMarkdown !== 'function') return toast('请先双击桌面的「ChatGPT」加载标记功能');
    const groups = panelGroups().map(conv => ({ conv, marks: sortedMarks(conv) }));
    const count = groups.reduce((sum,g) => sum + g.marks.length, 0);
    if (!count) return;
    const id = uid();
    const text = markdownFor(groups);
    ui.pendingExport = { id, count, timer: setTimeout(() => finishExport('offline'), 6000) };
    ui.host.takeMarkdown = key => {
      if (key !== id) return;
      delete ui.host.takeMarkdown;
      return text;
    };
    ui.export.disabled = true;
    ui.export.textContent = '正在另存为…';
    try { window.cbkmSaveMarkdown(id); } catch { finishExport('offline'); }
  }
  function exportResult({ detail }) {
    if (!ui.pendingExport || detail?.id !== ui.pendingExport.id) return;
    if (detail.status === 'choosing') return clearTimeout(ui.pendingExport.timer);
    finishExport(detail.status);
  }
  function finishExport(status) {
    const { count, timer } = ui.pendingExport;
    clearTimeout(timer);
    delete ui.host.takeMarkdown;
    ui.pendingExport = null;
    ui.export.textContent = '保存为 Markdown';
    ui.export.disabled = !panelGroups().some(c => marksOf(c).length);
    const results = {
      saved: '已将 ' + count + ' 条标记和想法保存到一份 Markdown 文档',
      cancel: '已取消保存', extension: '请使用 .md 扩展名重新保存',
      busy: '请先完成上一次保存', offline: '未连接到助手，请双击桌面的「ChatGPT」',
    };
    toast(results[status] || '保存失败，请检查文件权限和可用空间后重试');
  }
  function setPanel(open) {
    closePalette();
    closeEditor();
    ui.prefs.hidden = true;
    ui.settings.setAttribute('aria-expanded', 'false');
    S.panelOpen = open;
    ui.host.dataset.panel = open ? 'open' : 'closed';
    if (open) renderPanel();
    ui.panelChanged();
  }
  function snippet(q) {
    const s = q.replace(/\s+/g, ' ').trim();
    return s.length > 90 ? s.slice(0, 90) + '…' : s;
  }
  // 条目上的一行小字：是哪一轮、对应哪条提问、什么时候标的
  function askOf(mk, conv) {
    if (mk.ask) return mk.ask;
    const order = orderOf(conv);
    const i = order.findIndex((m) => m.id === mk.mid);
    for (let k = i - 1; k >= 0; k--) if (order[k].role === 'user' && order[k].t) return order[k].t;
    return null;
  }
  function metaOf(mk, conv) {
    const d = new Date(mk.t);
    const pad = (n) => String(n).padStart(2, '0');
    const time = `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    if (mk.role === 'user') return `我的提问 · ${time}`;
    const round = S.data.orderTop[conv] ? roundOf(mk.mid, conv) : 0;
    const ask = askOf(mk, conv);
    return (round ? `第 ${round} 轮回答` : '回答') + (ask ? ` · 问「${ask}」` : '') + ` · ${time}`;
  }
  function panelGroups() {
    if (!S.all) return [S.conv];
    return Object.keys(S.data.marks).filter((c) => marksOf(c).length)
      .sort((a, b) => (b === S.conv) - (a === S.conv) || marksOf(b).at(-1).t - marksOf(a).at(-1).t);
  }
  function renderPanel(sig, present) {
    if (!sig) sig = panelSig();
    S.panelSig = sig;
    present = present || new Set(getMessages().map((m) => m.id));
    const groups = panelGroups().map((conv) => ({conv, marks: sortedMarks(conv)}));
    const total = groups.reduce((n, g) => n + g.marks.length, 0);
    ui.pcount.textContent = String(total);
    ui.current.setAttribute('aria-pressed', String(!S.all));
    ui.all.setAttribute('aria-pressed', String(S.all));
    ui.clearBtn.title = S.all ? '清空所有对话的标记' : '清空本对话的标记';
    ui.scope.textContent = (S.all ? '全部对话' : '当前对话') + ' · ' + total + ' 条标记';
    ui.export.disabled = !total || !!ui.pendingExport;
    ui.hlBtn.textContent = '高亮：' + (S.showHighlight ? '开' : '关');
    if (ui.colorTarget) closePalette();
    ui.list.textContent = '';
    ui.clearBtn.textContent = S.all ? '全部清空' : '清空';
    delete ui.clearBtn.dataset.warn;
    if (!total) {
      ui.list.appendChild(h('div', 'cbkm-empty', '还没有标记。\n选中文字后点「标记」或「写想法」。想保留整段时，点「标记这段」。'));
    }
    for (const { conv, marks } of groups) {
      if (S.all) ui.list.appendChild(h('div', 'cbkm-group', groupName(conv)));
      appendItems(conv, marks, present);
    }
    ui.placePanel();
  }
  function appendItems(conv, marks, present) {
    for (let i = 0; i < marks.length; i++) {
      const mk = marks[i];
      const item = h('div', 'cbkm-item');
      item.dataset.id = mk.id;
      item.dataset.conv = conv;
      const color = colorOf(mk.color);
      tint(item, color);
      const number = h('button', 'cbkm-num', String(i + 1));
      number.title = color.label + ' · 点击更改颜色';
      number.setAttribute('aria-label', '修改第 ' + (i+1) + ' 条标记颜色，当前为' + color.label);
      number.setAttribute('aria-expanded', 'false');
      item.appendChild(number);
      const body = h('div', 'cbkm-body');
      // 消息在页面里、却对不上原文 → 标「原文有改动」；消息没渲染出来（长对话）不算
      const orphan = conv === S.conv && present.has(mk.mid) && !S.resolved.has(mk.id) && S.showHighlight;
      body.appendChild(h('div', 'cbkm-meta', metaOf(mk, conv) + (orphan ? ' · 原文有改动' : '')));
      body.appendChild(h('div', 'cbkm-snip', snippet(mk.q)));
      const note = h('button', 'cbkm-note' + (mk.note ? ' filled' : ''), mk.note || '＋ 写想法');
      note.title = mk.note ? '编辑我的想法' : '写想法';
      body.appendChild(note);
      item.appendChild(body);
      const del = h('button', 'cbkm-del', '✕');
      del.title = '删除这个标记';
      del.dataset.act = 'del';
      item.appendChild(del);
      ui.list.appendChild(item);
    }
  }
  function updateLauncher() {
    ui.count.textContent = String(uniqueMarks(S.conv).length);
    ui.count.style.display = marksOf(S.conv).length ? '' : 'none';
  }
  function panelSig(present) {
    present = present || new Set(getMessages().map((m) => m.id));
    return JSON.stringify([S.conv, S.all, S.showHighlight, panelGroups().map((conv) =>
      [conv, groupName(conv), marksOf(conv).map((mk) => [mk.id, mk.note, mk.color, conv === S.conv &&
        (S.resolved.has(mk.id) ? 'r' : present.has(mk.mid) ? 'x' : '-'), metaOf(mk, conv)])])]);
  }
  function onListClick(e) {
    const item = e.target.closest('.cbkm-item');
    if (!item) return;
    const conv = item.dataset.conv;
    const mk = marksOf(conv).find((m) => m.id === item.dataset.id);
    if (!mk) return;
    const number = e.target.closest('.cbkm-num');
    if (number) return togglePalette(number, {conv, id: mk.id, color: mk.color});
    const note = e.target.closest('.cbkm-note');
    if (note) return openEditor(conv, mk, note.getBoundingClientRect());
    if (e.target.closest('[data-act="del"]')) { removeMark(conv, mk); return; }
    setPanel(false);   // 跳转后收起面板，免得挡住要看的原文
    S.all = false;
    jumpToMark(conv, mk);
  }
  function onClearClick() {
    if (!panelGroups().some(c => marksOf(c).length)) { toast(S.all ? '还没有标记' : '本对话还没有标记'); return; }
    if (ui.clearBtn.dataset.warn === '1') { clearAll(); return; }
    ui.clearBtn.dataset.warn = '1';
    ui.clearBtn.textContent = S.all ? '确认清空全部？' : '确认清空？';
    clearTimeout(ui.clearTimer);
    ui.clearTimer = setTimeout(() => {
      ui.clearBtn.textContent = S.all ? '全部清空' : '清空';
      delete ui.clearBtn.dataset.warn;
    }, 4000);
  }
  function toast(msg, sticky) {
    ui.toast.textContent = msg;
    ui.toast.style.display = 'block';
    clearTimeout(toastT);
    if (!sticky) toastT = setTimeout(() => { ui.toast.style.display = 'none'; }, 2200);
  }
  // 页面左侧的序号角标
  function renderBadges() {
    const nums = new Map(sortedMarks().map((m, i) => [m.id, i + 1]));
    const seen = new Set();
    for (const [id, info] of S.resolved) {
      seen.add(id);
      let b = S.badges.get(id);
      if (!b) {
        b = h('button', 'cbkm-badge');
        b.title = '点此回到这段标记';
        b.addEventListener('click', () => { const mk = marksOf(S.conv).find((m) => m.id === id); if (mk) locate(mk); });
        ui.shadow.appendChild(b);
        S.badges.set(id, b);
      }
      tint(b, info.color);
      b.textContent = '🔖' + (nums.get(id) || '?');
      positionBadge(b, info);
    }
    for (const [id, b] of S.badges) {
      if (!seen.has(id)) { b.remove(); S.badges.delete(id); }
    }
  }
  function positionBadge(b, info) {
    const r = info.range.getBoundingClientRect();
    if ((r.width === 0 && r.height === 0) || r.bottom < 0 || r.top > innerHeight) { b.style.display = 'none'; return; }
    const base = info.el.getBoundingClientRect();
    b.style.display = 'flex';
    b.style.left = Math.max(6, base.left - 40) + 'px';
    b.style.top = clamp(r.top - 1, 4, innerHeight - 24) + 'px';
  }
  function repositionBadges() {
    for (const [id, info] of S.resolved) {
      const b = S.badges.get(id);
      if (b) positionBadge(b, info);
    }
  }
  // 选中文字后的弹窗
  function hideSelPop() {
    if (ui.anchor === ui.color) closePalette();
    ui.selPop.style.display = 'none';
    S.selTarget = null;
  }
  let selecting = false;
  function updateSelPop() {
    if (selecting || lifetime.signal.aborted) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return hideSelPop();
    const range = sel.getRangeAt(0);
    const msg = messageFromNode(range.startContainer);
    if (!msg || isStreamed(msg.el) || !msg.el.contains(range.endContainer)) return hideSelPop();
    if (!sel.toString().trim()) return hideSelPop();
    S.selTarget = { msg, range: range.cloneRange() };
    const rects = range.getClientRects();
    const last = rects[rects.length - 1] || range.getBoundingClientRect();
    ui.selPop.style.display = 'flex';
    const w = ui.selPop.offsetWidth, hgt = ui.selPop.offsetHeight;
    let top = last.bottom + 6;
    const above = top + hgt > innerHeight - 8;
    ui.selPop.dataset.above = String(above);
    if (above) top = last.top - hgt - 6;
    ui.selPop.style.left = clamp(last.right - w / 2, 8, Math.max(8, innerWidth - w - 8)) + 'px';
    ui.selPop.style.top = Math.max(8, top) + 'px';
  }
  const BLOCK_SEL = 'p, li, pre, h1, h2, h3, h4, h5, h6, blockquote, table, td, th, [data-user-message-bubble]';
  // 以第一个和最后一个实际选中的非空字符为准，避免把末尾刚碰到的下一段算进去。
  function paragraphRange(range, root) {
    const common = range.commonAncestorContainer;
    const nodes = common.nodeType === Node.TEXT_NODE ? [common] : textNodesOf(common);
    let first, last;
    for (const n of nodes) {
      if (!range.intersectsNode(n)) continue;
      const start = range.startContainer === n ? range.startOffset : 0;
      const end = range.endContainer === n ? range.endOffset : n.length;
      if (!n.data.slice(start, end).trim()) continue;
      first ||= n;
      last = n;
    }
    if (!first) return null;
    const blockFor = n => {
      const block = n.parentElement.closest(BLOCK_SEL);
      if (block && root.contains(block)) {
        return block.tagName === 'PRE' ? (block.querySelector('code') || block) : block;
      }
      // 有些客户端将整条消息渲染为一个纯文本容器。
      const wrapper = n.parentElement.closest('div, section, article');
      return wrapper && root.contains(wrapper) ? wrapper : root;
    };
    const from = blockFor(first), to = blockFor(last);
    const result = document.createRange();
    result.setStart(from, 0);
    result.setEnd(to, to.childNodes.length);
    return result;
  }

  // ===== 事件 =====
  function onPageMutation() {
    if (!S.loaded) return;
    if (document.querySelector('[data-is-streaming="true"]')) return;
    checkConv();                          // 桌面版切换对话不改网址，只能从页面变化里发现
    observeOrder();
    refreshHighlights();
  }
  function onScroll(e) {
    if (e.composedPath().includes(ui.host)) return;
    if (S.panelOpen && (e.target === document || e.target === getScroller() ||
        e.target.matches?.('[data-app-action-timeline-scroll], [data-mcp-app-scroll-host]'))) setPanel(false);
    if (scrollT) return;
    scrollT = setTimeout(() => {
      scrollT = 0;
      repositionBadges();
      if (S.loaded && !document.querySelector('[data-is-streaming="true"]')) { checkConv(); observeOrder(); refreshHighlights(); }
    }, 120);
    if (!rafPending) {
      rafPending = true;
      requestAnimationFrame(() => { rafPending = false; repositionBadges(); hideSelPop(); });
    }
  }
  let rafPending = false;
  // 桌面版切换对话时，刷新稳定线程 ID 和旧版标记归属。
  function checkConv() {
    if (!S.loaded) return;
    const id = currentConvId();
    if (id !== S.conv) onConvChange(id);
    else if (id !== 'new' && desktop() && Object.keys(S.data.marks).some(k =>
      k !== id && S.data.marks[k]?.length && !S.data.routes[k]?.thread)) reuniteTurns();
    resumeJump();
  }
  function onConvChange(id) {
    closeEditor();
    hideSelPop();
    delete ui.host.dataset.located;
    clearFlash();
    if (!S.pending) ui.toast.style.display = 'none';
    S.conv = id;
    ui.host.dataset.conv = id;
    scrollerCache = null;
    reuniteTurns();
    // 新对话刚拿到链接时，把临时存的标记搬过去
    const fresh = S.data.marks.new;
    if (!desktop() && id !== 'new' && fresh?.length && fresh.some((m) => findMessage(m.mid))) {
      marksOf(id).push(...fresh);
      mergeOrder(orderOf(id), orderOf('new'), 0, undefined);
      if (S.data.orderTop.new) S.data.orderTop[id] = true;
      delete S.data.marks.new;
      delete S.data.order.new;
      delete S.data.orderPos.new;
      delete S.data.orderTop.new;
      scheduleSave();
    }
    backfillRoute(id);
    fullRefresh();
  }
  function backfillRoute(id) {
    if (id === 'new' || S.data.routes[id] || !marksOf(id).length) return;
    setTimeout(() => {
      if (S.loaded && currentConvId() === id && S.conv === id && !S.data.routes[id]) rememberRoute();
    }, 800);
  }

  // ===== 启动 =====
  async function init() {
    // 同一页面只允许一个实例（比如扩展和普通脚本同时存在时）
    if (document.getElementById(HOST_ID)) return console.info('[对话标记] 页面上已有一个实例，不再重复启动');
    // 桌面版助手会把脚本登记成「新文档一创建就执行」，那时 <body> 可能还没有，先等它出现
    if (!document.body) await new Promise((resolve) => listen(document, 'DOMContentLoaded', resolve, { once: true }));
    if (document.getElementById(HOST_ID)) return;
    buildUi();
    readExitSetting();
    try { prepareSession(); } catch { toast('无法恢复本地标记，请检查存储空间后重试', true); return; }
    await loadData();
    if (!baseline || lifetime.signal.aborted) return;
    S.loaded = true;
    S.showHighlight = S.data.settings.highlight !== false;
    S.conv = currentConvId();
    reuniteTurns();
    ui.host.dataset.conv = S.conv;
    try {
      const req = safeParse(sessionStorage.getItem(JUMP_KEY));
      if (req?.until > Date.now() && req.conv === S.conv && typeof req.id === 'string') S.pending = req;
      else cancelJump();
    } catch {}
    backfillRoute(S.conv);
    setPanel(false);
    applyTheme();
    fullRefresh();

    listen(window, 'storage', (e) => {
      if (e.key !== DATA_KEY || S.rev !== S.savedRev) return;
      loadData().then(() => { S.showHighlight = S.data.settings.highlight !== false; fullRefresh(); });
    });
    listen(window, 'pagehide', () => { if (saveTimer) saveNow(); });
    listen(document, 'mousedown', e => { if (e.button === 0 && !ui.host.contains(e.target)) { selecting = true; hideSelPop(); } }, true);
    listen(document, 'mouseup', e => { selecting = false; if (!ui.host.contains(e.target)) setTimeout(updateSelPop, 0); }, true);
    listen(window, 'blur', () => { selecting = false; closePalette(); hideSelPop(); });
    listen(document, 'keyup', (e) => { if (e.key === 'Escape') { if (ui.anchor) closePalette(); else { hideSelPop(); setPanel(false); } return; } if (!ui.host.contains(e.target)) setTimeout(updateSelPop, 0); });
    listen(document, 'selectionchange', () => {
      const sel = window.getSelection();
      if (!sel || sel.isCollapsed) hideSelPop();
      else if (!selecting) setTimeout(updateSelPop, 0);
    });
    listen(document, 'wheel', (e) => {
      if (!S.panelOpen || !e.deltaY || e.ctrlKey || e.composedPath().includes(ui.host)) return;
      if (e.composedPath().includes(getScroller()) || e.target.closest?.('[data-thread-find-target], main')) setPanel(false);
    }, {capture:true, passive:true});
    listen(window, 'scroll', onScroll, true);
    listen(window, 'resize', () => { closePalette(); hideSelPop(); repositionBadges(); });
    ui.observer = new MutationObserver(() => {
      if (moTimer) return;
      moTimer = setTimeout(() => { moTimer = 0; onPageMutation(); }, 150);
    });
    ui.observer.observe(document.body, { childList: true, subtree: true });
    ui.poll = setInterval(checkConv, URL_POLL_MS);
    if (window.navigation) listen(window.navigation, 'navigate', () => setTimeout(checkConv, 100));
    document.documentElement.setAttribute('data-cbkm', 'ready');
    console.info('[对话标记] 已加载，当前对话：', S.conv);
  }
  init();
})();
