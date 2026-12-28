// 极简 CDP（Chrome 调试协议）客户端，只用 Node 自带模块。
// 用途：连上 ChatGPT 桌面版（Electron）或普通浏览器的调试端口，往指定页面里执行脚本、监听页面出现。
import { setTimeout as sleep } from 'node:timers/promises';

export class Cdp {
  // httpBase 形如 http://127.0.0.1:9222 ；也可直接传 ws:// 开头的服务地址
  static async connect(endpoint, { timeoutMs = 8000 } = {}) {
    let wsUrl = endpoint;
    if (!/^wss?:/.test(endpoint)) {
      const info = await fetch(`${endpoint.replace(/\/$/, '')}/json/version`, { signal: AbortSignal.timeout(timeoutMs) }).then((r) => r.json());
      wsUrl = info.webSocketDebuggerUrl;
    }
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error('连接调试端口超时')), timeoutMs);
      ws.addEventListener('open', () => { clearTimeout(t); resolve(); }, { once: true });
      ws.addEventListener('error', (e) => { clearTimeout(t); reject(new Error('连不上调试端口：' + endpoint)); }, { once: true });
    });
    return new Cdp(ws);
  }

  constructor(ws) {
    this.ws = ws;
    this.id = 0;
    this.pending = new Map();
    this.listeners = new Set();
    this.closeWaiters = [];
    this.closed = false;
    this.closeReason = null;
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString());
      if (m.id !== undefined && this.pending.has(m.id)) {
        const p = this.pending.get(m.id);
        this.pending.delete(m.id);
        if (m.error) p.reject(new Error(m.error.message + (m.error.data ? ' ' + m.error.data : '')));
        else p.resolve(m.result);
      } else if (m.method) {
        for (const fn of this.listeners) fn(m);
      }
    });
    ws.addEventListener('close', (e) => {
      this.closed = true;
      this.closeReason = e.reason || '连接被关闭';
      for (const p of this.pending.values()) p.reject(new Error('调试连接已断开'));
      this.pending.clear();
      for (const w of this.closeWaiters) w(this.closeReason);
      this.closeWaiters = [];
    });
  }

  // 等到连接断开（比如应用退出）
  whenClosed() {
    if (this.closed) return Promise.resolve(this.closeReason);
    return new Promise((resolve) => { this.closeWaiters.push(resolve); });
  }

  onEvent(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  send(method, params = {}, sessionId) {
    if (this.closed) return Promise.reject(new Error('调试连接已断开'));
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      // 页面关闭时，浏览器有时不再答复正在进行的附加请求。
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new Error('调试请求超时 ' + method));
      }, method === 'Target.attachToTarget' ? 5000 : 30000);
      this.pending.set(id, {
        resolve(value) { clearTimeout(timer); resolve(value); },
        reject(error) { clearTimeout(timer); reject(error); },
      });
      this.ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }
  async targets() { return (await this.send('Target.getTargets')).targetInfos; }
  // 连到某个页面目标（扁平会话），返回 Session
  async attach(targetId) {
    const { sessionId } = await this.send('Target.attachToTarget', { targetId, flatten: true });
    return new Session(this, sessionId, targetId);
  }
  close() { try { this.ws.close(); } catch (e) { /* 忽略 */ } }
}

export class Session {
  constructor(cdp, sessionId, targetId) {
    this.cdp = cdp;
    this.sessionId = sessionId;
    this.targetId = targetId;
    this.off = cdp.onEvent((m) => { if (m.sessionId === sessionId) for (const fn of this.listeners) fn(m); });
    this.listeners = new Set();
  }
  onEvent(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }
  send(method, params = {}) { return this.cdp.send(method, params, this.sessionId); }

  // 在页面里求值（主世界），返回可序列化的值；页面里抛错时在这里抛出
  async evaluate(expression) {
    const r = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      throw new Error('页面内执行出错：' + (d.exception?.description || d.text));
    }
    return r.result.value;
  }
  // 轮询直到表达式为真
  async waitFor(expression, { timeoutMs = 10000, intervalMs = 100, label = expression } = {}) {
    const t0 = Date.now();
    for (;;) {
      const v = await this.evaluate(expression).catch(() => false);
      if (v) return v;
      if (Date.now() - t0 > timeoutMs) throw new Error('等待超时：' + label);
      await sleep(intervalMs);
    }
  }
  // 以后每个新文档加载前先执行这段脚本（页面整页刷新后也能自动重新注入）
  addScriptOnNewDocument(source) {
    return this.send('Page.addScriptToEvaluateOnNewDocument', { source }).then((r) => r.identifier);
  }
  detach() {
    this.off();
    return this.cdp.send('Target.detachFromTarget', { sessionId: this.sessionId }).catch(() => {});
  }
}

// 探测本机某端口上有没有调试服务（有则返回 /json/version 的内容）
export async function probeDebuggerPort(port, { timeoutMs = 1500 } = {}) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/json/version`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!r.ok) return null;
    const info = await r.json();
    return info.webSocketDebuggerUrl ? info : null;
  } catch (e) { return null; }
}
