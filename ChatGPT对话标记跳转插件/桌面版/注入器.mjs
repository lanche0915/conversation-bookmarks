// 注入器.mjs —— 把标记脚本送进 ChatGPT 桌面版的对话页面，并盯着以后新出现的页面
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { bindExport, saveMarkdown } from './保存文档.mjs';

export const SCRIPT_PATH = fileURLToPath(new URL('./标记面板.js', import.meta.url));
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
export async function watchAndInject(cdp, { source = loadScript(), match = DEFAULT_MATCH, log = () => {}, retryMs = 1500, maxAttempts = 12, save = saveMarkdown, policy, setPolicy } = {}) {
  const sessions = new Map();   // targetId → Session
  const attempts = new Map();   // targetId → 已尝试次数
  const done = new Set();
  const pending = new Set();
  let stopped = false;
  let closing = false;
  let quitRequested = false;
  const exitApi = "document.getElementById('cbkm-root')?.cbkmExit";
  async function syncPolicy(sender, id) {
    if (!policy || stopped || !/^[a-z0-9-]{1,48}$/.test(id)) return;
    const report = (s, status) => s.evaluate(
      `${exitApi}?.sync(${policy.always}, '${status}', '${id}')`
    ).catch(() => {});
    if (id === 'read') return report(sender, 'read');
    try {
      if (!match(await sender.evaluate('location.href'))) return;
      const value = await sender.evaluate(`${exitApi}?.take('${id}')`);
      if (typeof value !== 'boolean') return;
      setPolicy(value);
      await Promise.all([...sessions.values()].map(s => report(s, 'saved')));
    } catch { await report(sender, 'failed'); }
  }

  async function quit(sender, id) {
    if (stopped || closing || !/^[a-z0-9-]{1,48}$/.test(id)) return;
    closing = true;
    const cancel = reason => sender.evaluate(`${exitApi}?.cancel('${reason}')`).catch(() => {});
    try {
      if (!match(await sender.evaluate('location.href')) ||
          !await sender.evaluate(`${exitApi}?.requested('${id}')`)) return;
      // 先检查所有窗口的写入状态，再统一卸载，避免退出一半才发现另一窗口仍在导出。
      const states = await Promise.all([...sessions.values()].map(async session => {
        try { return await session.evaluate(`${exitApi}?.prepare()`); }
        catch { return sessions.has(session.targetId) ? 'offline' : null; }
      }));
      const blocked = states.find(state => state && state !== 'ready');
      if (blocked) return await cancel(blocked);
      stopped = true;
      off();
      await Promise.all([...sessions.values()].map(async session => {
        if (session.scriptId) {
          await session.send('Page.removeScriptToEvaluateOnNewDocument', {identifier:session.scriptId}).catch(() => {});
        }
        await session.evaluate(`${exitApi}?.dispose()`).catch(() => {});
      }));
      quitRequested = true;
      cdp.close();
    } catch {
      await cancel('offline');
    } finally { closing = false; }
  }

  async function handle(info) {
    const { targetId, url, type } = info;
    if (stopped || !match(url) || done.has(targetId) || pending.has(targetId)) return;
    pending.add(targetId);
    try {
      let session = sessions.get(targetId);
      if (!session) {
        session = await cdp.attach(targetId);
        if (stopped) return;
        await bindExport(session, match, save);
        if (stopped) return;
        session.onEvent(({method, params}) => {
          if (method === 'Runtime.bindingCalled' && params.name === 'cbkmQuitAssistant') quit(session, params.payload);
          if (method === 'Runtime.bindingCalled' && params.name === 'cbkmExitSetting') syncPolicy(session, params.payload);
        });
        if (policy) {
          // 同一存储区的窗口共享一次会话，窗口关闭后仍保留最后的编辑状态。
          const area = new URL(url).origin === 'null' ? url.split(/[?#]/)[0] : new URL(url).origin;
          session.onEvent(({method, params}) => {
            if (method !== 'Runtime.bindingCalled' || params.name !== 'cbkmEdited') return;
            if (params.payload === policy.id + ':1') policy.changed.add(area);
            if (params.payload === policy.id + ':0') policy.changed.delete(area);
          });
          await session.send('Runtime.addBinding', {name:'cbkmEdited'});
        }
        if (policy && setPolicy) await session.send('Runtime.addBinding', {name:'cbkmExitSetting'});
        await session.send('Runtime.addBinding', {name:'cbkmQuitAssistant'});
        if (stopped) return;
        sessions.set(targetId, session);
      }
      // 先登记以后每个新文档都执行的脚本（已注入过的页面也照样登记，这样整页刷新后还能自动回来）
      await session.send('Page.enable').catch(() => {});
      if (stopped) return;
      session.scriptId = await session.addScriptOnNewDocument(source);
      if (!(await isInjected(session)) && !stopped) await runScript(session, source);
      let ok = await isInjected(session);
      for (let i = 0; i < 10 && !ok && !stopped; i++) { await sleep(150); ok = await isInjected(session); }
      if (stopped) return;
      if (ok) { done.add(targetId); log(`已注入标记功能：${type} ${shortUrl(url)}`); }
      else throw new Error('脚本没有在页面里跑起来（页面可能还在加载）');
    } catch (e) {
      if (stopped) return;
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
    quitRequested: () => quitRequested,
    targetIds: () => [...done],
    stop: () => { stopped = true; off(); },
  };
}
