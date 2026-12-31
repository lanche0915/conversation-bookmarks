// 独立配置下检验标记浮层与 Bark 的让位信号。仅创建空占位文件，不运行真实开关。
import {mkdirSync,writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createConnection} from 'node:net';
import {setTimeout as sleep} from 'node:timers/promises';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {HERE,ROOT,freePort,startServer,newPage,connectBrowser} from './检验基础.mjs';
import {watchAndInject} from '../桌面版/注入器.mjs';

const z=existsSync(path.join(ROOT,'桌面版/ZCode标记助手.mjs'));
const profile=mkdtempSync(path.join(tmpdir(),'cbkm-fold-'));
const site=await startServer(()=>path.join(HERE,z?'模拟ZCode.html':'模拟桌面版.html'));
const root='document.getElementById("cbkm-root").shadowRoot';
const click=(page,selector)=>page.ev(root+'.querySelector('+JSON.stringify(selector)+').click()');
async function run(check) {
  const port=await freePort();
  const child=spawn(process.env.CHROME||'C:/Program Files/Google/Chrome/Application/chrome.exe',
    ['--headless=new','--remote-debugging-port='+port,'--user-data-dir='+profile,
    '--no-first-run','about:blank'],{windowsHide:true,stdio:'ignore'});
  const exited=once(child,'exit');
  let cdp;
  try {
    cdp=await connectBrowser(port);
    await check(cdp);
  } finally {
    const timer=setTimeout(()=>child.kill(),6000);
    try {
      if(cdp) await cdp.send('Browser.close').catch(()=>{});
      else child.kill();
      const [code]=await exited;
      assert.equal(code,0,'模拟客户端未正常关闭');
    } finally {clearTimeout(timer);cdp?.close();}
  }
}

const directory=path.join(profile,'BarkSwitch');
const pipe='\\\\.\\pipe\\BarkSwitch.Bookmarks.'+(z?'zcode':'codex')+'.'+createHash('sha256').update(directory).digest('hex').slice(0,16);
async function check(want,action){
  for(let i=0;i<40;i++){
    const active=await new Promise(resolve=>{
      const socket=createConnection(pipe);
      socket.once('connect',()=>{socket.destroy();resolve(true)});
      socket.once('error',()=>resolve(false));
    });
    if(active===want)return;
    await sleep(50);
  }
  assert.fail(action+'时开关应'+(want?'让位':'恢复'));
}
try {
  mkdirSync(directory);
  writeFileSync(path.join(directory,'BarkSwitch.exe'),'');
  await run(async cdp=>{
    const p=await newPage(cdp,site.base+'/desk?threads=A:4');
    const before=process.env.LOCALAPPDATA;
    process.env.LOCALAPPDATA=profile;
    const watcher=await watchAndInject(cdp,{match:url=>url.startsWith(site.base)});
    process.env.LOCALAPPDATA=before;
    try {
      await p.wait('document.hasFocus() && document.getElementById("cbkm-root")?.dataset.panel==="closed"');
      await check(false,'初始');
      await click(p,'.cbkm-launcher');
      await check(true,'打开面板');
      await p.ev("const cover=document.createElement('button');cover.style.cssText='position:fixed;inset:0;z-index:2147483647';document.body.append(cover)");
      const point=await p.ev('(()=>{const r='+root+'.querySelector(".cbkm-all").getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()');
      await p.click(...point);
      assert.equal(await p.ev(root+'.querySelector(".cbkm-all").ariaPressed'),'true');
      await p.ev('cover.remove()');
      await click(p,'.cbkm-launcher');
      await check(false,'关闭面板');
      await p.ev('const dialog=document.createElement("dialog");document.body.append(dialog);dialog.showModal()');
      await check(true,'打开对话框');
      await p.ev('dialog.close();dialog.remove()');
      await check(false,'关闭对话框');
      await click(p,'.cbkm-launcher');
      await check(true,'重新打开');
      await p.reload();
      await check(false,'刷新页面');
      await p.wait('document.getElementById("cbkm-root")?.dataset.panel==="closed"');
      await click(p,'.cbkm-launcher');
      await check(true,'刷新后打开面板');
    } finally {watcher.stop()}
    await check(false,'断开标记助手');
  });
  console.log('通过弹窗让位与恢复、最高层固定按钮下点击、刷新、断开自动清理');
} finally {
  await site.close();
  rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300});
}
