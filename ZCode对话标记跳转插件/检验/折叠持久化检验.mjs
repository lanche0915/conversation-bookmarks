// 使用同一临时用户目录，逐次完全关闭和重启模拟客户端。
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {existsSync,mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {HERE,ROOT,freePort,startServer,newPage,connectBrowser} from './检验基础.mjs';
import {injectSession,loadScript} from '../桌面版/注入器.mjs';

const z=existsSync(path.join(ROOT,'桌面版/ZCode标记助手.mjs'));
const key=z?'zcbkmData':'cbkmData';
const fold=JSON.stringify(key+'.folded');
const profile=mkdtempSync(path.join(tmpdir(),'cbkm-fold-'));
const site=await startServer(()=>path.join(HERE,z?'模拟ZCode.html':'模拟桌面版.html'));
const root='document.getElementById("cbkm-root").shadowRoot';
const click=(page,selector)=>page.ev(root+'.querySelector('+JSON.stringify(selector)+').click()');
const state='Array.from('+root+'.querySelectorAll(".cbkm-group"),g=>g.ariaExpanded)';
const local='JSON.parse(localStorage.getItem('+fold+'))';
const data='JSON.parse(localStorage.getItem('+JSON.stringify(key)+')).marks';
const marks=Object.fromEntries(['Alpha','Beta'].map((id,i)=>[id,[{
  id,mid:id,s:0,e:2,t:100-i,q:'原文',note:'想法'+id,role:'user'
}]]));
async function openPanel(cdp,seed=false) {
  const p=await newPage(cdp,site.base+'/desk?threads=T:3');
  if(seed) {
    await p.ev('localStorage.setItem('+JSON.stringify(key)+','+JSON.stringify(JSON.stringify({marks}))+')');
    await p.ev('sessionStorage.setItem('+fold+',JSON.stringify(["Alpha"]))');
  } else assert.equal(await p.ev('sessionStorage.getItem('+fold+')'),null);
  await injectSession(p.session,loadScript());
  await p.wait('!!document.getElementById("cbkm-root")?.dataset.conv',4000);
  await click(p,'.cbkm-launcher');
  await click(p,'.cbkm-all');
  await p.wait(root+'.querySelectorAll(".cbkm-group").length===2',4000);
  return p;
}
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
try {
  await run(async cdp=>{
    const p=await openPanel(cdp,true);
    assert.deepEqual(await p.ev(state),['false','true']);
    assert.deepEqual(await p.ev(local),['Alpha']);
    assert.equal(await p.ev('sessionStorage.getItem('+fold+')'),null);
    const other=await openPanel(cdp);
    await click(other,'.cbkm-tasks-bulk');
    await p.wait(state+'.join()==="true,true"',3000);
    await click(p,'.cbkm-section:last-child .cbkm-group');
    await other.wait(state+'.join()==="true,false"',3000);
    assert.deepEqual(await p.ev(local),['Beta']);
    await click(p,'.cbkm-tasks-toggle');
    await other.wait(state+'.length===0',3000);
    await click(other,'.cbkm-tasks-toggle');
    await p.wait(state+'.join()==="true,false"',3000);
    assert.deepEqual(await p.ev(local),['Beta']);
    assert.deepEqual(await p.ev(data),marks);
  });
  console.log('通过旧版迁移、跨窗口折叠同步和标记内容核对');
  for(const [expected,action] of [
    [['true','false'],'.cbkm-tasks-bulk'],
    [['true','true'],'.cbkm-tasks-bulk'],
    [['false','false'],null]
  ]) {
    await run(async cdp=>{
      const p=await openPanel(cdp);
      assert.deepEqual(await p.ev(state),expected);
      if(action) await click(p,action);
      assert.deepEqual(await p.ev(data),marks);
    });
  }
  console.log('通过三次完全退出重启后分别恢复局部折叠、全部展开、全部折叠');
  await run(async cdp=>{
    const p=await newPage(cdp,site.base+'/desk?threads=A:3,B:3');
    const conv=z?'sess_A':'A';
    const init=async (p,records)=>{
      await p.ev('localStorage.setItem('+JSON.stringify(key)+','+JSON.stringify(JSON.stringify(records))+')');
      await p.ev('localStorage.removeItem('+fold+')');
      await injectSession(p.session,loadScript());
      await p.wait('!!document.getElementById("cbkm-root")?.dataset.conv');
      await click(p,'.cbkm-launcher');
      await click(p,'.cbkm-all');
    };
    const names='Array.from('+root+'.querySelectorAll(".cbkm-folder-name"),n=>n.textContent)';
    const groups='Array.from('+root+'.querySelectorAll(".cbkm-group-name"),n=>n.textContent)';
    const disabled='Array.from('+root+'.querySelectorAll(".cbkm-folder-row"),n=>n.disabled)';
    const project=z?'document.querySelector("[data-project-id=pA]")':'document.querySelector("#project-A")';
    const label=project+(z?'.dataset.projectName':'.dataset.appActionSidebarProjectLabel');
    const row=z?'document.querySelector("[data-task-title-copy]")':'document.querySelector("#side-A")';
    const name=row+(z?'.textContent':'.dataset.threadTitle');
    await init(p,{marks:{}});
    assert.deepEqual(await p.ev(disabled),[true,true]);
    const buttons='Array.from('+root+'.querySelectorAll(".cbkm-category-head button"),b=>b.disabled)';
    assert.deepEqual(await p.ev('Array.from('+root+'.querySelectorAll(".cbkm-category-title"),b=>b.textContent)'),['项目','任务']);
    assert.deepEqual(await p.ev(buttons),[false,false,true,true]);
    await click(p,'.cbkm-projects-toggle');
    assert.deepEqual(await p.ev(names),[]);
    await click(p,'.cbkm-projects-bulk');
    assert.deepEqual(await p.ev(disabled),[true,true]);
    assert.deepEqual(await p.ev(groups),[]);
    assert.equal(await p.ev(root+'.querySelector(".cbkm-empty")===null'),true);
    await p.close();
    const page=await newPage(cdp,site.base+'/desk?threads=A:3,B:3');
    const b=z?'document.querySelector("[data-project-id=pB]").dataset.projectName':'document.querySelector("#project-B").dataset.appActionSidebarProjectLabel';
    await page.ev(label+'='+b+'="01 自定名称";'+name+'="论文阅读"');
    const records={marks:{[conv]:marks.Alpha,old:marks.Beta},routes:{old:{title:'已收起的任务',project:z?'pA':'project:A',label:'旧项目名'}}};
    await init(page,records);
    assert.deepEqual(await page.ev(names),['01 自定名称','01 自定名称']);
    assert.deepEqual(await page.ev(disabled),[false,true]);
    assert.deepEqual((await page.ev(groups)).sort(),['论文阅读','已收起的任务'].sort());
    assert.deepEqual(await page.ev(state),['false','false']);
    await click(page,'.cbkm-folder-row');
    await page.ev(label+'="02 研究计划";'+name+'="新标题"');
    await page.wait(names+'[0]==="02 研究计划"');
    assert.deepEqual(await page.ev(groups),[]);
    assert.equal(await page.ev(root+'.querySelector(".cbkm-folder-items").hidden'),true);
    await click(page,'.cbkm-folder-row');
    assert.ok((await page.ev(groups)).includes('新标题'));
    await click(page,'.cbkm-group');
    assert.equal(await page.ev(root+'.querySelectorAll(".cbkm-item").length'),1);
    assert.deepEqual(await page.ev(buttons),[false,false,true,true]);
    await click(page,'.cbkm-projects-toggle');
    assert.deepEqual(await page.ev(names),[]);
    await click(page,'.cbkm-projects-toggle');
    assert.deepEqual(await page.ev(names),['02 研究计划','01 自定名称']);
    assert.deepEqual(await page.ev(state),['true','false']);
    await click(page,'.cbkm-projects-bulk');
    assert.deepEqual(await page.ev(state),['true','true']);
    await click(page,'.cbkm-projects-bulk');
    assert.deepEqual(await page.ev(groups),[]);
    assert.equal(await page.ev(root+'.querySelector(".cbkm-folder-items").hidden'),true);
    await click(page,'.cbkm-projects-bulk');
    assert.equal(await page.ev(root+'.querySelectorAll(".cbkm-item").length'),2);
    // 默认工作区与无项目对话平铺在任务下，其他项目保留自定义名称。
    await page.ev(label+'="00 Z-code默认工作区"');
    await page.wait(names+'.length===1 && '+root+'.querySelectorAll(".cbkm-tasks .cbkm-group").length===2');
    assert.deepEqual(await page.ev(names),['01 自定名称']);
    assert.deepEqual(await page.ev(buttons),[false,false,false,false]);
    await click(page,'.cbkm-projects-toggle');
    assert.deepEqual(await page.ev(names),[]);
    assert.deepEqual(await page.ev(state),['true','true']);
    await click(page,'.cbkm-tasks-bulk');
    assert.deepEqual(await page.ev(state),['false','false']);
    await click(page,'.cbkm-tasks-toggle');
    assert.deepEqual(await page.ev(groups),[]);
    await click(page,'.cbkm-projects-toggle');
    assert.deepEqual(await page.ev(names),['01 自定名称']);
    await click(page,'.cbkm-tasks-bulk');
    assert.deepEqual(await page.ev(state),['true','true']);
    await page.ev(label+'="默认设置研究"');
    await page.wait(names+'.length===2 && '+root+'.querySelectorAll(".cbkm-projects .cbkm-group").length===2');
  });
  await run(async cdp=>{
    const p=await newPage(cdp,site.base+'/desk');
    await p.ev(`(()=>{
      const section=document.createElement('section');
      section.dataset.testid='project-section';
      const toggle=document.createElement('button');
      toggle.setAttribute('data-purpose-section-drag-trigger','');
      toggle.ariaExpanded='false';
      const projects=[...document.querySelectorAll('[data-project-id]')];
      projects.forEach(el=>el.remove());
      toggle.onclick=()=>{
        const show=toggle.ariaExpanded==='false';
        toggle.ariaExpanded=String(show);
        if(show)section.append(...projects);
        else projects.forEach(el=>el.remove());
      };
      section.append(toggle);
      document.querySelector('aside').append(section);
      localStorage.clear();
    })()`);
    await injectSession(p.session,loadScript());
    await p.wait('!!document.getElementById("cbkm-root")?.dataset.conv');
    await click(p,'.cbkm-launcher');
    await click(p,'.cbkm-all');
    const trigger='document.querySelector("[data-purpose-section-drag-trigger]")';
    const count=root+'.querySelectorAll(".cbkm-folder-name").length';
    assert.equal(await p.ev(trigger+'.ariaExpanded'),'false');
    await click(p,'.cbkm-projects-toggle');
    await p.wait(count+'===2');
    await p.ev(trigger+'.click()');
    await click(p,'.cbkm-current');
    await click(p,'.cbkm-all');
    assert.equal(await p.ev(count),2);
    assert.equal(await p.ev(trigger+'.ariaExpanded'),'false');
  });
  console.log('通过原生项目栏首次读取和收起后的目录保留');
  await run(async cdp=>{
    const id=z?'sess_A':'A', p=await newPage(cdp,site.base+'/desk?threads=A:4,B:1');
    const mark=(round,i,minute)=>({id:'clip'+i,mid:z?String(2*round):'msg_A-a-'+(round-1),
      role:'assistant',s:i*5,e:i*5+4,q:'摘录'+i,note:'想法'+i,ask:'相同问题',t:new Date(2026,11,30,19,minute).getTime()});
    const items=[mark(2,1,37),mark(4,2,45),mark(4,3,45),mark(4,4,46)];
    const records={marks:{[id]:items},orderTop:{[id]:true}};
    await p.ev('localStorage.removeItem('+fold+');localStorage.setItem('+JSON.stringify(key)+','+JSON.stringify(JSON.stringify(records))+')');
    const open=async()=>{
      if(!z)await p.ev('document.getElementById("side-A").click()');
      await p.wait('document.getElementById("cbkm-root")?.dataset.conv==='+JSON.stringify(id));
      await click(p,'.cbkm-launcher');
      await p.wait(root+'.querySelectorAll(".cbkm-turn-toggle").length===2');
    };
    await injectSession(p.session,loadScript());
    await open();
    const numbers='Array.from('+root+'.querySelectorAll(".cbkm-num"),b=>b.textContent).join("")';
    const labels='Array.from('+root+'.querySelectorAll(".cbkm-turn-label"),b=>b.textContent)';
    const first='.cbkm-turn:first-child .cbkm-turn-toggle', last='.cbkm-turn:last-child .cbkm-turn-toggle';
    assert.deepEqual(await p.ev(labels),['第 2 轮回答','第 4 轮回答']);
    assert.equal(await p.ev(root+'.querySelectorAll(".cbkm-turn-ask").length'),2);
    assert.equal(await p.ev(root+'.querySelector(".cbkm-turn-time").textContent'),'12-30 19:37');
    assert.deepEqual(await p.ev('Array.from('+root+'.querySelectorAll(".cbkm-turn:last-child .cbkm-meta"),b=>b.textContent.slice(0,11))'),['12-30 19:45','12-30 19:45','12-30 19:46']);
    assert.equal(await p.ev(numbers),'1234');
    await click(p,first);
    assert.equal(await p.ev(numbers),'234');
    await click(p,last);
    assert.equal(await p.ev(numbers),'');
    await click(p,first);
    assert.equal(await p.ev(numbers),'1');
    await p.reload();await open();
    assert.equal(await p.ev(numbers),'1');
    await click(p,'.cbkm-all');
    await click(p,'.cbkm-group');
    assert.equal(await p.ev(numbers),'1');
    await click(p,'.cbkm-projects-bulk');
    assert.equal(await p.ev(numbers),'1234');
    await click(p,first);
    await click(p,'.cbkm-current');
    assert.equal(await p.ev(numbers),'234');
    assert.deepEqual(await p.ev('('+data+')['+JSON.stringify(id)+']'),items);
  });
  console.log('通过相同提问分轮、单条和多条折叠、时间、原编号、重载及两种视图同步');
  await run(async cdp=>{
    const p=await newPage(cdp,site.base+'/desk?threads=A:1');
    const id=z?'sess_A':'A', user=z?'1':'A-u-0', answer=z?'2':'msg_A-a-0', thought=z?'129':'progress';
    const rec=mid=>({id:mid,role:mid===user||mid==='later'?'user':'assistant'});
    const marks=[['end',answer,4,'第二段'],['start',answer,0,'第一段'],['early',thought,0,'过程记录']]
      .map(([id,mid,s,q],i)=>({id,mid,s,e:s+q.length,q,pre:'',role:'assistant',t:i+1,note:'想法'+i}));
    // 旧表已认识全部消息，过程记录错排到正文和未加载的后续消息之后。
    const old={marks:{[id]:marks},orderTop:{[id]:true},order:{[id]:[user,answer,'later',thought].map(rec)}};
    await p.ev('localStorage.removeItem('+fold+');localStorage.setItem('+JSON.stringify(key)+','+JSON.stringify(JSON.stringify(old))+')');
    await p.ev(`(()=>{
      if(!${z})document.getElementById('side-A').click();
      const list=document.querySelector(${z}?'[data-v4-timeline-scroll]':'[data-turn-transcript]');
      const row=(mid,text,role)=>${z}
        ? '<div data-row-id="'+mid+'" class="group/'+role+'-row"><div data-conversation-selectable="true">'+text+'</div></div>'
        : '<div data-history-message-id="'+mid+'"><span data-conversation-role="'+role+'"></span>'+text+'</div>';
      list.innerHTML=row('${user}','示例问题','user')+'<div id="activity" data-turn-activity-window ${z?'':'hidden'}>'+
        row('${thought}','过程记录','assistant')+'</div>'+row('${answer}','第一段 第二段','assistant');
      window.cbkmSaveMarkdown=id=>window.exported=document.getElementById('cbkm-root').takeMarkdown(id);
    })()`);
    await injectSession(p.session,loadScript());
    await p.wait('document.getElementById("cbkm-root")?.dataset.conv==='+JSON.stringify(id));
    await click(p,'.cbkm-launcher');
    const ids='Array.from('+root+'.querySelectorAll(".cbkm-item"),e=>e.dataset.id)';
    assert.deepEqual(await p.ev(ids),['early','start','end']);
    assert.deepEqual(await p.ev('Array.from('+root+'.querySelectorAll(".cbkm-turn-label"),e=>e.textContent)'),['第 1 轮回答']);
    await p.ev('document.getElementById("activity").hidden=false');
    const badges='Array.from('+root+'.querySelectorAll(".cbkm-badge"),e=>[e.getBoundingClientRect().top,e.textContent])';
    await p.wait(badges+'.length===3',3000);
    assert.equal(await p.ev(badges+'.sort((a,b)=>a[0]-b[0])[0][1]'),'🔖1');
    // 保持面板打开，模拟客户端用同一组 ID 重排节点。
    await p.ev('document.getElementById("activity").parentNode.append(document.getElementById("activity"))');
    await p.wait(ids+'.join()==="start,end,early"',3000);
    await p.ev('(()=>{const a=document.getElementById("activity");a.previousElementSibling.before(a)})()');
    await p.wait(ids+'.join()==="early,start,end"',3000);
    const button=await p.ev(root+'.querySelector(".cbkm-export").getBoundingClientRect().toJSON()');
    await p.click(button.x+button.width/2,button.y+button.height/2);
    await p.wait('!!window.exported',3000);
    assert.match(await p.ev('window.exported'),/标记 1\s+> 过程记录[\s\S]+标记 2\s+> 第一段[\s\S]+标记 3\s+> 第二段/);
    await p.ev('document.getElementById("activity").remove()');
    await p.wait(badges+'.length===2',3000);
    assert.deepEqual(await p.ev(ids),['early','start','end']);
    const order='JSON.parse(localStorage.getItem('+JSON.stringify(key)+')).order.'+id+'.map(m=>m.id)';
    await p.wait(order+'[1]==='+JSON.stringify(thought),3000);
    assert.deepEqual(await p.ev(order),[user,thought,answer,'later']);
    assert.deepEqual(await p.ev('('+data+')['+JSON.stringify(id)+']'),marks);
    await p.reload();
    if(!z)await p.ev('document.getElementById("side-A").click()');
    await p.wait('document.getElementById("cbkm-root")?.dataset.conv==='+JSON.stringify(id));
    await click(p,'.cbkm-launcher');
    assert.deepEqual(await p.ev(ids),['early','start','end']);
  });
  console.log('通过思考过程与正文的旧顺序修复、角标、分组、折叠和 Markdown 导出');
  console.log('通过空目录、同名项目、旧标记归属、实时改名、四键独立折叠及禁用状态');
} finally {
  await site.close();
  rmSync(profile,{recursive:true,force:true,maxRetries:5,retryDelay:300});
}
