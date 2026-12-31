// 模拟桌面版报告的窗口和导航事件，使用正式的地址匹配规则。
import assert from 'node:assert/strict';
import {runInNewContext} from 'node:vm';
import {DEFAULT_MATCH, watchAndInject} from '../桌面版/注入器.mjs';

const shell = 'app://-/index.html';
const pet = shell + '?initialRoute=%2Favatar-overlay';
const sessionApi = 'https://chatgpt.com/api/auth/session';
for (const url of [
  'app://-/', shell, shell + '?initialRoute=%2Flocal%2Fexample',
  'https://chatgpt.com/', 'https://chatgpt.com/c/example', 'https://chat.openai.com/chat/example',
  'https://chatgpt.com/g/example/c/example',
]) assert.ok(DEFAULT_MATCH(url), url);
for (const url of [
  pet, shell + '?other=1&initialRoute=/avatar-overlay%3Fx%3D1', shell + '#/avatar-overlay',
  shell + '?initialRoute=/spotlight', shell + '?initialRoute=%2Fglobal-dictation',
  sessionApi, 'https://chatgpt.com/backend-api/models', 'https://chatgpt.com/auth/login',
  'https://chatgpt.com.example.org/c/test', 'about:blank',
]) assert.ok(!DEFAULT_MATCH(url), url);

const target = (targetId, url, type = 'page') => ({targetId, url, type, title:'ChatGPT · 宠物'});
const scripts = new Map();
let emit;
const cdp = {
  onEvent(fn) { emit = fn; return () => {}; },
  async send() {},
  async targets() {
    return [target('pet', pet), target('session', sessionApi, 'webview'),
      target('worker', shell, 'worker'), target('frame', shell, 'iframe'),
      target('main', shell), target('chat', 'https://chatgpt.com/c/example', 'webview')];
  },
  async attach(targetId) {
    assert.ok(!scripts.has(targetId), '同一窗口重复连接');
    scripts.set(targetId, null);
    return {
      onEvent() {}, async send() {},
      async addScriptOnNewDocument(source) { scripts.set(targetId, source); return '1'; },
      async evaluate() { return true; },
    };
  },
};
const watcher = await watchAndInject(cdp, {source:'window.started = true;'});
try {
  emit({method:'Target.targetCreated', params:{targetInfo:target('pet2', pet)}});
  emit({method:'Target.targetInfoChanged', params:{targetInfo:target('main', shell)}});
  emit({method:'Target.targetCreated', params:{targetInfo:target('second', shell)}});
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual([...scripts.keys()], ['main', 'chat', 'second']);
  assert.equal(watcher.count(), 3);

  // CDP 已登记的脚本在刷新、复用窗口和创建子帧时都会再次执行。
  function starts(href, subframe = false) {
    const window = {};
    window.top = subframe ? {} : window;
    runInNewContext(scripts.get('main'), {window, location:{href}, URL});
    return !!window.started;
  }
  assert.ok(starts(shell));
  assert.ok(!starts(pet));
  assert.ok(!starts(sessionApi));
  assert.ok(!starts(shell, true));
  assert.ok(starts(shell));
  console.log('通过主窗口、宠物和快捷窗口、网页对话、会话接口、子帧及刷新检验');
} finally { watcher.stop(); }
