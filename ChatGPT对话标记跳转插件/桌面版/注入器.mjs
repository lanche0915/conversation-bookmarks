// 注入器.mjs —— 把标记脚本送进 ChatGPT 桌面版的对话页面，并盯着以后新出现的页面
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';

export const SCRIPT_PATH = fileURLToPath(new URL('../插件/content.js', import.meta.url));
export const loadScript = (policy = null) => {
  const source = readFileSync(SCRIPT_PATH, 'utf8');
  return policy ? `((cbkmExitPolicy) => {\n${source}\n})(${JSON.stringify(policy)});` : source;
};

// 哪些页面需要注入：桌面版的壳页面（app://-/index.html），以及壳里装载 chatgpt.com 的 webview
export const DEFAULT_MATCH = (url) => /^app:\/\/-\/(index\.html)?([?#]|$)/.test(url) || /^https?:\/\/(chatgpt\.com|chat\.openai\.com)\//i.test(url);
const shortUrl = (url) => String(url || '').split(/[?#]/)[0].slice(0, 60);

// 给一个页面目标注入：先登记「以后每个新文档加载前都执行」（整页刷新后仍有效），再立即在当前文档执行一次
export async function injectSession(session, source) {
  await session.send('Page.enable').catch(() => {});
  await session.addScriptOnNewDocument(source);
  return runScript(session, source);
}
export async function runScript(session, source) {
  // 目标刚建立时当前文档可能还是空白页，执行不了不要紧，之后的新文档会被上面登记的脚本覆盖
  return session.evaluate(source).then(() => true, () => false);
}
export const isInjected = (session) => session.evaluate(`!!document.getElementById('cbkm-root')`).catch(() => false);

// 连上桌面版后：给现有的对话页面注入，并持续盯着新页面（新窗口、新 webview、壳页面重建）
// 返回 { count(): 已注入的页面数, stop() }
export async function watchAndInject(cdp, { source = loadScript(), match = DEFAULT_MATCH, log = () => {}, retryMs = 1500, maxAttempts = 12 } = {}) {
  const sessions = new Map();   // targetId → Session
  const attempts = new Map();   // targetId → 已尝试次数
  const done = new Set();
  const pending = new Set();
  let stopped = false;

  async function handle(info) {
    const { targetId, url, type } = info;
    if (stopped || !match(url) || done.has(targetId) || pending.has(targetId)) return;
    pending.add(targetId);
    try {
      let session = sessions.get(targetId);
      if (!session) {
        session = await cdp.attach(targetId);
        sessions.set(targetId, session);
      }
      // 先登记以后每个新文档都执行的脚本（已注入过的页面也照样登记，这样整页刷新后还能自动回来）
      await session.send('Page.enable').catch(() => {});
      await session.addScriptOnNewDocument(source);
      if (!(await isInjected(session))) await runScript(session, source);
      let ok = await isInjected(session);
      for (let i = 0; i < 10 && !ok; i++) { await sleep(150); ok = await isInjected(session); }
      if (ok) { done.add(targetId); log(`已注入标记功能：${type} ${shortUrl(url)}`); }
      else throw new Error('脚本没有在页面里跑起来（页面可能还在加载）');
    } catch (e) {
      sessions.delete(targetId);
      const n = (attempts.get(targetId) || 0) + 1;
      attempts.set(targetId, n);
      if (n < maxAttempts) { log(`暂未注入（第 ${n} 次，稍后重试）：${type} ${shortUrl(url)} — ${e.message}`); setTimeout(() => { pending.delete(targetId); handle(info).catch(() => {}); }, retryMs); return; }
      log(`放弃注入：${type} ${shortUrl(url)} — ${e.message}`);
    } finally {
      pending.delete(targetId);
    }
  }

  const off = cdp.onEvent((m) => {
    if (m.method === 'Target.targetCreated' || m.method === 'Target.targetInfoChanged') handle(m.params.targetInfo).catch(() => {});
    else if (m.method === 'Target.targetDestroyed' || m.method === 'Target.targetCrashed') {
      done.delete(m.params.targetId);
      sessions.delete(m.params.targetId);
    }
  });
  await cdp.send('Target.setDiscoverTargets', { discover: true });
  for (const t of await cdp.targets()) await handle(t);
  return {
    count: () => done.size,
    targetIds: () => [...done],
    stop: () => { stopped = true; off(); },
  };
}
