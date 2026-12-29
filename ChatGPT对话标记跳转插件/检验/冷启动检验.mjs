// 在独立进程中运行。用无头浏览器模拟应用，仅替代 Windows 进程查询和应用路径查找。
import assert from 'node:assert/strict';
import cp from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {existsSync, mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {sleep, ROOT} from './检验基础.mjs';
const app = existsSync(path.join(ROOT,'桌面版/ChatGPT标记助手.mjs')) ? 'ChatGPT' : 'ZCode';
const chrome = process.argv[2] || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
assert.ok(existsSync(chrome));
const profile = mkdtempSync(path.join(tmpdir(),'cbkm-start-'));
const spawn = cp.spawn;
let browser, port, launches=0;
cp.spawn = (exe,args,options)=>{
  if (exe==='powershell.exe') {
    const script=args.at(-1);
    let output;
    if (script.includes('Get-CimInstance Win32_Process')) {
      output = !browser ? '' : JSON.stringify({ProcessId:browser.pid,ExecutablePath:chrome,CommandLine:'"'+chrome+'" --remote-debugging-port='+port});
    } else if (script.includes('Original-Desktop.lnk')) output=chrome;
    else throw Error('意外的系统调用');
    return spawn(process.execPath,['-e','process.stdout.write('+JSON.stringify(output)+')'],{windowsHide:true});
  }
  assert.equal(exe,chrome);
  assert.equal(++launches,1);
  assert.ok(args.includes('--remote-debugging-address=127.0.0.1'));
  port=Number(args.find(a=>a.startsWith('--remote-debugging-port=')).split('=')[1]);
  assert.ok(port>0);
  return browser=spawn(chrome,[...args,'--headless=new','--user-data-dir='+profile,'--no-first-run','about:blank'],options);
};
syncBuiltinESMExports();
process.argv.push('--launch','--once','--no-prompt','--mutex-port','0','--match','^about:blank$');
let code=1;
try {
  const {main}=await import('../桌面版/'+app+'标记助手.mjs');
  assert.equal(await main(),0);
  assert.equal(launches,1);
  console.log(app+' 通过未运行时启动一次、等待通道并加载标记面板');
  code=0;
} catch(error) { console.error(error.message); }
finally {
  browser?.kill();
  await sleep(600);
  rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300});
  process.exit(code);
}
