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

  // 新文档脚本也会在内嵌帧里执行，只有顶层 HTML 文档可以显示助手。
  if (window !== window.top || document.contentType !== 'text/html') return;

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
    folded: new Set(),
    pending: null,
    resolved: new Map(),              // 标记 id → { range, el }（当前已渲染出来的高亮）
    elCache: new WeakMap(),           // 消息元素 → Map(标记 id → Range)
    badges: new Map(),                // 标记 id → 页面上的序号角标
    selTarget: null,
    locating: false,
    rev: 0,          // 本地改动计数；和 savedRev 不一致说明还有改动没存盘
    savedRev: 0,
  };
  // 折叠是独立的本地偏好，不触发编辑、导出或退出保存询问。
  const foldKey = DATA_KEY + '.folded';
  const PROJECTS = 'folders:projects', TASKS = 'folders:other';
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
    const entries = groups => Object.values(groups || {}).flat().map(m => [m.id, m.note || '', colorOf(m.color).id, m.cuts || [], m.shots || []])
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
          for (const key of Object.keys(m)) if (!equal(m[key],prev[key])) target[key] = m[key];
        }
      }
      // 仅浏览未标记的对话时，不把临时空数组写入存储。
      if (merged.size || (Object.hasOwn(local.marks, conv) && (before.size || Object.hasOwn(latest.marks, conv)))) latest.marks[conv] = [...merged.values()];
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
      if (order[key]?.length) mergeOrder(orderOf(target), order[key], orderPos[key], orderPos[target], false);
      if (orderTop[key]) orderTop[target] = true;
      if (orderPos[target] == null && orderPos[key] != null) orderPos[target] = orderPos[key];
      if (route && !routes[target]) routes[target] = route;
      for (const table of [marks, order, orderTop, orderPos, routes]) delete table[key];
      if (S.folded.delete(key)) {
        S.folded.add(target);
        saveFolds();
      }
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
  // 仅排序时读取当前对话折叠区里的消息位置。高亮、选文和跳转仍只认可见原文。
  function collectMessages(includeActivity = false) {
    const out = [];
    for (const node of document.querySelectorAll(DESK_ROW_SEL + ', ' + WEB_MSG_SEL)) {
      if (node.matches(DESK_ROW_SEL)) {
        if (!isVisible(node)) {
          if (!includeActivity || !node.closest('[data-turn-activity-window]') ||
              !isVisible(node.closest('[data-turn-transcript]'))) continue;
          const thread = node.querySelector('[data-response-update-thread]')?.dataset.responseUpdateThread;
          if (thread && thread !== S.conv) continue;
        }
        out.push({ id: node.dataset.historyMessageId, role: deskRole(node), el: node });
        continue;
      }
      const id = messageIdOf(node);
      const el = bodyOf(node);
      if (!id || !isVisible(el)) continue;
      out.push({ id, role: roleOf(node), el });
    }
    return out;
  }
  // 同一个消息 id 可能有隐藏副本，优先取看得见的那个
  function dedupe(list) {
    const map = new Map();
    for (const rec of list) {
      const prev = map.get(rec.id);
      if (prev && (isVisible(prev.el) || !isVisible(rec.el))) continue;
      if (prev) map.delete(rec.id);
      map.set(rec.id, rec);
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
    const len = mk.cuts?.length ? mk.q.length : mk.e - mk.s;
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
      return [s, Math.min(mk.cuts?.length ? e : Math.max(e, s + len), text.length)];
    }
    if (mk.cuts?.length) return null;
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
    const cur = dedupe(collectMessages(true)).map((m) => ({ id: m.id, role: m.role, t: m.role === 'user' ? snippetOf(m.el, 40) : undefined }));
    if (!cur.length) return;
    const sc = getScroller();
    const scrollable = !!sc && sc.scrollHeight > sc.clientHeight + 1;
    const frac = scrollable ? sc.scrollTop / (sc.scrollHeight - sc.clientHeight) : 0;
    const last = S.data.orderPos[conv];
    const changed = mergeOrder(orderOf(conv), cur, frac, last);
    // 翻到过对话最顶部（或整个对话一屏就放得下），才算数得清「这是第几轮回答」
    if (!S.data.orderTop[conv] && (!scrollable || sc.scrollTop <= 4) && atFirstTurn(sc)) { S.data.orderTop[conv] = true; scheduleSave(); }
    if (changed || typeof last !== 'number' || Math.abs(last - frac) > 0.05) {
      S.data.orderPos[conv] = frac;
      scheduleSave();
    }
  }
  // 页面顺序优先。即使消息全都见过，展开过程记录后也可能需要纠正旧顺序。
  function mergeOrder(ex, cur, frac, lastFrac, fromPage = true) {
    const old = new Map(ex.map(m => [m.id, m]));
    // 合并旧版分散记录时，只补缺失项。旧缓存不能推翻已经校正的页面顺序。
    if (!fromPage) {
      const index = new Map(ex.map((m,i) => [m.id,i]));
      let previous = -1;
      cur = [...new Map(cur.map(m => [m.id, m])).values()].filter(m => {
        if (!index.has(m.id)) return true;
        if (index.get(m.id) <= previous) return false;
        previous = index.get(m.id);
        return true;
      });
      if (cur.every(m => old.has(m.id))) return false;
    }
    const pos = new Map(cur.map((m, i) => [m.id, i]));
    let last = -1, ordered = old.size === ex.length;
    for (const id of old.keys()) {
      if (!pos.has(id)) continue;
      if (pos.get(id) <= last) ordered = false;
      last = pos.get(id);
    }
    if (ordered && cur.every(m => old.has(m.id))) return false;
    const out = [];
    if (last < 0) {
      // 一个都不认识：在顶部就放前面、在底部就放后面；否则和上次看到的位置比，这次更靠上就放前面
      const atTop = frac <= 0.002, atBottom = frac >= 0.998;
      const before = atTop && !atBottom ? true : atBottom && !atTop ? false : typeof lastFrac === 'number' && frac < lastFrac;
      if (before) out.push(...cur);
      out.push(...old.values());
      if (!before) out.push(...cur);
    } else {
      // 遇到共同消息就按页面顺序补齐它之前的内容。已提前放入的消息跳过，
      // 未加载的历史仍留在原有邻居之间，避免把后续轮次夹进过程记录与正文。
      let next = 0;
      for (const m of old.values()) {
        const i = pos.get(m.id);
        if (i === undefined) { out.push(m); continue; }
        if (i < next) continue;
        while (next <= i || (next < cur.length && !old.has(cur[next].id))) {
          const row = cur[next++];
          out.push(old.get(row.id) || row);
        }
      }
    }
    ex.length = 0;
    ex.push(...out);
    return true;
  }
  function roundOf(mid, conv) {
    const order = orderOf(conv);
    const i = order.findIndex((m) => m.id === mid);
    if (i < 0) return 0;
    let r = 0;
    for (let k = 0; k <= i; k++) {
      if (order[k].role === 'assistant' && order[k-1]?.role !== 'assistant') r++;
    }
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
    if (scrollerCache && isVisible(scrollerCache)) return scrollerCache;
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
  // 滚动位置归零时，虚拟列表可能仍在渲染末尾几轮。两类跳转共用加载和取消逻辑。
  let navigation = null;
  const ownWheels = new WeakSet();
  function startNavigation(conv) {
    navigation?.stop();
    const controller = new AbortController();
    const stop = () => controller.abort();
    const interrupt = e => { if (!ownWheels.has(e)) stop(); };
    const options = {capture:true,passive:true,signal:controller.signal};
    for (const type of ['wheel','pointerdown','touchstart','keydown']) window.addEventListener(type,interrupt,options);
    lifetime.signal.addEventListener('abort',stop,{once:true});
    const nav = {stop, conv, until:Date.now()+60000,
      active:()=> !controller.signal.aborted && S.loaded && currentConvId() === conv,
      done:()=>{
        lifetime.signal.removeEventListener('abort',stop);
        stop();
        if (navigation === nav) {
          navigation = null;
          delete ui.host.dataset.busy;
          if (['正在翻找这段原文…','正在加载更早的消息…'].includes(ui.toast.textContent)) ui.toast.style.display = 'none';
        }
      }
    };
    navigation = nav;
    ui.host.dataset.busy = '1';
    return nav;
  }
  function timeline() {
    return firstVisible('[data-app-action-timeline-scroll]') || firstVisible('[data-mcp-app-scroll-host]') ||
      (getMessages().length ? getScroller() : null);
  }
  function viewport(sc) {
    const top = sc === document.scrollingElement ? 0 : sc.getBoundingClientRect().top;
    return {top, bottom:top+sc.clientHeight};
  }
  // 只发给目标时间线的滚轮通知，用于解除跟随最新消息并触发按需载入。
  // 合成滚轮本身不会改变浏览器滚动位置，仍需显式滚动。
  function wheelIntent(sc,dir) {
    const rect = sc.getBoundingClientRect();
    const e = new WheelEvent('wheel',{bubbles:true,cancelable:true,composed:true,
      clientX:rect.left+sc.clientWidth/2,clientY:viewport(sc).top+sc.clientHeight/2,
      deltaY:dir*Math.min(360,Math.max(80,sc.clientHeight/2))});
    ownWheels.add(e);
    sc.dispatchEvent(e);
  }
  function moveTimeline(sc,top,notify=false) {
    const dest = clamp(top,0,Math.max(0,sc.scrollHeight-sc.clientHeight));
    if (notify) wheelIntent(sc,dest <= sc.scrollTop ? -1 : 1);
    sc.scrollTo({top:dest,behavior:'instant'});
    if (notify || document.hidden) sc.dispatchEvent(new Event('scroll'));
  }
  function historyState(sc) {
    const view = viewport(sc);
    const first = sc.querySelector('[data-virtualized-turn]') || sc.querySelector('[data-history-message-id],article[data-turn],[data-message-author-role]');
    const rect = first?.getBoundingClientRect();
    const index = first?.dataset.turnIndex;
    const pending = Array.from(sc.querySelectorAll('[role="progressbar"],[aria-busy="true"],.animate-spin,[data-loading-older="true"]'))
      .some(node=>{
        const r = node.getBoundingClientRect();
        return r.height > 0 && r.width > 0 && r.bottom >= view.top && r.top < view.top+90 &&
          !node.closest('[data-virtualized-turn]');
      });
    const loading = sc.dataset.loadingOlder === 'true' || sc.getAttribute('aria-busy') === 'true' || pending;
    const more = Number(sc.dataset.totalRowCount) > Number(sc.dataset.windowRowCount);
    const content = first && (first.matches('[data-history-message-id],article[data-turn],[data-message-author-role]') ? first : first.querySelector('[data-history-message-id],article[data-turn],[data-message-author-role]'));
    const mounted = content && isVisible(content) && rect && rect.height > 0 && rect.top < view.bottom && rect.bottom > view.top && !(Number(index)>0);
    const key = [sc.scrollHeight,sc.dataset.windowRowCount,sc.dataset.renderUnitCount,index,
      first?.dataset.rowId,first?.querySelector('[data-history-message-id]')?.dataset.historyMessageId].join('/');
    return {loading,more,mounted,key,index};
  }
  function atFirstTurn(sc) {
    const state = historyState(sc);
    return state.mounted && !state.loading && !state.more;
  }
  // “用时”详情收起后，消息仍在当前时间线里，不能直接高亮。
  // 只在主动跳转时按消息 ID 展开它所在的轮次，不触碰其他对话或工具卡片。
  async function revealActivity(sc, mid, nav) {
    if (!sc || !mid) return false;
    const selector = '[data-turn-activity-window] [data-history-message-id="' + CSS.escape(mid) + '"]';
    for (const row of sc.querySelectorAll(selector)) {
      const thread = row.querySelector('[data-response-update-thread]')?.dataset.responseUpdateThread;
      if (thread && thread !== nav.conv) continue;
      const turn = row.closest('[data-turn-transcript="collapsed"]');
      const button = turn?.querySelector('button[data-turn-disclosure-button][aria-expanded="false"]');
      if (!isVisible(button) || button.disabled || button.ariaDisabled === 'true' ||
          button.closest('[data-turn-transcript]') !== turn || nav.disclosure === button) continue;
      if (!nav.active()) return false;
      nav.disclosure = button;
      button.click();
      // 展开动画可能重建整条消息。重新按 ID 查找，避免使用已脱离文档的节点。
      for (let i = 0; i < 25 && nav.active(); i++) {
        if (findMessage(mid)) return true;
        await sleep(80);
      }
      return false;
    }
    return false;
  }
  async function reachStart(nav,mid) {
    let last = '', stable = 0, lastKick = 0, progress = Date.now(), attempts = 0;
    const started = Date.now();
    while (nav.active() && Date.now() < nav.until) {
      const sc = timeline();
      // 加载上一页时客户端会短暂卸载滚动容器。
      if (!sc) {
        if (Date.now()-progress > 10000) return false;
        await sleep(100);
        continue;
      }
      const now = Date.now();
      const {loading,more,mounted,key,index} = historyState(sc);
      if (mid && !loading && (findMessage(mid) || await revealActivity(sc,mid,nav))) return true;
      if (!nav.active()) return false;
      if (last !== key) { last = key; progress = now; stable = 0; attempts = 0; }
      if (!mid && now-started > 1500 && ui.toast.textContent !== '正在加载更早的消息…') toast('正在加载更早的消息…',true);
      // 有些版本只显示最新一页，既不标注轮次下标，也不显示加载动画。
      // 如果顺序表表明目标在这一页之前，继续触发向上加载，不能把临时的顶部当作第一轮。
      const atTop = sc.scrollTop <= 1 && mounted && !loading && !more;
      const probe = mid && atTop && index == null && desktop() &&
        (now-progress < 1600 || directionOf(mid).dir < 0);
      if (atTop && !probe) {
        if (!stable) stable = now;
        if (now-stable >= 700) { fullRefresh(); return true; }
      } else {
        stable = 0;
        if (now-progress > 10000) return false;
        if ((!loading && sc.scrollTop > 1) || now-lastKick > (loading ? 1750 : 650)) {
          lastKick = now;
          // 部分列表只在从下方经过顶部阈值时请求上一页，避免反复写入同一个 0。
          if (sc.scrollTop <= 1 && attempts++ > 0 && !loading) {
            moveTimeline(sc,Math.min(280,sc.clientHeight*0.45));
            await sleep(90);
            if (!nav.active()) return false;
            if (timeline() !== sc) continue;
          }
          moveTimeline(sc,0,true);
          wheelIntent(sc,-1);
        }
      }
      await sleep(100);
    }
    return false;
  }
  async function jumpToStart() {
    if (!timeline()) { toast('请先打开一段对话'); return; }
    S.locating = false;
    cancelJump();
    setPanel(false);
    hideSelPop();
    clearFlash();
    const nav = startNavigation(currentConvId());
    try {
      if (!await reachStart(nav) && nav.active()) toast('尚未加载到第一轮，点击回顶可重试');
    } finally { nav.done(); }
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
    if (max < 0) return { dir: 0, dist: 0 };
    if (max < ti) return { dir: 1, dist: ti - max };
    if (min > ti) return { dir: -1, dist: min - ti };
    return { dir: 0, dist: 0 };
  }
  // 旧比例在追加消息后会失准。先试记录位置，早期标记从已加载的首轮向下找。
  async function seekMessage(mk,nav) {
    const hasPosition = Number.isFinite(mk.frac);
    const index = orderOf(nav.conv).findIndex(m=>m.id === mk.mid);
    const early = (hasPosition && mk.frac < 0.12) || (index >= 0 && index < 12);
    let fromStart = false, dir = 0, lastStep = 0, switches = 0, bottomHits = 0;
    let needStart = early, tryPosition = hasPosition;
    while (nav.active() && Date.now() < nav.until) {
      // 空白首屏或时间线重建期间不滚动外层窗口，也不把空白页判为已搜完。
      const sc = timeline();
      const messages = getMessages();
      const found = messages.find(m => m.id === mk.mid);
      if (found) return found;
      if (await revealActivity(sc,mk.mid,nav)) return findMessage(mk.mid);
      if (!nav.active()) break;
      if (!sc || !messages.length) { await sleep(120); continue; }
      if (tryPosition && sc.scrollHeight > sc.clientHeight && !fromStart) {
        tryPosition = false;
        moveTimeline(sc,mk.frac*(sc.scrollHeight-sc.clientHeight),true);
        await waitRender(450);
        continue;
      }
      if (needStart || (!fromStart && sc.scrollTop <= 1)) {
        if (!await reachStart(nav,mk.mid)) { nav.incomplete = true; break; }
        if (!nav.active()) break;
        const mounted = findMessage(mk.mid);
        if (mounted) return mounted;
        fromStart = true;
        needStart = false;
        dir = 1;
        lastStep = 0;
        bottomHits = 0;
        continue;
      }
      if (sc.dataset.loadingOlder === 'true') {
        if (!fromStart) needStart = true;
        else await sleep(100);
        continue;
      }
      observeOrder();
      const {dir:hint,dist} = directionOf(mk.mid);
      let next = hint || dir || -1;
      // 从首轮开始逐屏向下检查，避免顺序缓存不全导致反复回跳。
      if (fromStart) next = 1;
      if (dir && next !== dir) switches++;
      if (switches > 5 && !fromStart) { needStart = true; continue; }
      if (switches > 5) next = 1;
      const height = Math.max(1,sc.clientHeight);
      const avg = sc.scrollHeight/Math.max(1,orderOf(nav.conv).length);
      let step = clamp(dist*avg,height*0.76,height*5);
      if (fromStart || switches) step = Math.min(step, height*0.82);
      if (lastStep && next !== dir) step = Math.max(height*0.45, Math.min(step,lastStep/2));
      const before = sc.scrollTop;
      if (next < 0 && before <= step && !fromStart) { needStart = true; continue; }
      if (next > 0 && before+sc.clientHeight >= sc.scrollHeight-1) {
        if (++bottomHits >= 2) {
          if (fromStart) break;
          needStart = true;
        }
        await sleep(180);
        continue;
      }
      bottomHits = 0;
      moveTimeline(sc,before+next*step,dir !== next);
      dir = next; lastStep = step;
      await waitRender(320);
      if (!nav.active()) break;
      if (Math.abs(sc.scrollTop-before) < 1 && !findMessage(mk.mid)) {
        if (!fromStart) needStart = true;
        else {
          moveTimeline(sc,before+height*0.65,true);
          await sleep(140);
        }
      }
    }
    if (Date.now() >= nav.until) nav.incomplete = true;
    return nav.active() ? findMessage(mk.mid) : null;
  }

  async function locate(mk) {
    const nav = startNavigation(S.conv);
    S.locating = true;
    delete ui.host.dataset.located;
    try {
      let m = findMessage(mk.mid);
      if (!m) { toast('正在翻找这段原文…',true); m = await seekMessage(mk,nav); }
      if (!nav.active()) return false;
      if (!m) {
        toast(nav.incomplete ? '历史消息尚未加载完，请稍后重试' : '当前对话中没有找到标记的原文');
        return false;
      }
      let range, target, fallback, settled = false;
      // 列表可能在高度测量后重建消息。每次都取当前节点，连续两次看见目标才闪烁。
      let steady = 0, lastY = null;
      for (let pass=0;pass<14 && nav.active();pass++) {
        m = findMessage(mk.mid);
        if (!m) {
          steady = 0;
          if (pass === 4) await seekMessage(mk,nav);
          else await sleep(100);
          continue;
        }
        range = resolveMarkOn(m.el,mk);
        if (!range && pass < 4) { await sleep(130); continue; }
        const approx = !range && approxRange(m.el,mk);
        const block = approx?.startContainer?.parentElement;
        fallback = !range && (block && m.el.contains(block) ? wholeRange(block) : wholeRange(m.el));
        target = range ? (visibleRanges(m.el,mk,range)[0] || range) : (approx || fallback);
        const sc = timeline() || getScroller();
        const view = viewport(sc);
        const rect = target.getBoundingClientRect();
        const y = rect.top-view.top;
        const visible = rect.height > 0 && rect.bottom > view.top && rect.top < view.bottom &&
          (y >= -2 || (sc.scrollTop <= 1 && rect.bottom > view.top));
        if (pass === 0 || !visible || (lastY !== null && Math.abs(y-lastY)>6)) {
          moveTimeline(sc,sc.scrollTop+y-sc.clientHeight*0.3,pass===0);
          steady = 0;
        } else if (++steady >= 2) { settled = true; break; }
        lastY = y;
        await waitRender(300);
      }
      if (!nav.active()) return false;
      if (!settled || !m?.el.isConnected || !target?.startContainer.isConnected) {
        toast('原文位置仍在变化，请稍后重试');
        return false;
      }
      if (mk.shots?.length) {
        clearFlash();
      } else if (range && mk.cuts?.length) {
        const parts = visibleRanges(m.el,mk,range);
        if (parts.length) flash(parts[0],mk.color,parts);
      } else if (!mk.cuts?.length) flash(range || fallback,mk.color);
      toast(range ? '已定位到标记的原文' : '已跳到原文原来的位置（原文有改动，未能精确高亮）');
      ui.host.dataset.located = mk.id;
      return true;
    } finally {
      if (navigation === nav) S.locating = false;
      nav.done();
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
  function flash(range, id, parts = [range]) {
    if (!HL || !HAS_HIGHLIGHT) return;
    clearFlash();
    const c = colorOf(id);
    const highlight = new Highlight(...parts);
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
        if (range) {
          const parts = visibleRanges(m.el,mk,range);
          if (parts.length) live.set(mk.id,{range:parts[0],parts,el:m.el,color:colorOf(mk.color),hasShots:!!mk.shots?.length});
        }
      }
    }
    S.resolved = live;
    if (HL && HAS_HIGHLIGHT) {
      const ranges = new Map(COLORS.map(c => [c, []]));
      // 截图标记保留定位和序号，原文不着色。
      for (const [id,info] of live) {
        if (!info.hasShots && id!==ui.shotJob?.mk?.id) ranges.get(info.color).push(...info.parts);
      }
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
  function prepareMark(msg, range, forShot=false) {
    checkConv();
    if (!isVisible(msg.el) || !msg.el.contains(range.commonAncestorContainer)) return;
    const root = msg.el;
    const text = rootText(root);
    const [s, e] = trimBounds(text, pointOffset(root, range.startContainer, range.startOffset),
      pointOffset(root, range.endContainer, range.endOffset));
    if (!(e > s)) { toast('这段选不了，换个选法试试'); return null; }
    const list = marksOf(S.conv);
    let exact=null, containing=null, shortest=Infinity;
    for (const mark of list) {
      if (mark.mid !== msg.id) continue;
      const bounds = resolveOffsets(text, mark);
      if (!bounds) continue;
      const [start, end] = trimBounds(text, ...bounds);
      if (start === s && end === e) {
        if (!forShot || mark.shots?.length) return mark;
        exact=mark;
      }
      // 只按同一消息里的实际位置匹配。嵌套截图以完整包含选文的最小范围为准。
      if (forShot && mark.shots?.length && start<=s && e<=end && end-start<shortest &&
          alignQuote(mark,text.slice(start,end))) {
        containing=mark;
        shortest=end-start;
      }
    }
    if (containing || exact) return containing || exact;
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
    return mk;
  }
  function addMark(msg, range) {
    const mk = prepareMark(msg,range);
    if (!mk) return;
    const list = marksOf(S.conv);
    if (list.includes(mk)) { toast('这段已经标记过了'); return mk; }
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
  // q 和原文定位保持完整。cuts 保存相对于 q 的半开区间，便于跨重载、跨窗口恢复。
  function excerpt(mk, text = mk.q) {
    let prev = 0, out = '';
    for (const [a,b] of mk.cuts || []) {
      out += text.slice(prev,a) + '…';
      prev = b;
    }
    return out + text.slice(prev);
  }
  function combineCuts(cuts, a, b) {
    const merged = [];
    for (const [left,right] of [...(cuts || []),[a,b]].sort((x,y)=>x[0]-y[0])) {
      const last = merged.at(-1);
      if (last && last[1] >= left) last[1] = Math.max(last[1],right);
      else merged.push([left,right]);
    }
    return merged;
  }
  // 页面重排若改变空白，按非空字符的位置双向换算，避免把省略挪到别的字上。
  function alignQuote(mk, text) {
    if (text === mk.q) return {toPage:i=>i, toQuote:i=>i};
    const src = normalizeWithMap(mk.q), dst = normalizeWithMap(text);
    if (src.out !== dst.out || !src.out) return null;
    const map = (from,to,limit) => (i,end) => {
      if (i <= 0) return 0;
      const k = from.findIndex(n => n >= i);
      if (k < 0) return limit;
      return end && k ? to[k-1]+1 : to[k];
    };
    return {toPage:map(src.map,dst.map,text.length), toQuote:map(dst.map,src.map,mk.q.length)};
  }
  function visibleRanges(el,mk,range) {
    if (!mk.cuts?.length) return [range];
    const start = pointOffset(el,range.startContainer,range.startOffset);
    const end = pointOffset(el,range.endContainer,range.endOffset);
    const text = rootText(el).slice(start,end);
    const match = alignQuote(mk,text);
    if (!match) return [];
    const pieces = [];
    let prev = 0;
    for (const [a,b] of [...mk.cuts,[mk.q.length,mk.q.length]]) {
      const left = match.toPage(prev,false), right = match.toPage(a,true);
      if (left < right && text.slice(left,right).trim()) {
        const part = offsetsToRange(el,start+left,start+right);
        if (part) pieces.push(part);
      }
      prev = b;
    }
    return pieces;
  }
  function selectedMark(msg,range) {
    if (!S.showHighlight || !HAS_HIGHLIGHT) return null;
    const el = msg.el, text = rootText(el);
    const [s,e] = trimBounds(text,pointOffset(el,range.startContainer,range.startOffset),
      pointOffset(el,range.endContainer,range.endOffset));
    if (e <= s) return null;
    let best = null;
    for (const mk of uniqueMarks(S.conv)) {
      if (mk.mid !== msg.id || !S.resolved.has(mk.id)) continue;
      const full = resolveMarkOn(el,mk);
      if (!full) continue;
      const left = pointOffset(el,full.startContainer,full.startOffset);
      const right = pointOffset(el,full.endContainer,full.endOffset);
      if (s < left || e > right) continue;
      const raw = text.slice(left,right);
      const legacy = mk.q.length === LEGACY_QUOTE_LIMIT && raw.length > mk.q.length && raw.startsWith(mk.q);
      const quote = legacy ? raw : mk.q;
      const match = alignQuote({q:quote},raw);
      if (!match) continue;
      const a = match.toQuote(s-left,false), b = match.toQuote(e-left,true);
      if (a >= b || mk.cuts?.some(([x,y])=> x <= a && y >= b)) continue;
      const cuts = combineCuts(mk.cuts,a,b);
      // 同一选区落在多条标记内时，优先处理范围最小的一条。
      if (!best || quote.length < best.quote.length) best = {mk,quote,cuts};
    }
    return best;
  }
  function editHighlight(selection,remove) {
    const {msg,range,hit} = selection;
    const current = selectedMark(msg,range);
    if (!hit || current?.mk.id !== hit.mk.id || JSON.stringify(current.cuts) !== JSON.stringify(hit.cuts)) {
      toast('标记有变化，请重新选中'); return;
    }
    const {mk,quote,cuts} = current;
    window.getSelection()?.removeAllRanges();
    clearFlash();
    if (remove) { removeMark(S.conv,mk); return; }
    const remaining = [...cuts,[quote.length,quote.length]].some(([a],i)=>
      quote.slice(i ? cuts[i-1][1] : 0,a).trim());
    if (!remaining) {
      toast('已选中整条，请用取消高亮删除'); return;
    }
    if (!saveBeforeEdit()) return;
    const key = markKey(mk);
    for (const entry of marksOf(S.conv)) {
      if (markKey(entry) === key) { entry.q = quote; entry.cuts = cuts; }
    }
    saveEdit();
    fullRefresh();
    toast('已省略选中的文字');
  }

  function screenshotRefs(marks) {
    return new Set(marks.flatMap(m=>Array.isArray(m.shots)?m.shots:[]));
  }
  function closeDelete() {
    const job=ui.removal;
    if (!job) return;
    clearTimeout(job.timer);
    ui.removal=null;
    ui.skipDialogKey=performance.now()+300;
    job.dialog.close();
    job.dialog.remove();
  }
  function didRemove(id,result) {
    const job=ui.removal;
    if (!job || job.id!==id) return;
    closeDelete();
    if (result?.error) toast('未能完成删除，请检查截图文件夹和写入权限');
    else if (result?.missing) toast('已删除标记及可用原图，另有 '+result.missing+' 张原图未找到');
    else toast(job.message+'，已删除 '+job.refs.length+' 张截图');
  }
  async function commitRemoval(id) {
    const job=ui.removal;
    if (!job || job.id!==id || !job.sent || job.committing) return false;
    job.committing=true;
    // 只允许提交确认框里显示的这一批，等待期间其他窗口新增的内容不能被覆盖。
    if (job.snapshot!==localStorage.getItem(DATA_KEY) || !saveBeforeEdit()) return false;
    const before=structuredClone(S.data);
    const undo=exitPolicy && safeParse(localStorage.getItem(UNDO_KEY));
    const recoverable=screenshotRefs(Object.values(undo?.marks||{}).flat());
    for (const conv of job.groups) {
      const marks=S.data.marks[conv] || [];
      const kept=marks.filter(m=>!job.ids.has(m.id));
      if (kept.length===marks.length) continue;
      S.data.marks[conv]=kept;
      if (!kept.length) delete S.data.routes[conv];
    }
    reportEdit=true;
    scheduleSave();
    if (!await saveNow()) {
      S.data=before;
      reportEdit=false;
      scheduleSave();
      fullRefresh();
      return false;
    }
    fullRefresh();
    return {ok:true,undo:job.refs.filter(ref=>recoverable.has(ref))};
  }
  function confirmImages(groups,one=null) {
    if (ui.removal) return true;
    const chosen=groups.flatMap(conv=>marksOf(conv).filter(m=>!one||markKey(m)===markKey(one)));
    const refs=screenshotRefs(chosen);
    if (!refs.size) return false;
    const ids=new Set(chosen.map(m=>m.id));
    const selected=new Set(chosen);
    for (const ref of screenshotRefs(Object.values(S.data.marks).flat().filter(m=>!selected.has(m)))) refs.delete(ref);
    if (!refs.size) return false;
    closeEditor();
    closePalette();
    const message=one?'已删除这个标记':S.all?'已清空所有对话的标记':'已清空本对话的标记';
    const dialog=h('dialog','cbkm-delete-confirm');
    const title=one?'删除这条标记？':S.all?'清空全部对话的标记？':'清空当前对话的标记？';
    dialog.setAttribute('aria-label',title);
    const actions=h('div','cbkm-delete-actions');
    const cancel=h('button','cbkm-delete-cancel','取消');
    const keep=h('button','cbkm-delete-only','仅删标记');
    const remove=h('button','cbkm-delete-images','同时删除原图');
    actions.append(cancel,keep,remove);
    dialog.append(h('strong','',title),h('p','',chosen.length+' 条标记关联了 '+refs.size+' 张截图。若同时删除原图，引用它们的 Markdown 文档将无法显示这些图片。'),actions);
    const job=ui.removal={dialog,refs:[...refs],groups,ids,message,id:'erase-'+uid()};
    const dismiss=()=>{if(!job.started) closeDelete();};
    cancel.onclick=dismiss;
    dialog.oncancel=e=>{e.preventDefault();dismiss();};
    dialog.onclick=e=>{if(e.target===dialog) {
      const r=dialog.getBoundingClientRect();
      if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dismiss();
    }};
    const act=async(e,withImages)=>{
      if (!e.isTrusted || job.started || ui.removal!==job) return;
      job.started=true;
      for (const btn of actions.children) btn.disabled=true;
      if (!await saveNow()) {closeDelete();return;}
      job.snapshot=localStorage.getItem(DATA_KEY);
      const live=decode(job.snapshot).marks;
      const targets=groups.flatMap(conv=>(live[conv] || []).filter(m=>ids.has(m.id)));
      const targetSet=new Set(targets);
      const now=screenshotRefs(targets);
      for (const ref of screenshotRefs(Object.values(live).flat().filter(m=>!targetSet.has(m)))) now.delete(ref);
      if (now.size!==refs.size || job.refs.some(ref=>!now.has(ref)) || targets.length!==chosen.length) {
        closeDelete();toast('标记已变化，请重新确认');return;
      }
      if (!withImages) {
        job.sent=true;
        const ok=await commitRemoval(job.id);
        closeDelete();
        toast(ok?message+'，已保留截图':'保存失败，标记未删除');
        return;
      }
      remove.textContent='正在删除…';
      job.timer=setTimeout(()=>{if(ui.removal===job && !job.sent)didRemove(job.id,{error:true});},8000);
      try {window.cbkmScreenshot(job.id);} catch {didRemove(job.id,{error:true});}
    };
    keep.onclick=e=>act(e,false);
    remove.onclick=e=>act(e,true);
    ui.shadow.appendChild(dialog);
    dialog.showModal();
    return true;
  }
  function removeMark(conv, mk) {
    if (confirmImages([conv],mk)) return;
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
      const row = rows.find((el) => threadMatches(el, conv) && projectOf(el)) ||
        rows.find((el) => threadMatches(el, conv)) ||
        rows.find((el) => el.dataset.appActionSidebarThreadActive === 'true' && isVisible(el));
      if (!row) return;
      const project = projectOf(row);
      route = {
        thread: row.dataset.appActionSidebarThreadId, archive: row.dataset.sidebarArchiveThreadId,
        title: (row.dataset.appActionSidebarThreadTitle || row.dataset.threadTitle || row.ariaLabel || old?.title || ''),
        project: project?.dataset.appActionSidebarProjectId || old?.project,
        label: project?.dataset.appActionSidebarProjectLabel || old?.label,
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
  function conversationTitle(conv) {
    const route = S.data.routes[conv];
    return route?.title && route.title !== 'ChatGPT' ? route.title :
      S.data.order[conv]?.find((m) => m.role === 'user' && m.t)?.t || '对话 ' + conv.slice(-8);
  }
  function groupName(conv, current = true) {
    return [current && conv === S.conv ? '当前' : '', S.data.routes[conv]?.label, conversationTitle(conv)].filter(Boolean).join(' · ');
  }
  function cancelJump() {
    S.pending?.search?.abort();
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
    if (S.conv !== req.conv || !getMessages().length) {
      req.mounted = null;
      return;
    }
    // 点击后侧栏先切换，旧消息可能尚未卸载。等目标时间线挂载稳定再开始滚动。
    const sc = timeline();
    if (!sc || S.locating) return;
    if (req.mounted !== sc) {
      req.mounted = sc;
      req.ready = Date.now() + 300;
      return;
    }
    if (Date.now() < req.ready) return;
    const mk = marksOf(req.conv).find((m) => m.id === req.id);
    cancelJump();
    if (mk) locate(mk);
  }
  function watchJumpInput(req) {
    const search = req.search = new AbortController();
    const interrupt = () => {
      if (S.pending !== req) return;
      cancelJump();
      ui.toast.style.display = 'none';
    };
    for (const type of ['wheel','pointerdown','touchstart','keydown']) {
      window.addEventListener(type, interrupt, {capture:true, passive:true, signal:search.signal});
    }
  }
  async function openDesktop(req, route) {
    const available = el => isVisible(el) && !el.matches(':disabled,[aria-disabled="true"],[aria-busy="true"],[inert]') &&
      !el.closest('[aria-hidden="true"],[inert]');
    const expanded = new Set();
    function expand(key, el) {
      if (!el || expanded.has(key) || !available(el)) return false;
      expanded.add(key);
      el.click();
      return true;
    }
    const started = Date.now();
    let lastClick = 0, clicks = 0, lastPage = '', lastScroll = -1;
    try {
      while (S.loaded && S.pending === req && Date.now() < Math.min(req.until, started + 15000)) {
        checkConv();
        if (S.pending !== req) return;
        if (S.conv === req.conv) {
          await sleep(150);
          continue;
        }
        const rows = Array.from(document.querySelectorAll(THREAD));
        // 同一对话可能有隐藏副本，旧侧栏 ID 也可能已变。优先按稳定的对话 ID 找可用入口。
        const row = rows.find(el => threadMatches(el, req.conv) && available(el)) ||
          rows.find(el => el.dataset.appActionSidebarThreadId === route?.thread &&
            (!el.dataset.sidebarArchiveThreadId || el.dataset.sidebarArchiveThreadId === route.archive) && available(el));
        if (row) {
          if (clicks < 2 && Date.now()-lastClick > 2500) {
            clicks++;
            lastClick = Date.now();
            row.click();
          }
        } else if (!clicks) {
          const section = Array.from(document.querySelectorAll('[data-app-action-sidebar-section]')).find(el =>
            (route?.project ? /^(projects|项目)$/i : /^(recents?|最近|最近对话)$/i).test(el.dataset.appActionSidebarSectionHeading));
          const project = Array.from(document.querySelectorAll(PROJECT)).find(el =>
            el.dataset.appActionSidebarProjectId === route?.project && available(el));
          // 每次展开都可能替换整棵列表，下一轮重新查询，不复用旧节点。
          if (expand('sidebar', document.querySelector('[data-app-shell-sidebar-toggle][aria-expanded="false"]')) ||
              expand('section', section?.querySelector('[data-app-action-sidebar-section-toggle][aria-expanded="false"]')) ||
              expand('project', project?.dataset.appActionSidebarProjectCollapsed === 'true' && project)) {
            await sleep(180);
            continue;
          }
          const list = route?.project ? Array.from(document.querySelectorAll('[data-app-action-sidebar-project-list-id]'))
            .find(el => el.dataset.appActionSidebarProjectListId === route.project && isVisible(el)) : section;
          const more = Array.from(list?.querySelectorAll('button,[role="button"]') || []).find(el =>
            !el.closest(THREAD) && available(el) &&
            /^(展开显示|显示全部|显示更多|查看更多|展开全部|加载更多|show (all|more)|load more)$/i.test(el.textContent.trim()));
          if (more) {
            const page = list.querySelectorAll(THREAD).length + ':' + more.textContent.trim();
            if (lastPage !== page) { lastPage = page; more.click(); }
          } else if (section && !route?.project && Date.now()-started > 500) {
            // 最近对话滚到底部才会请求下一页。只在列表变长后继续滚动。
            const sc = section.closest('[data-app-action-sidebar-scroll]');
            if (sc && sc.scrollHeight > sc.clientHeight && sc.scrollHeight !== lastScroll) {
              lastScroll = sc.scrollHeight;
              sc.scrollTo({top:lastScroll,behavior:'instant'});
            }
          }
        }
        await sleep(150);
      }
      if (S.pending === req && S.loaded) toast(S.conv === req.conv ? '正在等待对话加载…' :
        '尚未打开「' + groupName(req.conv) + '」，手动打开后会接着定位。', true);
    } finally { req.search.abort(); }
  }
  async function jumpToMark(conv, mk) {
    cancelJump();
    if (conv === S.conv) { await locate(mk); return; }
    if (conv === 'new') { toast('这条标记还没有可用的对话链接'); return; }
    const req = { conv, id: mk.id, until: Date.now() + 60000 };
    S.pending = req;
    const isDesktop = desktop();
    if (isDesktop) watchJumpInput(req);
    if (S.rev !== S.savedRev && !(await saveNow())) {
      if (S.pending === req) cancelJump();
      return;
    }
    if (S.pending !== req) return;
    const route = S.data.routes[conv];
    toast('正在打开目标对话…', true);
    if (isDesktop) { await openDesktop(req, route); return; }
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
:host([popover]){position:fixed;inset:0 auto auto 0;width:0;height:0;overflow:visible;margin:0;padding:0;border:0;background:none}
:host([popover])::backdrop{background:transparent;pointer-events:none}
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
/* 顶边拉手随面板一起定位，内容在内层滚动，避免裁掉拉手或遮住标题栏。 */
.cbkm-panel{position:fixed;-webkit-app-region:no-drag;pointer-events:none;color:var(--fg);padding-top:26px;display:none;flex-direction:column;z-index:2}
.cbkm-surface{display:flex;flex-direction:column;min-height:0;pointer-events:auto;background:var(--bg);border:1px solid var(--line);border-radius:14px;box-shadow:var(--shadow);overflow:auto}
:host([data-panel="open"]) .cbkm-panel{display:flex}
.cbkm-head{flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;padding:10px 10px 8px 14px;border-bottom:1px solid var(--line)}
.cbkm-title{font-size:14px;font-weight:600;display:flex;align-items:center;gap:6px}
.cbkm-title .cbkm-count{position:static;background:var(--chip);color:var(--chipfg)}
.cbkm-top{position:absolute;top:0;left:50%;transform:translateX(-50%);width:84px;height:34px;pointer-events:auto;z-index:1;color:#26313b;font-size:12px;font-weight:500;line-height:16px;border-radius:16px}
.cbkm-top>*{position:absolute;pointer-events:none}
.cbkm-top-crest{left:50%;bottom:7px;transform:translateX(-50%);width:84px;height:20px;fill:white;filter:drop-shadow(0 -1px 1px #15233118);transition:width .27s,height .27s}
.cbkm-top-arrow{top:10px;left:calc(50% - 11px);width:22px;height:16px;stroke-linecap:round;stroke-linejoin:round;transition:transform .27s}
.cbkm-top span{top:7px;left:50%;white-space:nowrap;opacity:0;transform:translate(-50%,5px);transition:opacity .2s,transform .23s}
.cbkm-top:is(:hover,:focus-visible){width:146px}
.cbkm-top:is(:hover,:focus-visible) .cbkm-top-crest{width:146px;height:26px}
.cbkm-top:is(:hover,:focus-visible) .cbkm-top-arrow{transform:translate(-30px,-3px) scale(.82)}
.cbkm-top:is(:hover,:focus-visible) span{opacity:1;transform:translate(calc(-50% + 10px),0)}
.cbkm-top:focus-visible{outline:2px solid var(--fg);outline-offset:1px}
@media(prefers-reduced-motion:reduce){.cbkm-top>*{transition:none}}
.cbkm-tools{display:flex;align-items:center;gap:3px}
.cbkm-settings{display:inline-grid;place-items:center;width:30px;height:32px;color:var(--muted);border-radius:8px;flex-shrink:0}
.cbkm-settings svg{display:block;width:21px;height:21px;transform:translateY(1px);stroke-linecap:round;stroke-linejoin:round}
.cbkm-settings:hover{background:var(--hover);color:var(--fg)}
.cbkm-tool{border:1px solid var(--line);background:transparent;color:var(--muted);font-size:12px;padding:3px 8px;border-radius:8px}
.cbkm-tool:hover{background:var(--hover);color:var(--fg)}
.cbkm-tool[data-warn="1"]{color:var(--danger);border-color:var(--danger)}
.cbkm-tabs{display:flex;gap:4px;margin:9px 12px 3px;padding:3px;background:var(--hover);border-radius:10px}
.cbkm-tabs button{flex:1;padding:5px;font-size:12px;color:var(--muted);border-radius:8px}
.cbkm-tabs button[aria-pressed=true]{background:var(--bg);color:var(--fg);font-weight:600;box-shadow:0 1px 3px #0002}
.cbkm-category+.cbkm-category{margin-top:10px}
.cbkm-category-head{display:flex;align-items:center;gap:6px;position:sticky;top:0;z-index:1;padding:2px 4px;background:var(--bg)}
.cbkm-category-title{display:flex;flex:1;align-items:center;gap:10px;padding:7px 6px;font-size:14px;line-height:20px;text-align:left;color:var(--muted);border-radius:7px}
.cbkm-category-title::after{content:"";width:6px;height:6px;border:solid currentColor;border-width:0 1.2px 1.2px 0;transform:rotate(-45deg)}
.cbkm-category-title[aria-expanded=true]::after{transform:translateY(-2px) rotate(45deg)}
.cbkm-category-title:enabled:hover{color:var(--fg)}
.cbkm-category-bulk{display:grid;place-items:center;width:27px;height:27px;border-radius:7px;color:var(--fg);background:color-mix(in srgb,var(--fg) 6%,var(--bg))}
.cbkm-category-bulk svg{width:17px;height:17px;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
.cbkm-category-bulk:enabled:hover{background:color-mix(in srgb,var(--fg) 12%,var(--bg))}
.cbkm-category-head button:disabled{cursor:default}
.cbkm-category-bulk:disabled{color:var(--muted);opacity:.55}
.cbkm-category-head button:focus-visible,.cbkm-group:focus-visible{outline:2px solid #529bee;outline-offset:-2px}
.cbkm-tasks .cbkm-category-body{padding-left:5px}
.cbkm-folder-count{margin-left:auto;flex:none;color:var(--muted);font-size:11px}
.cbkm-group:hover{background:var(--hover)}
.cbkm-folder-row{display:flex;align-items:center;gap:10px;width:100%;padding:8px 9px;border-radius:9px;text-align:left;font-size:14px;line-height:20px;color:color-mix(in srgb,var(--fg) 84%,var(--bg))}
.cbkm-folder-row:disabled{cursor:default;opacity:1}
.cbkm-folder-row:enabled:hover,.cbkm-folder-row[aria-expanded=true]{background:var(--hover);color:var(--fg)}
.cbkm-folder-row:focus-visible{outline:2px solid #529bee;outline-offset:-2px}
.cbkm-folder-row svg{flex:none;width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.6;stroke-linecap:round;stroke-linejoin:round}
.cbkm-folder-name{white-space:nowrap;text-overflow:ellipsis;overflow:hidden}
.cbkm-folder-items{margin:2px 0 5px 17px;padding-left:5px;border-left:1px solid var(--line)}
.cbkm-group[aria-current=true] .cbkm-group-name{color:#315fb8}
:host([data-theme=dark]) .cbkm-group[aria-current=true] .cbkm-group-name{color:#b6d2ff}
.cbkm-group{display:flex;align-items:center;gap:9px;width:100%;padding:6px 9px;border-radius:8px;text-align:left;font-size:13px;font-weight:500;color:var(--fg)}
.cbkm-group::before{content:"";flex:none;width:7px;height:7px;border:solid var(--muted);border-width:0 1.6px 1.6px 0;transform:rotate(-45deg)}
.cbkm-group[aria-expanded=true]::before{transform:translateY(-2px) rotate(45deg)}
.cbkm-group-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cbkm-group-count{flex:none;font-size:11px;font-weight:500;line-height:19px;color:var(--muted);background:var(--hover);border-radius:10px;padding:0 7px}
.cbkm-group:hover .cbkm-group-count{background:var(--bg)}
.cbkm-turn+.cbkm-turn{margin-top:4px}
.cbkm-turn-toggle{display:grid;grid-template-columns:8px minmax(0,1fr);width:100%;gap:3px 9px;padding:7px 9px;text-align:left;color:var(--fg);border-radius:8px}
.cbkm-turn-toggle::before{content:"";width:7px;height:7px;margin-top:6px;border:solid var(--muted);border-width:0 1.6px 1.6px 0;transform:rotate(-45deg)}
.cbkm-turn-toggle[aria-expanded=true]::before{transform:translateY(-2px) rotate(45deg)}
.cbkm-turn-toggle:focus-visible{outline:2px solid #529bee;outline-offset:-2px}
.cbkm-turn-toggle:hover{background:var(--hover)}
.cbkm-turn-toggle:hover .cbkm-group-count{background:var(--bg)}
.cbkm-turn-heading{display:flex;align-items:center;flex-wrap:wrap;gap:2px 8px;font-size:12px;line-height:19px}
.cbkm-turn-label{font-weight:600;margin-right:auto}
.cbkm-turn-time{color:var(--muted);font-size:11px;font-variant-numeric:tabular-nums}
.cbkm-turn-ask{grid-column:2;color:var(--muted);font-size:12px;line-height:1.5;overflow-wrap:anywhere}
.cbkm-turn-toggle[aria-expanded=false] .cbkm-turn-ask{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.cbkm-group-items>.cbkm-turn{margin-left:9px}
.cbkm-turn-items .cbkm-item{padding:5px 8px 7px 11px}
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
.cbkm-selpop button{display:grid;place-items:center;padding:0;min-width:32px;height:32px;border-radius:16px}
.cbkm-selpop button[hidden]{display:none}
.cbkm-selpop svg{width:20px;height:20px;pointer-events:none;stroke-linecap:round;stroke-linejoin:round;overflow:visible}
.cbkm-selpop .cbkm-unmark:hover{color:var(--danger)}
.cbkm-selpop button:focus-visible{outline:2px solid #529bee;outline-offset:-2px}
@media(max-width:300px){.cbkm-selpop button{min-width:25px}.cbkm-selpop{gap:0}}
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
.cbkm-prefs{min-height:0;overflow-y:auto;overscroll-behavior:contain;padding:12px 14px;border-bottom:1px solid var(--line);font-size:13px;line-height:1.5}
.cbkm-options-title{display:flex;align-items:center;justify-content:space-between;gap:8px}
.cbkm-guide[hidden],.cbkm-options[hidden]{display:none}
.cbkm-prefs .cbkm-guide small{margin:4px 0 10px}
.cbkm-guide-item{display:block;width:100%;padding:9px 11px;margin:6px 0;text-align:left;background:var(--hover);border:1px solid transparent;border-radius:9px}
.cbkm-guide-item:is(:hover,:focus-visible){border-color:var(--muted)}
.cbkm-guide-item span{display:block;font-size:12px;line-height:1.55;color:var(--muted);margin-top:3px}
.cbkm-empty .cbkm-get-started{display:block;margin-top:12px;font-size:12px;padding:6px 10px}
.cbkm-surface:has(.cbkm-prefs:not([hidden])){overflow:hidden}
.cbkm-prefs:not([hidden])~:is(.cbkm-list,.cbkm-tabs){display:none}
.cbkm-prefs strong{font-weight:600}
.cbkm-prefs label{display:flex;align-items:center;gap:7px;cursor:pointer;margin-top:8px}
.cbkm-prefs input{margin:0;accent-color:var(--fg);width:15px;height:15px}
.cbkm-prefs small{display:block;color:var(--muted);font-size:11px;margin-top:8px}
.cbkm-shot-settings{display:flex;align-items:center;flex-wrap:wrap;gap:4px 8px;border-top:1px solid var(--line);margin-top:12px;padding-top:10px}
.cbkm-shot-settings label{margin:0 auto 0 0;font-weight:600}
.cbkm-shot-settings small{flex-basis:100%;margin-top:0;overflow-wrap:anywhere}
.cbkm-shot-saved{display:table;margin:5px 0;padding:2px 8px;border-radius:7px;font-size:12px;line-height:1.6;font-weight:600;color:#09664c;background:#dcf7ec}
:host([data-theme=dark]) .cbkm-shot-saved{background:#163c33;color:#83eac0}
.cbkm-shot-saved{cursor:zoom-in}
.cbkm-shot-saved:is(:hover,:focus-visible){box-shadow:inset 0 0 0 1px currentColor}
.cbkm-viewer,.cbkm-delete-confirm{pointer-events:auto}
.cbkm-viewer::backdrop,.cbkm-delete-confirm::backdrop{pointer-events:auto;background:rgba(9,16,29,.78);backdrop-filter:blur(4px)}
.cbkm-viewer[open]{position:fixed;inset:0;margin:0;width:100vw;height:100vh;max-width:none;max-height:none;border:0;padding:0;background:none;display:grid;place-items:center;overflow:hidden;color:white;cursor:zoom-out;user-select:none;-webkit-app-region:no-drag}
.cbkm-viewer canvas{max-width:calc(100vw - 132px);max-height:calc(100vh - 124px);border-radius:5px;box-shadow:0 10px 48px #0006;cursor:default}
.cbkm-viewer canvas{touch-action:none;transform-origin:center}
.cbkm-viewer .cbkm-zoom:not([hidden]){top:16px;left:16px;height:34px;width:auto;min-width:62px;padding:0 12px;font-size:13px;font-variant-numeric:tabular-nums}
.cbkm-viewer button,.cbkm-view-count{position:absolute;z-index:1;color:white;border:1px solid #ffffff35;background:#0c1728b8;border-radius:22px}
.cbkm-viewer button:not([hidden]){display:grid;place-items:center;width:42px;height:42px}
.cbkm-viewer button:is(:hover,:focus-visible){background:#356acb;border-color:#ffffff80}
.cbkm-viewer svg{width:23px;height:23px;stroke-linecap:round;stroke-linejoin:round}
.cbkm-view-close{right:16px;top:16px}
.cbkm-prev{left:12px}
.cbkm-next{right:12px}
.cbkm-view-count{bottom:18px;padding:5px 16px;font-size:13px;font-variant-numeric:tabular-nums}
.cbkm-view-status{font-size:14px;max-width:60vw;text-align:center}
@media(max-width:520px){.cbkm-viewer canvas{max-width:96vw}.cbkm-viewer .cbkm-prev,.cbkm-viewer .cbkm-next{bottom:14px}}
.cbkm-delete-confirm::backdrop{background:#10192c66}
.cbkm-delete-confirm{color:var(--fg);background:var(--bg);border:1px solid var(--line);border-radius:16px;box-shadow:var(--shadow);width:min(398px,94vw);padding:22px;-webkit-app-region:no-drag;font-size:14px}
.cbkm-delete-confirm strong{font-size:16px}
.cbkm-delete-confirm p{color:var(--muted);line-height:1.65;margin:10px 0 18px}
.cbkm-delete-actions{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap}
.cbkm-delete-actions button{border-radius:9px;padding:7px 11px;font-size:13px;background:var(--hover)}
.cbkm-delete-actions .cbkm-delete-images{background:#b92b3a;color:#fff}
.cbkm-delete-actions button:hover{filter:brightness(.9)}
.cbkm-delete-actions button:disabled{opacity:.65;cursor:wait}
.cbkm-crop{position:fixed;inset:0;z-index:20;cursor:crosshair;overflow:hidden;user-select:none;touch-action:none;-webkit-app-region:no-drag;pointer-events:auto}
.cbkm-crop-box{position:absolute;left:0;top:0;width:0;height:0;outline:2px solid #65aaff;box-shadow:0 0 0 200vmax #0b142867;pointer-events:none}
.cbkm-crop-tip{position:absolute;top:20px;left:50%;transform:translateX(-50%);width:max-content;max-width:94vw;font-size:13px;line-height:1.5;padding:8px 15px;text-align:center;color:#fff;background:#152038ee;border:1px solid #ffffff24;border-radius:14px;pointer-events:none}
:host([data-capturing]) > :not(.cbkm-crop){visibility:hidden!important}
:host([data-capturing=save]) .cbkm-crop{cursor:wait}
:host([data-capturing=save]) .cbkm-crop>*{visibility:hidden}
@media(max-width:340px){.cbkm-selpop button{min-width:26px}.cbkm-selpop{gap:0;max-width:calc(100vw - 16px);flex-wrap:wrap}}
.cbkm-list,.cbkm-editor textarea{overscroll-behavior:contain}
.cbkm-note{display:block;text-align:left;font-size:12px;color:var(--muted);margin-top:6px;line-height:1.6;max-width:100%;overflow-wrap:anywhere;white-space:pre-wrap}
.cbkm-note.filled{font-size:13px;width:100%;color:var(--fg);padding:4px 8px;border-left:3px solid var(--chip);background:color-mix(in srgb,var(--chip) 16%,transparent);border-radius:0 6px 6px 0}
.cbkm-note.filled::before{content:"我的想法";display:block;font-size:11px;font-weight:600;color:var(--muted)}
.cbkm-note:hover{color:var(--chipfg);background:var(--chip);border-radius:5px}
.cbkm-foot{display:flex;align-items:center;justify-content:flex-end;gap:5px;padding:10px;flex-wrap:wrap}
.cbkm-quit{padding:6px 8px;border:1px solid var(--line);border-radius:8px;font-size:12px;color:var(--fg)}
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

  // 手动浮层不抢输入焦点，让标记工具优先于页面内的固定按钮。
  function installOverlay(host) {
    if (host.showPopover) {
      host.popover = 'manual';
      try { host.showPopover(); } catch { host.removeAttribute('popover'); }
    }
  }

  function watchPopups(host) {
    if (typeof window.cbkmPopup !== 'function') return;
    let previous;
    function report(open) {
      if (previous === open) return;
      previous = open;
      try { window.cbkmPopup(open ? '1' : '0'); } catch {}
    }
    function nearSwitch() {
      const rect = ui.launcher.getBoundingClientRect();
      const right = innerWidth - rect.right;
      return rect.top < 56 && right < 250 && right + rect.width > 140;
    }
    function update() {
      report(document.hasFocus() && !document.hidden && (
        S.panelOpen || !ui.editor.hidden || !ui.palette.hidden || ui.selPop.style.display === 'flex'
        || !!host.dataset.capturing || !!ui.shadow.querySelector('dialog[open]')
        || nearSwitch() || [...document.querySelectorAll('dialog[open], [role="dialog"][aria-modal="true"], [role="menu"]')]
          .some(el => el.checkVisibility?.({visibilityProperty:true}) ?? el.getClientRects().length > 0)
      ));
    }
    const observer = new MutationObserver(update);
    observer.observe(host, {attributes:true, attributeFilter:['data-panel','data-capturing']});
    for (const el of [ui.editor,ui.palette,ui.selPop,ui.launcher])
      observer.observe(el,{attributes:true,attributeFilter:['hidden','style']});
    observer.observe(ui.shadow,{childList:true});
    ui.updatePopup = update;
    listen(window,'focus',update);
    listen(window,'blur',()=>report(false));
    listen(window,'pagehide',()=>report(false));
    listen(window,'pageshow',update);
    listen(document,'visibilitychange',update);
    listen(document,'toggle',update,true);
    lifetime.signal.addEventListener('abort',()=>{observer.disconnect();report(false);},{once:true});
    host.cbkmSyncPopup = () => { previous = undefined; update(); };
    update();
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
    host.dataset.version = '4.3.3';
    const shadow = host.attachShadow({ mode: 'open' });
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(UI_CSS + (typeof boardCSS==='string'?boardCSS:''));
      shadow.adoptedStyleSheets = [sheet];
    } catch (e) {
      const st = document.createElement('style');
      st.textContent = UI_CSS + (typeof boardCSS==='string'?boardCSS:'');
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
    const toStart = toolIcon('cbkm-top','回到当前对话第一轮',[
      ['M3 10l6.7-5.1a2.1 2.1 0 0 1 2.6 0L19 10','none','currentColor',2]
    ]);
    toStart.removeAttribute('title');
    const arrow = toStart.firstElementChild;
    arrow.setAttribute('class','cbkm-top-arrow');
    arrow.setAttribute('viewBox','0 0 22 16');
    const crest = document.createElementNS(arrow.namespaceURI,'svg');
    crest.setAttribute('class','cbkm-top-crest');
    crest.setAttribute('viewBox','0 0 84 20');
    crest.setAttribute('preserveAspectRatio','none');
    crest.setAttribute('aria-hidden','true');
    const curve = document.createElementNS(arrow.namespaceURI,'path');
    curve.setAttribute('d','M0 20V19C14 19 16 0 32 0H52C68 0 70 19 84 19V20Z');
    crest.append(curve);
    toStart.prepend(crest);
    toStart.append(h('span','','回到顶部'));
    toStart.addEventListener('click',jumpToStart);
    head.appendChild(title);
    const tools = h('div', 'cbkm-tools');
    ui.hlBtn = h('button', 'cbkm-tool', '高亮：开');
    ui.hlBtn.title = '显示 / 隐藏原文上的高亮';
    ui.clearBtn = h('button', 'cbkm-tool cbkm-clear', '清空');
    ui.clearBtn.title = '删除本对话的全部标记';
    const closeBtn = h('button', 'cbkm-tool', '✕');
    closeBtn.title = '收起面板';
    ui.settings = toolIcon('cbkm-settings','设置',[
      ['M9.5 3.6 10 2h4l.5 1.6 2.1 1.2 1.7-.4 2 3.5-1.2 1.3v2.4l1.2 1.4-2 3.5-1.7-.4-2.1 1.2L14 19h-4l-.5-1.7-2.1-1.2-1.7.4-2-3.5 1.2-1.4V9.2L3.7 7.9l2-3.5 1.7.4z'],
      ['M15 10.5a3 3 0 1 1-6 0 3 3 0 1 1 6 0']
    ]);
    ui.settings.title = '设置保存方式、截图和整理思绪';
    ui.settings.setAttribute('aria-expanded', 'false');
    tools.append(ui.hlBtn, ui.clearBtn, closeBtn);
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
    ui.export = h('button', 'cbkm-export', '保存为 Markdown');
    ui.export.addEventListener('click', exportMarkdown);
    ui.quit = h('button', 'cbkm-quit', '退出助手');
    ui.quit.title = '按退出时的保存设置处理标记和想法，ChatGPT 继续运行。';
    ui.quit.addEventListener('click', requestQuit);
    ui.foot.append(ui.settings, ui.export, ui.quit);
    host.cbkmExit = {
      sync: syncExitSetting,
      take: id => {
        if (id !== ui.change?.id || ui.change.sent) return;
        ui.change.sent = true;
        return ui.change.always;
      },
      requested: id => Boolean(id && id === ui.quitId),
      prepare: async () => {
        if (ui.board && !await ui.board.prepare()) return 'storage';
        if (ui.shotJob || ui.removal?.started) return 'capture';
        if (ui.pendingExport) return 'export';
        if (ui.status.hasAttribute('data-error') && ui.editing) return 'storage';
        return S.rev === S.savedRev || await saveNow() ? 'ready' : 'storage';
      },
      cancel: cancelQuit,
      dispose,
    };
    listen(window, 'cbkm-export-result', exportResult);
    const surface = h('div','cbkm-surface');
    surface.append(head, buildSettings(), tabs, ui.list, ui.foot);
    ui.panel.append(toStart, surface);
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
    buildSelectionTools();
    shadow.appendChild(ui.selPop);
    buildPalette();
    buildEditor();

    ui.toast = h('div', 'cbkm-toast');
    shadow.appendChild(ui.toast);

    (document.body || document.documentElement).appendChild(host);
    installOverlay(host);
    watchPopups(host);
    setupLauncher();
  }
  // 截图目录由桌面助手管理。页面仅保留文件引用和用于显示的目录说明。
  function setupShots() {
    const row = h('div','cbkm-shot-settings');
    const label = h('label');
    ui.enableShots = h('input','cbkm-enable-shots');
    ui.enableShots.type = 'checkbox';
    ui.enableShots.disabled = true;
    label.append(ui.enableShots, document.createTextNode('启用截图'));
    ui.chooseShots = h('button','cbkm-tool cbkm-choose-shots','更改文件夹');
    ui.chooseShots.hidden = true;
    ui.shotStatus = h('small','cbkm-shot-status','选择图片文件夹后，选中文字点剪刀即可框选。');
    ui.shotStatus.setAttribute('role','status');
    row.append(label, ui.chooseShots, ui.shotStatus);
    ui.options.append(row);
    function request(type, e) {
      if (!e.isTrusted || ui.shotJob || !window.cbkmScreenshot) return;
      ui.enableShots.checked = !!ui.shotKey;
      ui.enableShots.disabled = ui.chooseShots.disabled = true;
      ui.shotStatus.textContent = type === 'choose' ? '请在系统窗口中选择文件夹…' : '正在关闭截图…';
      ui.shotJob = {id:uid(), request:{type}};
      window.cbkmScreenshot(ui.shotJob.id);
    }
    ui.enableShots.addEventListener('change',e=>request(ui.enableShots.checked?'choose':'disable',e));
    ui.chooseShots.addEventListener('click',e=>request('choose',e));
    ui.host.cbkmShots = {
      previewRef: id=>ui.viewer?.id===id ? {ref:ui.viewer.ref,token:cbkmImageKey} : null,
      show: showImage,
      deleting(id) {
        const job=ui.removal;
        if (!job?.started || job.id!==id || job.sent) return;
        job.sent=true;
        return {refs:job.refs,token:cbkmImageKey};
      },
      confirm: commitRemoval,
      removed: didRemove,
      take(id) {
        const job = ui.shotJob;
        if (!job || job.id !== id || job.sent) return;
        job.sent = true;
        return job.request;
      },
      sync(info,status,id) {
        const job = ui.shotJob;
        if (job?.id === id) {
          if (job.request.type === 'capture') finishShot('截图保存失败，未更改标记');
          else {
            ui.shotJob = null;
            if (status === 'error' || status === 'busy') toast('未更改截图设置，请选择可写入的文件夹');
          }
        }
        ui.shotKey = info.enabled ? info.key : null;
        ui.enableShots.checked = !!ui.shotKey;
        ui.enableShots.disabled = ui.chooseShots.disabled = !!ui.shotJob || !!info.error;
        ui.chooseShots.hidden = !ui.shotKey && !info.missing;
        ui.shotButton.hidden = !ui.shotKey;
        ui.shotStatus.textContent = info.error ? '无法读取截图设置' :
          info.missing ? '文件夹不可用，请重新选择' :
          info.enabled ? '保存到 ' + info.folder : '选择图片文件夹后，选中文字点剪刀即可框选。';
        if (S.panelOpen) ui.placePanel();
      },
      commit: commitShot,
    };
  }
  function closeViewer() {
    const view=ui.viewer;
    if (!view) return;
    ui.viewer=null;
    clearTimeout(view.timer);
    ui.skipDialogKey=performance.now()+300;
    view.disposeZoom();
    view.dialog.close();
    view.dialog.remove();
    view.canvas.width=view.canvas.height=0;
    view.trigger.focus({preventScroll:true});
  }
  async function showImage(id,png) {
    const view=ui.viewer;
    if (!view || view.id!==id) return;
    clearTimeout(view.timer);
    let bitmap;
    try {
      if (!png) throw Error();
      const bytes=Uint8Array.fromBase64 ? Uint8Array.fromBase64(png) : Uint8Array.from(atob(png),s=>s.charCodeAt(0));
      bitmap=await createImageBitmap(new Blob([bytes],{type:'image/png'}));
      if (ui.viewer!==view || view.id!==id) return;
      const canvas=view.canvas;
      canvas.width=bitmap.width;
      canvas.height=bitmap.height;
      canvas.getContext('2d').drawImage(bitmap,0,0);
      canvas.hidden=false;
      view.status.hidden=true;
    } catch {
      if (ui.viewer===view && view.id===id) view.status.textContent='无法读取这张截图，请检查原图是否已移动或删除';
    } finally { bitmap?.close(); }
  }
  function setupImageZoom(view) {
    const {dialog,canvas}=view;
    const label=h('button','cbkm-zoom','100%');
    label.title='恢复初始大小';
    label.setAttribute('aria-label','恢复初始大小');
    dialog.appendChild(label);
    let zoom=1, dx=0, dy=0, drag=null;
    function paint() {
      // 保留一部分图像在可见区域内，避免拖出窗口后无法再抓取。
      const limit=(screen,size)=>screen/2+size/2-Math.min(56,size/2);
      const mx=limit(dialog.clientWidth,canvas.offsetWidth*zoom);
      const my=limit(dialog.clientHeight,canvas.offsetHeight*zoom);
      dx=zoom>1 ? clamp(dx,-mx,mx) : 0;
      dy=zoom>1 ? clamp(dy,-my,my) : 0;
      canvas.style.transform='translate('+dx+'px,'+dy+'px) scale('+zoom+')';
      canvas.style.cursor=drag?'grabbing':zoom>1?'grab':'default';
      label.textContent=Math.round(zoom*100)+'%';
      label.hidden=zoom===1;
    }
    function stopDrag() {
      if (!drag) return;
      drag=null;
      paint();
    }
    function reset() {
      stopDrag();
      zoom=1;
      paint();
    }
    canvas.title='滚轮缩放 · 放大后按住左键拖动 · 双击复位';
    canvas.ondblclick=label.onclick=reset;
    dialog.addEventListener('wheel',e=>{
      e.preventDefault();
      e.stopPropagation();
      if (canvas.hidden || !e.deltaY || drag) return;
      const unit=e.deltaMode===1?16:e.deltaMode===2?dialog.clientHeight:1;
      const next=clamp(zoom*Math.exp(clamp(-e.deltaY*unit/550,-0.5,0.5)),0.25,8);
      const box=canvas.getBoundingClientRect();
      // 鼠标在图内时，让指针下的像素在缩放过程中留在原处。
      if (e.clientX>=box.left && e.clientX<=box.right && e.clientY>=box.top && e.clientY<=box.bottom) {
        dx+=(e.clientX-box.left-box.width/2)*(1-next/zoom);
        dy+=(e.clientY-box.top-box.height/2)*(1-next/zoom);
      }
      zoom=Math.abs(next-1)<0.001 ? 1 : next;
      paint();
    },{passive:false});
    canvas.onpointerdown=e=>{
      if (zoom<=1 || e.button!==0 || drag) return;
      e.preventDefault();
      drag={id:e.pointerId,x:e.clientX-dx,y:e.clientY-dy};
      paint();
    };
    dialog.onpointermove=e=>{
      if (!drag || e.pointerId!==drag.id) return;
      if (!(e.buttons&1)) return stopDrag();
      dx=e.clientX-drag.x;
      dy=e.clientY-drag.y;
      paint();
    };
    dialog.onpointerup=dialog.onpointercancel=e=>{
      if (drag?.id===e.pointerId) stopDrag();
    };
    const resize=new ResizeObserver(paint);
    resize.observe(dialog);
    window.addEventListener('blur',stopDrag);
    view.disposeZoom=()=>{window.removeEventListener('blur',stopDrag);resize.disconnect();stopDrag();};
    view.resetZoom=reset;
  }
  function openViewer(trigger,shots) {
    if (ui.viewer || !shots?.length) return;
    closePalette();
    closeEditor();
    const dialog=h('dialog','cbkm-viewer');
    const canvas=h('canvas','cbkm-view-image');
    const status=h('div','cbkm-view-status');
    const count=h('span','cbkm-view-count');
    const prev=toolIcon('cbkm-prev','上一张',[['M15 5l-7 7 7 7']]);
    const next=toolIcon('cbkm-next','下一张',[['M9 5l7 7-7 7']]);
    const close=toolIcon('cbkm-view-close','关闭预览',[['M6 6l12 12M6 18 18 6']]);
    prev.hidden=next.hidden=shots.length<2;
    dialog.setAttribute('aria-label','我的截图');
    count.setAttribute('aria-live','polite');
    status.setAttribute('role','status');
    const view=ui.viewer={trigger,dialog,canvas,status,index:0};
    function display(step) {
      view.index=(view.index+step+shots.length)%shots.length;
      count.textContent=(view.index+1)+' / '+shots.length;
      canvas.hidden=true;
      canvas.setAttribute('aria-label','截图 '+count.textContent);
      view.resetZoom();
      status.hidden=false;
      status.textContent='正在加载截图…';
      const id=view.id='view-'+uid();
      view.ref=shots[view.index];
      clearTimeout(view.timer);
      view.timer=setTimeout(()=>showImage(id,null),10000);
      try {window.cbkmScreenshot(id);} catch {showImage(id,null);}
    }
    prev.onclick=()=>display(-1);
    next.onclick=()=>display(1);
    close.onclick=closeViewer;
    // 从图片开始拖动，即使松开时指针已越过图片边缘，也不能当成点击空白。
    let backdrop=false;
    const blank=target=>target===dialog || target===status || target===count;
    dialog.onpointerdown=e=>{backdrop=blank(e.target);};
    dialog.onclick=e=>{if(backdrop && blank(e.target)) closeViewer();};
    dialog.oncancel=e=>{e.preventDefault();closeViewer();};
    dialog.onkeydown=e=>{
      e.stopPropagation();
      if (e.key==='ArrowLeft'||e.key==='ArrowRight') {
        e.preventDefault();
        if (shots.length>1) display(e.key==='ArrowLeft'?-1:1);
      }
    };
    setupImageZoom(view);
    dialog.append(canvas,status,prev,next,count,close);
    ui.shadow.appendChild(dialog);
    dialog.showModal();
    display(0);
  }
  function finishShot(message) {
    const job = ui.shotJob;
    if (!job) return;
    clearTimeout(job.timer);
    job.controller?.abort();
    job.layer?.remove();
    delete ui.host.dataset.capturing;
    ui.shotJob = null;
    if (job.existing && !job.mk.shots?.length) refreshHighlights();
    if (message) toast(message);
  }
  async function commitShot(id,ref) {
    const job = ui.shotJob;
    if (!job || job.id !== id || !job.sent || job.request.type !== 'capture' ||
        !/^[a-f0-9-]{36}\/CBKM-[a-f0-9-]{36}\.png$/.test(ref)) return false;
    const {conv,mk,color,range,msg,selectionText} = job;
    if (conv !== currentConvId() || conv !== S.conv || !msg.el.isConnected ||
        messageFromNode(range.startContainer)?.id !== msg.id || range.toString() !== selectionText ||
        !saveBeforeEdit()) {
      finishShot('选文已变化或无法保存，已取消截图');
      return false;
    }
    const list = marksOf(conv);
    const existing = list.find(m=>m.id===mk.id || markKey(m)===markKey(mk));
    if (job.existing && (!existing || prepareMark(msg,range,true)?.id!==existing.id)) {
      finishShot('原标记已变化，已取消截图');
      return false;
    }
    const before = structuredClone(S.data);
    const target = existing || mk;
    if (!target.shots?.length) target.color = color;
    target.shots = [...(target.shots || []),ref];
    if (!existing) list.push(target);
    rememberRoute();
    reportEdit = true;
    scheduleSave();
    const ok = await saveNow();
    if (!ok || !marksOf(conv).some(m=>m.shots?.includes(ref))) {
      if (!ok) { S.data = before; reportEdit = false; scheduleSave(); }
      fullRefresh();
      finishShot('标记未保存，已取消截图');
      return false;
    }
    fullRefresh();
    finishShot(target.shots.length>1?'已追加到原标记，共 '+target.shots.length+' 张截图':'截图已保存，选文已标记');
    return true;
  }
  function beginShot(selection) {
    if (!ui.shotKey || ui.shotJob || !window.cbkmScreenshot) return;
    const {msg,range} = selection;
    const mk = prepareMark(msg,range,true);
    if (!mk) return;
    const controller = new AbortController();
    const layer = h('div','cbkm-crop');
    const box = h('div','cbkm-crop-box');
    const tip = h('div','cbkm-crop-tip','拖动框选截图区域 · 松开保存 · Esc 或右键取消');
    layer.append(box,tip);
    const job = ui.shotJob = {id:uid(),layer,controller,conv:S.conv,mk,range,msg,
      selectionText:range.toString(),existing:marksOf(S.conv).includes(mk),color:currentColor().id,
      request:{type:'capture',key:ui.shotKey}};
    setPanel(false);
    window.getSelection()?.removeAllRanges();
    clearFlash();
    if (job.existing && !mk.shots?.length) refreshHighlights();
    ui.host.shadowRoot.appendChild(layer);
    ui.host.dataset.capturing = 'select';
    const on = (el,type,fn) => el.addEventListener(type,fn,{signal:controller.signal,capture:true,passive:false});
    const cancel = () => { if (ui.shotJob===job) finishShot('已取消截图'); };
    const stop = e => { e.preventDefault(); e.stopImmediatePropagation(); };
    on(window,'keydown',e=>{stop(e); if(e.key==='Escape') cancel();});
    on(window,'wheel',stop);
    on(window,'contextmenu',e=>{stop(e);cancel();});
    on(window,'resize',cancel);
    on(window,'blur',cancel);
    on(layer,'pointercancel',cancel);
    let start;
    function bounds(e) {
      const x=clamp(Math.round(e.clientX),0,document.documentElement.clientWidth);
      const y=clamp(Math.round(e.clientY),0,document.documentElement.clientHeight);
      return {x:Math.min(start.x,x),y:Math.min(start.y,y),width:Math.abs(x-start.x),height:Math.abs(y-start.y)};
    }
    on(layer,'pointerdown',e=>{
      if (!e.isTrusted || e.button!==0 || start) return;
      stop(e);
      layer.setPointerCapture(e.pointerId);
      start={x:Math.round(e.clientX),y:Math.round(e.clientY),id:e.pointerId};
    });
    on(layer,'pointermove',e=>{
      if (!start || start.id!==e.pointerId) return;
      const {x,y,width,height}=bounds(e);
      Object.assign(box.style,{left:x+'px',top:y+'px',width:width+'px',height:height+'px'});
      tip.textContent = width+' × '+height+'  ·  松开保存  ·  Esc 取消';
      tip.style.top = y<68 ? 'auto' : '20px';
      tip.style.bottom = y<68 ? '20px' : 'auto';
    });
    on(layer,'pointerup',e=>{
      if (!e.isTrusted || e.button!==0 || !start || start.id!==e.pointerId) return;
      stop(e);
      const region=bounds(e);
      if (region.width<5 || region.height<5) return cancel();
      Object.assign(job.request,region);
      controller.abort();
      ui.host.dataset.capturing='save';
      job.timer=setTimeout(()=>{if(ui.shotJob===job)finishShot('截图超时，未更改标记');},15000);
      // 等待裁剪框、提示和选文工具条从合成画面消失。
      requestAnimationFrame(()=>requestAnimationFrame(()=>{
        if (ui.shotJob!==job) return;
        if (document.hidden || currentConvId()!==job.conv) return cancel();
        try { window.cbkmScreenshot(job.id); }
        catch { finishShot('截图助手未连接，未更改标记'); }
      }));
    });
  }
  function buildSettings() {
    ui.prefs = h('div', 'cbkm-prefs');
    ui.prefs.hidden = true;
    const options=ui.options=h('div','cbkm-options');
    const top=h('div','cbkm-options-title');
    const guide=h('div','cbkm-guide');
    const how=h('button','cbkm-tool cbkm-how','功能指南');
    how.type='button';
    how.setAttribute('aria-expanded','false');
    top.append(h('strong', '', '退出时保存标记和想法'),how);
    options.append(top);
    guide.hidden=true;
    guide.append(h('strong','','功能指南'),h('small','','点一项找到对应开关，再自行勾选。关闭后保留已保存的文件。'));
    function showGuide(open,target){
      options.hidden=open;
      guide.hidden=!open;
      how.setAttribute('aria-expanded',String(open));
      ui.placePanel();
      ui.prefs.scrollTop=0;
      if(target){
        target.scrollIntoView({block:'nearest'});
        target.focus({preventScroll:true});
      }
    }
    for(const [id,title,detail,selector] of [
      ['board','整理思绪','选择脑图文件夹，回到「当前对话」点左下角「整理思绪」。标记会变成独立卡片。双击空白新建，拖动卡片边缘圆点连线，点问号查看更多操作。','.cbkm-enable-board'],
      ['shots','截图','选择图片文件夹，选中对话文字后点剪刀，拖动框选。分享 Markdown 时请一并检查图片与路径。','.cbkm-enable-shots'],
      ['vault','接入 Obsidian','仅在想用 Obsidian 继续编辑时开启。检测后选已有库，或自选位置新建仓库。脑图右上角可打开同一份白板。','.cbkm-vault-enable']
    ]){
      const jump=h('button','cbkm-guide-item cbkm-guide-'+id);
      jump.type='button';
      jump.append(h('strong','',title+'  ›'),h('span','',detail));
      jump.onclick=()=>showGuide(false,ui.prefs.querySelector(selector));
      guide.append(jump);
    }
    const back=h('button','cbkm-tool cbkm-guide-back','返回设置');
    back.onclick=()=>showGuide(false,how);
    guide.append(back);
    how.onclick=()=>showGuide(true,guide.querySelector('button'));
    ui.openGuide=()=>{
      if(ui.prefs.hidden)ui.settings.click();
      showGuide(true);
    };
    ui.prefs.append(options,guide);
    ui.choices = [];
    for (const [value, title] of [['ask','每次退出时询问'], ['always','以后都保存，不再询问']]) {
      const choice = h('input');
      choice.type = 'radio';
      choice.name = 'cbkm-exit-mode';
      choice.value = value;
      choice.checked = !!exitPolicy?.always === (value === 'always');
      const label = h('label');
      label.append(choice, document.createTextNode(title));
      options.append(label);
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
    options.append(ui.prefStatus);
    setupShots();
    if (typeof setupBoard === 'function') {
      ui.board=setupBoard({ui,h,toolIcon,uid,toast,token:cbkmImageKey,
        snapshot:()=>({conv:S.conv,title:groupName(S.conv,false),
          marks:sortedMarks().map((m,i)=>({id:m.id,anchor:markKey(m),text:excerpt(m),number:i+1}))})});
    }
    ui.settings.addEventListener('click', () => {
      options.hidden=false;guide.hidden=true;how.setAttribute('aria-expanded','false');
      ui.prefs.hidden = !ui.prefs.hidden;
      if (!ui.prefs.hidden) ui.prefs.scrollTop=0;
      ui.settings.setAttribute('aria-expanded', String(!ui.prefs.hidden));
      if (!ui.prefs.hidden && !ui.change) readExitSetting();
      if (!ui.prefs.hidden) ui.board?.refresh();
      if (!ui.prefs.hidden && !ui.shotJob) window.cbkmScreenshot?.('read');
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
      capture: '请先完成或取消截图操作',
      export: '请先完成或取消 Markdown 保存',
      storage: '有更改未能保留，请检查本地存储后重试',
    };
    toast(messages[reason] || '助手未响应，请重试');
  }
  function dispose() {
    closeViewer();
    closeDelete();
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
    delete ui.updatePopup;
    delete ui.host.cbkmSyncPopup;
    ui.board?.dispose();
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
      if (ui.viewer || ui.removal || ui.board?.isOpen() || path.includes(editor) || path.includes(ui.palette)) return;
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
    ui.context.textContent = snippet(excerpt(mk));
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
        let quote = excerpt(mk);
        const legacy = !mk.cuts?.length && quote.length === LEGACY_QUOTE_LIMIT && mk.e - mk.s > quote.length;
        if (legacy && conv === S.conv && messages.has(mk.mid)) {
          const text = rootText(messages.get(mk.mid));
          if (text.length >= mk.e && text.startsWith(quote, mk.s)) quote = text.slice(mk.s, mk.e);
        }
        lines.push('### 标记 ' + (index + 1), '', ...quote.split(/\r\n?|\n/).map(line => '> ' + line), '');
        if (legacy && quote.length === LEGACY_QUOTE_LIMIT) lines.push('（旧版仅保留了前 300 个字符）', '');
        const shots = Array.isArray(mk.shots) ? mk.shots : [];
        lines.push('**我的想法**', '', mk.note?.trim() ? mk.note : '（未填写）', '');
        if (shots.length) {
          lines.push('**我的截图**','');
          for (const ref of shots) lines.push('![我的截图](cbkm-png:'+ref+')','');
        }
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
  function askOf(mk, conv) {
    if (mk.ask) return mk.ask;
    const order = orderOf(conv);
    const i = order.findIndex((m) => m.id === mk.mid);
    for (let k = i - 1; k >= 0; k--) if (order[k].role === 'user' && order[k].t) return order[k].t;
    return null;
  }
  // 同一提问后的过程消息与正文共用最后一条回复的折叠键，沿用旧版正文的偏好。
  function turnKey(conv, mk) {
    const order = orderOf(conv);
    let i = mk.role === 'assistant' ? order.findIndex(m => m.id === mk.mid) : -1;
    while (i >= 0 && order[i+1]?.role === 'assistant') i++;
    return 'turn:' + JSON.stringify([conv, mk.role, order[i]?.id ?? mk.mid]);
  }
  function turnInfo(mk, conv) {
    if (mk.role === 'user') return {label:'我的提问', ask:''};
    const round = S.data.orderTop[conv] ? roundOf(mk.mid, conv) : 0;
    return {label:round ? '第 ' + round + ' 轮回答' : '回答', ask:askOf(mk, conv) || ''};
  }
  function markTime(mk) {
    const d = new Date(mk.t);
    const pad = n => String(n).padStart(2, '0');
    return pad(d.getMonth()+1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }
  function sidebarIndex() {
    const folders = new Map(), rows = new Map(), defaults = new Map();
    for (const el of document.querySelectorAll(PROJECT)) {
      const id = el.dataset.appActionSidebarProjectId;
      const label = el.dataset.appActionSidebarProjectLabel?.trim();
      if (id && label) {
        folders.set(id, label);
        const flag = el.dataset.appActionSidebarProjectDefault ?? el.dataset.isDefault;
        defaults.set(id, flag == null ? isDefaultName(label) : flag !== 'false');
      }
    }
    for (const row of document.querySelectorAll(THREAD)) {
      const project = projectOf(row)?.dataset.appActionSidebarProjectId;
      const name = row.dataset.appActionSidebarThreadTitle || row.dataset.threadTitle || row.ariaLabel;
      // 同一对话还可能出现在置顶或最近列表，优先使用项目下的行。
      for (const id of [row.dataset.sidebarArchiveThreadId, row.dataset.appActionSidebarThreadId.split(':').pop()]) {
        if (id && (project || !rows.has(id))) rows.set(id, {project, name});
      }
    }
    return {folders, rows, defaults};
  }
  // 目录由宿主提供，标记只决定目录下显示哪些对话。同名项目按稳定 ID 分开。
  function folderTree(convs) {
    const {folders, rows, defaults} = sidebarIndex();
    const tasks = [];
    const tree = new Map();
    const byLabel = new Map();
    function folder(key, label) {
      if (!tree.has(key)) tree.set(key, {key, label, children:[]});
      return tree.get(key);
    }
    for (const [id, label] of folders) {
      if (!defaults.get(id)) folder('folder:' + id, label);
      byLabel.set(label, byLabel.has(label) ? null : id);
    }
    // 侧栏中的对话按原顺序显示，折叠项目和未加载的旧对话使用保存的归属。
    const remaining = new Set(convs);
    const ordered = [...rows.keys()].filter(id => remaining.delete(id));
    for (const conv of [...ordered, ...remaining]) {
      const saved = S.data.routes[conv];
      const row = rows.get(conv);
      const project = row?.project || saved?.project || byLabel.get(saved?.label);
      const label = folders.get(project) || saved?.label;
      const name = row?.name?.trim() || conversationTitle(conv);
      // 项目收起后侧栏可能卸载子项，保留上次确认的名称和归属。
      if ((row?.name && name !== saved?.title) || (project && label &&
          (project !== saved?.project || label !== saved?.label))) {
        S.data.routes[conv] = {...saved, title:name, project, label};
        scheduleSave();
      }
      if (!label || (defaults.get(project) ?? isDefaultName(label))) {
        tasks.push({conv, name});
      } else {
        const key = project ? 'folder:' + project : 'legacy:' + label;
        folder(key, label).children.push({conv, name});
      }
    }
    return {projects:[...tree.values()], tasks};
  }
  // 无默认标识时仅匹配完整工作区名，避免把包含“默认”的普通项目误归为任务。
  function isDefaultName(label) {
    return /^(?:\d+[\s._-]+)?(?:(?:z-?code|codex|chatgpt|dsh)\s*)?(?:默认(?:工作区|项目)?|default(?:[ _-](?:workspace|project))?)$/i.test(label?.trim() || '');
  }
  function panelGroups() {
    if (!S.all) return [S.conv];
    return Object.keys(S.data.marks).filter((c) => marksOf(c).length)
      .sort((a, b) => (b === S.conv) - (a === S.conv) || marksOf(b).at(-1).t - marksOf(a).at(-1).t);
  }
  function restoreFolds(migrate = false) {
    try {
      const saved = safeParse(localStorage.getItem(foldKey));
      const legacy = migrate ? safeParse(sessionStorage.getItem(foldKey)) : null;
      const ids = Array.isArray(saved) ? saved : legacy;
      S.defaultFolds = !Array.isArray(ids);
      S.folded = new Set(Array.isArray(ids) ? ids.filter(id => typeof id === 'string') : []);
      // 旧版未分组的键可能与对话 ID 重名。存在同名对话时保留对话偏好。
      if (!S.data.marks.other?.length && S.folded.delete('other')) S.folded.add(TASKS);
      // 旧版会在每个窗口各存一份。已有的本地设置优先，包括明确展开全部的空数组。
      if (Array.isArray(legacy) && (Array.isArray(saved) || saveFolds())) {
        sessionStorage.removeItem(foldKey);
      }
    } catch { toast('暂时无法读取本地折叠状态'); }
  }
  function saveFolds() {
    try {
      S.defaultFolds = false;
      localStorage.setItem(foldKey, JSON.stringify([...S.folded]));
      return true;
    } catch {
      toast('折叠状态未能保存到本地，请检查存储空间');
      return false;
    }
  }
  function prepareFolds(groups) {
    const conversations = groups.map(g => g.conv);
    const keys = ui.folders.projects.filter(f => f.children.length).map(f => f.key);
    if (S.defaultFolds) S.folded = new Set(conversations);
    // 上一版用单独的标识合并空文件夹，整栏收起后无需再显示数量提示。
    if (S.folded.delete('folders:empty') && keys.every(k => S.folded.has(k))) S.folded.add(PROJECTS);
    const valid = new Set([PROJECTS, TASKS, ...conversations, ...keys]);
    for (const {conv, marks} of groups) for (const mk of marks) valid.add(turnKey(conv, mk));
    for (const id of S.folded) if (!valid.has(id)) S.folded.delete(id);
  }
  function toggleFold(key) {
    if (ui.colorTarget) closePalette();
    // 首次在当前对话收起一轮时，保留全部对话中标题默认收起的偏好。
    if (S.defaultFolds && !S.all) {
      S.folded = new Set(Object.keys(S.data.marks).filter(id => marksOf(id).length));
    }
    const fold = !S.folded.has(key);
    if (fold) S.folded.add(key);
    else S.folded.delete(key);
    saveFolds();
    for (const refresh of ui.foldButtons) refresh();
    return fold;
  }
  // 标题只控制本栏的可见性。右侧按钮批量操作本栏内的文件夹和对话。
  function appendCategory(key, label, entries, marks, present) {
    const projects = key === PROJECTS;
    const prefix = projects ? 'cbkm-projects' : 'cbkm-tasks';
    const section = h('section', 'cbkm-category ' + prefix);
    const header = h('div', 'cbkm-category-head');
    const toggle = h('button', 'cbkm-category-title ' + prefix + '-toggle', label);
    const bulk = toolIcon('cbkm-category-bulk ' + prefix + '-bulk', '', [
      ['M3 5h9M3 12h9M3 19h9'], ['M16 8l3-3 3 3M16 16l3 3 3-3']
    ]);
    const body = h('div', 'cbkm-category-body');
    body.id = prefix + '-items';
    toggle.setAttribute('aria-controls', body.id);
    bulk.setAttribute('aria-controls', body.id);
    header.append(toggle, bulk);
    section.append(header, body);
    ui.list.append(section);
    const keys = projects
      ? entries.flatMap(f => f.children.length ? [f.key, ...f.children.map(c => c.conv)] : [])
      : entries.map(c => c.conv);
    const turns = new Set();
    for (const conv of keys) {
      for (const mk of marks.get(conv) || []) turns.add(turnKey(conv, mk));
    }
    toggle.disabled = !entries.length;
    bulk.disabled = !entries.length;
    function updateButtons() {
      const open = entries.length > 0 && !S.folded.has(key);
      toggle.setAttribute('aria-expanded', String(open));
      toggle.title = (open ? '收起' : '展开') + label + '栏';
      const collapse = open && keys.every(id => !S.folded.has(id)) && ![...turns].some(id => S.folded.has(id));
      bulk.dataset.action = collapse ? 'collapse' : 'expand';
      bulk.title = (collapse ? '收起' : '展开') + '全部' + label;
      bulk.setAttribute('aria-label', bulk.title);
      bulk.querySelector('path:last-child').setAttribute('d', collapse
        ? 'M16 5l3 3 3-3M16 19l3-3 3 3'
        : 'M16 8l3-3 3 3M16 16l3 3 3-3');
    }
    function display() {
      body.hidden = !entries.length || S.folded.has(key);
      body.replaceChildren();
      if (!body.hidden) entries.forEach((entry, i) => {
        if (projects) appendFolder(entry, i, marks, present, body);
        else appendGroup(entry.conv, entry.name, marks.get(entry.conv), present, 'task-' + i, body);
      });
    }
    ui.foldButtons.push(updateButtons);
    updateButtons();
    display();
    toggle.addEventListener('click', () => {
      toggleFold(key);
      display();
      ui.placePanel();
    });
    bulk.addEventListener('click', () => {
      if (ui.colorTarget) closePalette();
      const collapse = bulk.dataset.action === 'collapse';
      S.folded.delete(key);
      if (!collapse) for (const id of turns) S.folded.delete(id);
      for (const id of keys.length ? keys : [key]) {
        if (collapse) S.folded.add(id);
        else S.folded.delete(id);
      }
      saveFolds();
      updateButtons();
      display();
      ui.placePanel();
      // 仅滚动标记列表，避免展开后停在原列表的中间或带动宿主对话。
      const top = section.getBoundingClientRect().top - ui.list.getBoundingClientRect().top;
      if (top < 0 || (!collapse && top > ui.list.clientHeight / 2)) ui.list.scrollTop += top - 6;
    });
  }
  function appendFolder({key, label, children}, index, marks, present, container) {
    const section = h('div', 'cbkm-folder');
    const button = h('button', 'cbkm-folder-row');
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS(icon.namespaceURI, 'path');
    icon.append(path);
    button.append(icon, h('span', 'cbkm-folder-name', label));
    button.title = label;
    section.append(button);
    container.append(section);
    const body = h('div', 'cbkm-folder-items');
    const count = h('span', 'cbkm-folder-count', children.length + ' 个对话');
    if (children.length) button.append(count);
    function display(fold) {
      path.setAttribute('d', fold
        ? 'M3 10h18M5 4h4l3 3h7a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z'
        : 'M3 18V6a2 2 0 0 1 2-2h4l3 3h6a2 2 0 0 1 2 2v2M3 18l2.5-6a2 2 0 0 1 2-1.2H21a1 1 0 0 1 1 1.4l-2.6 6.2A2.5 2.5 0 0 1 17 20H5a2 2 0 0 1-2-2Z');
      if (!children.length) return;
      button.setAttribute('aria-expanded', String(!fold));
      body.hidden = fold;
      count.hidden = !fold;
      body.replaceChildren();
      if (!fold) children.forEach(({conv, name}, i) =>
        appendGroup(conv, name, marks.get(conv), present, index + '-' + i, body));
    }
    button.disabled = !children.length;
    display(button.disabled || S.folded.has(key));
    if (button.disabled) return;
    body.id = 'cbkm-folder-' + index;
    button.setAttribute('aria-controls', body.id);
    button.addEventListener('click', () => {
      display(toggleFold(key));
      ui.placePanel();
    });
    section.append(body);
  }
  function appendGroup(conv, name, marks, present, index, container) {
    const section = h('div', 'cbkm-section');
    const button = h('button', 'cbkm-group');
    if (conv === S.conv) button.setAttribute('aria-current', 'true');
    button.append(h('span', 'cbkm-group-name', name), h('span', 'cbkm-group-count', marks.length + ' 条'));
    const body = h('div', 'cbkm-group-items');
    body.id = 'cbkm-group-' + index;
    button.setAttribute('aria-controls', body.id);
    function displayGroup(fold) {
      button.setAttribute('aria-expanded', String(!fold));
      button.title = (fold ? '展开' : '折叠') + ' · ' + name;
      body.hidden = fold;
      if (fold) body.replaceChildren();
      else appendTurns(conv, marks, present, body);
    }
    displayGroup(S.folded.has(conv));
    button.addEventListener('click', () => {
      displayGroup(toggleFold(conv));
      ui.placePanel();
    });
    section.append(button, body);
    container.appendChild(section);
  }
  function renderPanel(sig, present) {
    if (!sig) sig = panelSig();
    S.panelSig = sig;
    present = present || new Set(getMessages().map((m) => m.id));
    const groups = panelGroups().map((conv) => ({conv, marks: sortedMarks(conv)}));
    const total = groups.reduce((n, g) => n + g.marks.length, 0);
    // 渲染时不要回写，避免旧窗口用尚未同步的标记覆盖另一窗口的偏好。
    ui.foldButtons = [];
    if (S.all) prepareFolds(groups);
    ui.pcount.textContent = String(total);
    ui.current.setAttribute('aria-pressed', String(!S.all));
    ui.all.setAttribute('aria-pressed', String(S.all));
    ui.clearBtn.title = S.all ? '清空所有对话的标记' : '清空本对话的标记';
    ui.board?.setAllView(S.all);
    ui.export.disabled = !total || !!ui.pendingExport;
    ui.hlBtn.textContent = '高亮：' + (S.showHighlight ? '开' : '关');
    if (ui.colorTarget) closePalette();
    ui.list.textContent = '';
    ui.clearBtn.textContent = S.all ? '全部清空' : '清空';
    delete ui.clearBtn.dataset.warn;
    if (!total && !S.all) {
      const empty=h('div','cbkm-empty','还没有标记。\n选中文字后点「标记」或「写想法」。想保留整段时，点「标记这段」。');
      const start=h('button','cbkm-tool cbkm-get-started','了解脑图、截图和 Obsidian  ›');
      start.onclick=ui.openGuide;
      empty.append(start);
      ui.list.append(empty);
    }
    if (S.all) {
      const marks = new Map(groups.map(group => [group.conv, group.marks]));
      appendCategory(PROJECTS, '项目', ui.folders.projects, marks, present);
      appendCategory(TASKS, '任务', ui.folders.tasks, marks, present);
    } else appendTurns(S.conv, groups[0].marks, present, ui.list);
    ui.placePanel();
  }
  function appendTurns(conv, marks, present, container) {
    const turns = new Map();
    marks.forEach((mk, i) => {
      const key = turnKey(conv, mk);
      if (!turns.has(key)) turns.set(key, []);
      turns.get(key).push({mk, i, time:markTime(mk)});
    });
    for (const [key, entries] of turns) {
      const {label, ask} = turnInfo(entries.find(e => e.mk.ask)?.mk || entries[0].mk, conv);
      const times = new Set(entries.map(e => e.time));
      const section = h('div', 'cbkm-turn');
      const button = h('button', 'cbkm-turn-toggle');
      const heading = h('span', 'cbkm-turn-heading');
      heading.append(h('span', 'cbkm-turn-label', label));
      if (times.size === 1) heading.append(h('span', 'cbkm-turn-time', entries[0].time));
      heading.append(h('span', 'cbkm-group-count', entries.length + ' 条'));
      button.append(heading);
      if (ask) button.append(h('span', 'cbkm-turn-ask', '问「' + ask + '」'));
      const body = h('div', 'cbkm-turn-items');
      body.id = (container.id || 'cbkm-current') + '-turn-' + entries[0].i;
      button.setAttribute('aria-controls', body.id);
      function display(fold) {
        button.setAttribute('aria-expanded', String(!fold));
        button.title = (fold ? '展开' : '收起') + label + (ask ? ' · 问「' + ask + '」' : '');
        body.hidden = fold;
        body.replaceChildren();
        if (!fold) appendItems(conv, entries, present, body, times.size > 1);
      }
      display(S.folded.has(key));
      button.addEventListener('click', () => {
        display(toggleFold(key));
        ui.placePanel();
      });
      section.append(button, body);
      container.append(section);
    }
  }
  function appendItems(conv, entries, present, container, showTime) {
    for (const {mk, i, time} of entries) {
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
      const meta = [showTime && time, orphan && '原文有改动'].filter(Boolean).join(' · ');
      if (meta) body.appendChild(h('div', 'cbkm-meta', meta));
      if (mk.shots?.length) {
        const badge=h('button','cbkm-shot-saved','✓ 已保存截图 · '+mk.shots.length+' 张');
        badge.title='点击预览截图';
        badge.setAttribute('aria-haspopup','dialog');
        body.appendChild(badge);
      }
      const preview = h('div','cbkm-snip',mk.cuts?.length ? excerpt(mk) : snippet(mk.q));
      if (mk.cuts?.length) preview.title = preview.textContent;
      body.appendChild(preview);
      const note = h('button', 'cbkm-note' + (mk.note ? ' filled' : ''), mk.note || '＋ 写想法');
      note.title = mk.note ? '编辑我的想法' : '写想法';
      body.appendChild(note);
      item.appendChild(body);
      const del = h('button', 'cbkm-del', '✕');
      del.title = '删除这个标记';
      del.dataset.act = 'del';
      item.appendChild(del);
      container.appendChild(item);
    }
  }
  function updateLauncher() {
    ui.count.textContent = String(uniqueMarks(S.conv).length);
    ui.count.style.display = marksOf(S.conv).length ? '' : 'none';
  }
  function panelSig(present) {
    present = present || new Set(getMessages().map((m) => m.id));
    const convs = panelGroups();
    ui.folders = S.all ? folderTree(convs) : null;
    return JSON.stringify([S.conv, S.all, S.showHighlight, ui.folders, convs.map((conv) =>
      [conv, groupName(conv), sortedMarks(conv).map((mk) => [mk.id, mk.note, mk.color, mk.cuts, mk.shots, conv === S.conv &&
        (S.resolved.has(mk.id) ? 'r' : present.has(mk.mid) ? 'x' : '-'), mk.t, turnKey(conv, mk), turnInfo(mk, conv)])])]);
  }
  function onListClick(e) {
    const item = e.target.closest('.cbkm-item');
    if (!item) return;
    const conv = item.dataset.conv;
    const mk = marksOf(conv).find((m) => m.id === item.dataset.id);
    if (!mk) return;
    const badge=e.target.closest('.cbkm-shot-saved');
    if (badge) {
      if (e.isTrusted) openViewer(badge,mk.shots);
      return;
    }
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
    if (confirmImages(panelGroups())) return;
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
  function toolIcon(cls,label,paths) {
    const button = h('button',cls);
    button.type = 'button';
    button.title = label;
    button.setAttribute('aria-label',label);
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns,'svg');
    svg.setAttribute('viewBox','0 0 24 24');
    svg.setAttribute('aria-hidden','true');
    for (const [d,fill='none',stroke='currentColor',width=1.8] of paths) {
      const part = document.createElementNS(ns,'path');
      part.setAttribute('d',d);
      part.setAttribute('fill',fill);
      part.setAttribute('stroke',stroke);
      part.setAttribute('stroke-width',width);
      svg.appendChild(part);
    }
    button.appendChild(svg);
    return button;
  }
  // 直接复制用户看到的选文，包括跨段换行，不使用标记摘录或省略后的文字。
  async function copySelection(text) {
    if (!text) return;
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch {
      // 部分内嵌窗口不提供 Clipboard API。只为这一次复制提供纯文本。
      function onCopy(e) {
        if (!e.clipboardData) return;
        e.clipboardData.setData('text/plain',text);
        e.preventDefault();
        e.stopImmediatePropagation();
        copied = true;
      }
      if (window.getSelection()?.toString() === text) {
        window.addEventListener('copy',onCopy,true);
        try { copied = document.execCommand('copy') && copied; }
        catch { copied = false; }
        finally { window.removeEventListener('copy',onCopy,true); }
      }
    }
    if (lifetime.signal.aborted) return;
    if (copied && window.getSelection()?.toString() === text) window.getSelection().removeAllRanges();
    toast(copied ? '已复制' : '复制未成功，请按 Ctrl + C');
  }

  function buildSelectionTools() {
    const ribbon = 'M5.5 20.5V5a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v15.5L12 16z';
    const mark = toolIcon('cbkm-mark','标记',[[ribbon]]);
    const copy = toolIcon('cbkm-copy','复制',[
      ['M9 8h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2V10a2 2 0 0 1 2-2Z'],
      ['M4 16H3a1 1 0 0 1-1-1V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v1']
    ]);
    copy.title = '复制选中文字';
    const withNote = toolIcon('cbkm-mark-note','写想法',[
      ['M9 16c0-3-3.3-3.6-3.3-8a6.3 6.3 0 0 1 12.6 0c0 4.4-3.3 5-3.3 8Z','#ffdf27','#d68e00',1.5],
      ['M10 9l2 2 2-2M12 11v4','none','#c87500',1.55],
      ['M9.5 19h5M11 22h2'],['M1 8h1.6M21.4 8H23M2.4 2.6l1.3 1.1M20.3 3.7l1.3-1.1','none','#ffbc00',1.7]
    ]);
    const paragraph = toolIcon('cbkm-mark-paragraph','标记这段',[
      ['M3.5 3h17M3.5 6.5h13M3.5 10h9'],
      ['M7 13.5h10V22l-5-3-5 3Z']
    ]);
    ui.omit = toolIcon('cbkm-omit','省略',[['M4 12h.1M12 12h.1M20 12h.1','none','currentColor',3.6]]);
    ui.unmark = toolIcon('cbkm-unmark','取消高亮',[
      [ribbon],['M3 3l18 18','none','var(--bg)',4.8],['M3 3l18 18','none','currentColor',2]
    ]);
    ui.unmark.title = '取消高亮（删除整条标记和想法）';
    ui.omit.hidden = ui.unmark.hidden = true;
    ui.shotButton = toolIcon('cbkm-shot','截图',[
      ['M9 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0ZM9 18a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z'],
      ['M8.2 8.1 20.8 20.5M8.2 15.9 20.8 3.5']
    ]);
    ui.shotButton.title = '框选截图并标记选文';
    ui.shotButton.hidden = true;
    ui.selPop.append(mark,copy,withNote,paragraph,ui.shotButton,ui.omit,ui.unmark);
    ui.selPop.addEventListener('mousedown',e=>e.preventDefault());
    ui.selPop.addEventListener('click',e=>{
      const action = e.target.closest('button');
      if (![mark,copy,withNote,paragraph,ui.shotButton,ui.omit,ui.unmark].includes(action) || action.hidden) return;
      const selection = S.selTarget;
      hideSelPop();
      if (!selection) return;
      const {msg,range} = selection;
      if (range.collapsed || !msg.el.contains(range.commonAncestorContainer) ||
          isStreamed(msg.el) || messageFromNode(range.startContainer)?.id !== msg.id) return;
      if (action === ui.shotButton) { if (e.isTrusted) beginShot(selection); return; }
      if (action === copy) return copySelection(selection.text);
      if (action === ui.omit || action === ui.unmark) return editHighlight(selection,action === ui.unmark);
      const target = action === paragraph ? paragraphRange(range,msg.el) : range;
      if (target) markRange(msg,target,action === withNote);
      else toast('没有找到段落，请重新选中文字');
    });
  }

  function hideSelPop() {
    if (ui.anchor === ui.color) closePalette();
    ui.selPop.style.display = 'none';
    S.selTarget = null;
  }
  let selecting = false;
  function updateSelPop() {
    if (selecting || ui.viewer || ui.removal || ui.shotJob || lifetime.signal.aborted) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.rangeCount) return hideSelPop();
    const range = sel.getRangeAt(0);
    const msg = messageFromNode(range.startContainer);
    if (!msg || isStreamed(msg.el) || !msg.el.contains(range.endContainer)) return hideSelPop();
    if (!sel.toString().trim()) return hideSelPop();
    const hit = selectedMark(msg,range);
    ui.omit.hidden = ui.unmark.hidden = !hit;
    S.selTarget = {msg,range:range.cloneRange(),hit,text:sel.toString()};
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
    ui.updatePopup?.();
    if (!S.loaded) return;
    if (document.querySelector('[data-is-streaming="true"]')) {
      if (S.panelOpen && S.all && panelSig() !== S.panelSig) renderPanel();
      return;
    }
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
    closeViewer();
    if (!ui.removal?.started) closeDelete();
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
      mergeOrder(orderOf(id), orderOf('new'), 0, undefined, false);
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
    ui.board?.refresh();
    try { prepareSession(); } catch { toast('无法恢复本地标记，请检查存储空间后重试', true); return; }
    await loadData();
    if (!baseline || lifetime.signal.aborted) return;
    window.cbkmScreenshot?.('read');
    restoreFolds(true);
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
      if (e.key === foldKey && e.storageArea === localStorage) {
        restoreFolds();
        if (S.panelOpen) renderPanel();
        return;
      }
      if (e.key !== DATA_KEY || S.rev !== S.savedRev) return;
      loadData().then(() => { S.showHighlight = S.data.settings.highlight !== false; fullRefresh(); });
    });
    listen(window, 'pagehide', () => { if (saveTimer) saveNow(); });
    listen(document, 'mousedown', e => { if (e.button === 0 && !ui.host.contains(e.target)) { selecting = true; hideSelPop(); } }, true);
    listen(document, 'mouseup', e => { selecting = false; if (!ui.host.contains(e.target)) setTimeout(updateSelPop, 0); }, true);
    listen(window, 'blur', () => { selecting = false; closePalette(); hideSelPop(); });
    listen(document, 'keyup', (e) => { if (ui.viewer || ui.removal || performance.now()<ui.skipDialogKey) return; if (e.key === 'Escape') { if (ui.anchor) closePalette(); else { hideSelPop(); setPanel(false); } return; } if (!ui.host.contains(e.target)) setTimeout(updateSelPop, 0); });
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
    ui.observer.observe(document.body, { childList:true, subtree:true, attributes:true,
      attributeFilter:['aria-modal','hidden','open','data-turn-transcript','data-is-default','data-app-action-sidebar-project-default','data-app-action-sidebar-project-label','data-app-action-sidebar-thread-title','data-thread-title'] });
    ui.poll = setInterval(checkConv, URL_POLL_MS);
    if (window.navigation) listen(window.navigation, 'navigate', () => setTimeout(checkConv, 100));
    document.documentElement.setAttribute('data-cbkm', 'ready');
    console.info('[对话标记] 已加载，当前对话：', S.conv);
  }
  init();
})();
