// 注入器将此文件和标记面板封装在同一个闭包中。画布只接收摘录副本。
function setupBoard({ui,h,toolIcon,uid,toast,token,snapshot}) {
  ui.host.dataset.boardSync='anchor-v1';
  const brain=[
    ['M12 5a3 3 0 0 0-6-.3A4 4 0 0 0 3.6 11a4 4 0 0 0 .6 6.9A4 4 0 0 0 12 18Zm0 0a3 3 0 0 1 6-.3A4 4 0 0 1 20.4 11a4 4 0 0 1-.6 6.9A4 4 0 0 1 12 18Z'],
    ['M6 5q0 3 2.5 3M3.6 11Q7 10 7 14m5-1q-3 0-3 3m9-11q0 3-2.5 3m4.9 3Q17 10 17 14m-5-1q3 0 3 3']
  ];
  const entry=toolIcon('cbkm-brain','整理思绪',brain);
  entry.append(h('span','','整理思绪'));
  entry.disabled=true;
  ui.foot.prepend(entry);
  const row=h('div','cbkm-shot-settings'), label=h('label');
  const enable=h('input','cbkm-enable-board'), choose=h('button','cbkm-tool cbkm-board-folder','更改文件夹');
  const status=h('small');
  enable.type='checkbox';
  label.append(enable,'启用整理思绪');
  row.append(label,choose,status);
  ui.options.append(row);
  const integration=h('div','cbkm-shot-settings cbkm-integration');
  const linkLabel=h('label'),link=h('input','cbkm-vault-enable');
  link.type='checkbox';linkLabel.append(link,'接入 Obsidian');
  const badge=h('span','cbkm-vault-badge'),summary=h('small');
  const controls=h('div','cbkm-vault-controls'),wizard=h('div','cbkm-vault-wizard');
  const notice=h('small','cbkm-vault-notice');
  notice.setAttribute('role','status');
  const warnings={
    absent:'未检测到 Obsidian。请安装并启动一次，再重新检测。',
    off:'接入已关闭，请重新启用。',
    running:'自动建库前请先正常退出 Obsidian，再点击创建。已有仓库可直接选择。',
    busy:'仓库列表正在变更，请稍后重试。',
    mixed:'目录中有其他文件。请选择新位置建库，或用 Obsidian 将该目录作为仓库打开后再选择。',
    empty:'请先保存一张脑图，或直接选择新位置建库。',
    nested:'此位置已在仓库中。请用「选择已有库」或更换上级目录。',
    exists:'同名目录已存在，原文件未改动。请换一个名称或位置。',
    unknown:'所选目录不在已登记的仓库内。请重新选择或先用 Obsidian 打开该目录。',
    parent:'请重新选择上级目录。',
    folder:'目录不可用，请检查位置和写入权限。',
    name:'请输入有效的文件夹名称，不能包含路径符号或以点开头。',
    created:'仓库已建好，请启动 Obsidian 后点击「打开仓库」。',
    io:'无法完成操作。请检查目录权限和 Obsidian 设置，再重新检测。'
  };
  let step='',parent=null;
  function action(container,cls,text,fn){
    const b=h('button','cbkm-tool cbkm-vault-'+cls,text);
    b.type='button';b.onclick=e=>{if(e.isTrusted&&!busy)fn();};
    container.append(b);return b;
  }
  const download=action(controls,'download','官网下载 ↗',()=>configure('download'));
  const again=action(controls,'detect','重新检测',()=>configure('info'));
  const existing=action(controls,'existing','选择已有库',()=>configure('chooseVault'));
  const create=action(controls,'new','新建仓库',()=>showStep('new'));
  const reuse=action(controls,'reuse','当前目录建库',()=>showStep('reuse'));
  const launch=action(controls,'open','打开仓库',()=>configure('openVault'));
  const name=h('input','cbkm-vault-name');
  name.type='text';name.maxLength=80;name.value='整理思绪';name.setAttribute('aria-label','仓库名称');
  const pathLabel=h('small'),explain=h('small');
  const nameLabel=h('label');nameLabel.append('仓库名称',name);
  const locate=action(wizard,'parent','选择上级目录…',()=>configure('vaultParent'));
  wizard.append(pathLabel,nameLabel,explain);
  const confirm=action(wizard,'create','创建并打开',()=>step==='reuse'?
    configure('registerCurrent',{key:info.key}):configure('createVault',{name:name.value.trim(),parentToken:parent?.token}));
  action(wizard,'cancel','取消',()=>showStep(''));
  integration.append(linkLabel,badge,summary,controls,wizard,notice);
  ui.options.append(integration);
  name.oninput=()=>{confirm.disabled=busy||!parent||!name.value.trim();};
  function showStep(value){
    step=value;parent=null;notice.textContent='';update();ui.placePanel?.();
    if(step)wizard.scrollIntoView({block:'nearest'});
  }
  function updateIntegration(){
    const on=!!info.obsidian,installed=!!info.installed,ready=on&&installed&&!!info.vault;
    link.checked=on;link.disabled=busy||!connected;
    badge.textContent=!on?'可选':ready?'已接入':installed?'待设置':'未检测到';
    badge.classList.toggle('linked',ready);
    summary.textContent=!on?'无需安装 Obsidian，也能独立使用整理思绪。':
      !installed?'未检测到 Obsidian。请从官网下载，安装并启动一次后重新检测。也可关闭接入，继续本地使用。':
      info.registryError?'无法读取仓库列表，请在 Obsidian 检查仓库后重新检测。':
      ready?'当前仓库 · '+info.vault+'。换库不搬迁旧文件，关闭接入仍保留白板和仓库。':
      '选择已有库或新建仓库将启用整理思绪，旧文件保留在原处。请留意目标目录的同步范围。';
    controls.hidden=!on||!!step;
    download.hidden=installed;again.hidden=installed&&!info.registryError;
    existing.hidden=create.hidden=!installed||!!info.registryError;
    reuse.hidden=!installed||!info.enabled||ready||!!info.registryError;
    launch.hidden=!ready;
    wizard.hidden=!on||!step;
    locate.hidden=nameLabel.hidden=step!=='new';
    pathLabel.textContent=step==='reuse'?'当前目录 · '+info.folder:parent?'上级目录 · '+parent.folder:'先选择新仓库的上级目录';
    explain.textContent=step==='reuse'?'将当前脑图目录登记为本地仓库，保留原文件。请先退出 Obsidian。':
      '将创建文件夹并写入 Obsidian 本机仓库列表。请先退出 Obsidian，旧脑图不会自动搬迁。';
    for(const b of integration.querySelectorAll('button'))b.disabled=busy;
    name.disabled=busy;confirm.disabled=busy||step==='new'&&(!parent||!name.value.trim());
    notice.hidden=!notice.textContent;
  }
  link.onchange=e=>{if(e.isTrusted)configure(link.checked?'connect':'disconnect');};
  const pending=new Map();
  let info={}, busy=false, opening=false, board, library;
  const connected=typeof window.cbkmBoardRequest==='function' && hasBoardEngine;
  ui.host.cbkmBoard={
    take(id) {
      const job=pending.get(id);
      if(!job || job.taken) return;
      job.taken=true;
      return {...job.req,token};
    },
    reply(id,result) { pending.get(id)?.finish(result); },
    refresh:()=>configure('info')
  };
  function request(req) {
    return new Promise(resolve=>{
      const id=uid();
      const finish=result=>{clearTimeout(timer); pending.delete(id); resolve(result);};
      const timer=setTimeout(()=>finish({error:'io'}),['choose','chooseVault','vaultParent'].includes(req.type)?300000:30000);
      pending.set(id,{req,finish});
      try {window.cbkmBoardRequest(id);} catch {finish({error:'io'});}
    });
  }
  function update() {
    updateIntegration();
    enable.checked=!!info.enabled;
    enable.disabled=choose.disabled=busy||!connected;
    choose.hidden=!info.enabled&&!info.missing;
    entry.disabled=!info.enabled||busy||opening;
    entry.title=info.enabled?'整理思绪':'请在设置中启用整理思绪并选择脑图文件夹';
    status.textContent=!connected?'请使用带画布组件的桌面助手':busy?'正在读取或选择文件夹…':
      info.missing?'脑图文件夹不可用，请重新选择':info.enabled?'从「当前对话」左下角打开 · '+info.folder:'选好文件夹后，从左下角打开脑图。卡片可自由编辑，原标记保留。';
  }
  async function configure(type,params={}) {
    if(!connected||busy)return;
    busy=true;notice.textContent='';update();
    const result=await request({type,...params});
    busy=false;
    if(!result.error){
      info=result;
      if(type==='vaultParent'){
        parent=result.token?{token:result.token,folder:result.parent}:null;
      }else if(type!=='info'||!info.obsidian||!info.installed){
        step='';parent=null;
      }
    }
    if(result.error||result.notice)notice.textContent=warnings[result.error||result.notice]||warnings.io;
    update();
    if(result.error&&['choose','disable','info'].includes(type)){
      status.textContent=warnings.io;notice.hidden=true;
    }
    ui.placePanel?.();
    if(!notice.hidden)notice.scrollIntoView({block:'nearest'});
    else if(type==='connect'||type==='vaultParent')integration.scrollIntoView({block:'nearest'});
  }
  enable.onchange=e=>{if(e.isTrusted) configure(enable.checked?'choose':'disable');};
  choose.onclick=e=>{if(e.isTrusted) configure('choose');};
  update();
  entry.onclick=async e=>{
    if(!e.isTrusted||entry.disabled||board) return;
    const {conv,title,marks}=snapshot();
    if(!conv||conv==='new') return toast('请先打开一段已创建的对话');
    const key=info.key;
    opening=true;update();
    try {
      const [loaded,identified]=await Promise.all([request({type:'load',conv,key}),identifyMarks(marks)]);
      if(loaded.error) { configure('info'); return toast('无法读取脑图，请检查文件夹或文件内容。原文件已保留。',true); }
      if(!ui.host.isConnected||key!==info.key||ui.host.dataset.conv!==conv) return;
      if(!library) {
        library=loadBoardEngine();
        const sheet=new CSSStyleSheet();
        sheet.replaceSync(library.content);
        ui.shadow.adoptedStyleSheets=[sheet,...ui.shadow.adoptedStyleSheets];
      }
      board=openBoard({
        Graph:library.Graph,ui,h,toolIcon,uid,entry,title,marks:identified,loaded,
        openExternal:info.obsidian&&info.installed&&info.vault?()=>request({type:'openObsidian',conv,key}):null,
        reload:stamp=>request({type:'load',conv,key,stamp}),
        save:(data,rev)=>request({type:'save',conv,key,data,rev}),
        closed:()=>{board=null;entry.focus();}
      });
    } catch(err) {
      ui.shadow.querySelector('.mind')?.remove();
      console.warn('[整理思绪] 画布初始化失败',err);
      toast('脑图未能打开，原文件已保留');
    } finally {opening=false;update();}
  };
  return {
    isOpen:()=>!!board,
    setAllView(all) { entry.hidden=all; },
    refresh:()=>configure('info'),
    prepare:async()=>!opening&&!busy&&(!board||await board.prepare()),
    dispose() {
      board?.dispose();
      for(const job of pending.values()) job.finish({error:'io'});
      delete ui.host.cbkmBoard;
    }
  };
}

// 标记 ID 会在取消后重新标记时变化。只把选文位置的摘要放进辅助文件，
// 不用卡片正文作为身份，避免覆盖编辑或合并不同消息里的相同摘录。
async function identifyMarks(marks) {
  const encoder=new TextEncoder();
  return Promise.all(marks.map(async ({anchor,...m})=>{
    const digest=await crypto.subtle.digest('SHA-256',encoder.encode(anchor));
    return {...m,sourceKey:Array.from(new Uint8Array(digest),v=>v.toString(16).padStart(2,'0')).join('')};
  }));
}

function reconcileMarks(cards,seen,marks) {
  const fresh=[],active=new Map(marks.map(m=>[m.id,m]));
  const byKey=new Map(marks.map(m=>[m.sourceKey,m]));
  const bound=new Set(), imported=cards.filter(c=>c.number||c.sourceId);
  let updated=false;
  function bind(c,m) {
    bound.add(m.id);
    if(c.sourceId!==m.id||c.sourceKey!==m.sourceKey||c.number!==m.number||!seen.has(m.id)){
      c.sourceId=m.id;c.sourceKey=m.sourceKey;c.number=m.number;
      seen.add(m.id);updated=true;
    }
  }
  for(const c of imported){
    const m=active.get(c.sourceId);
    if(m&&!bound.has(m.id))bind(c,m);
  }
  for(const c of imported){
    if(active.has(c.sourceId))continue;
    const m=byKey.get(c.sourceKey);
    if(m&&!bound.has(m.id)&&!seen.has(m.id))bind(c,m);
  }
  // 老文件没有位置摘要。仅在编号与原摘录唯一匹配时接回旧卡，绝不按文字批量去重。
  const legacy=new Map();
  for(const c of imported)if(!c.sourceKey&&c.number){
    const k=JSON.stringify([c.number,c.text]);
    legacy.set(k,legacy.has(k)?null:c);
  }
  for(const m of marks){
    if(bound.has(m.id))continue;
    const c=legacy.get(JSON.stringify([m.number,m.text]));
    if(c&&!c.sourceKey)bind(c,m);
    else if(!seen.has(m.id)){
      fresh.push(m);seen.add(m.id);
    }
  }
  // 已取消的标记保留卡片和连线，不占用后来标记的序号。
  for(const c of imported)if(c.sourceId&&!active.has(c.sourceId)&&c.number){
    c.number=null;updated=true;
  }
  return {fresh,updated};
}

function openBoard({Graph,ui,h,toolIcon,uid,entry,title,marks,loaded,save,reload,openExternal,closed}) {
  const W=128,H=76,gap=88,grid=20;
  const data=loaded.data;
  const view=data?.view||{x:0,y:0,zoom:1};
  const seen=new Set(data?.seen);
  const baseLine={pattern:'solid',arrow:'none',route:'straight'};
  const defaults={pattern:'solid',arrow:'forward',route:'smooth'};
  for(const key of Object.keys(defaults)) defaults[key]=data?.linkDefaults?.[key]??defaults[key];
  const prefs={grid:data?.snap?.grid??true,objects:data?.snap?.objects??true};
  // 与边框同色系，浅色在白底上加深，正文保持深色。
  const inks=['','#b23230','#a34d0c','#876508','#1e7846','#2365aa','#7448b3'];
  const dash={solid:'none',dashed:'8 6',dotted:'0.1 5',dashdot:'9 5 0.1 5'};
  const colorValue=v=>typeof v==='string'?v:colors[v];
  const reference=c=>c?.kind==='file'||c?.kind==='link';
  const colors=['','#cf5351','#d48136','#bf9817','#329761','#3483cb','#9169cf'];
  const clamp=(n,lo,hi)=>Math.max(lo,Math.min(hi,n));
  const width=c=>c.w??W,height=c=>c.h??H;
  const rect=c=>({x:c.x,y:c.y,w:width(c),h:height(c)});
  const isGroup=c=>c.kind==='group';
  const bounds=list=>{
    const x=Math.min(...list.map(c=>c.x)),y=Math.min(...list.map(c=>c.y));
    return {x,y,w:Math.max(...list.map(c=>c.x+width(c)))-x,h:Math.max(...list.map(c=>c.y+height(c)))-y};
  };
  const middle=r=>({x:r.x+width(r)/2,y:r.y+height(r)/2});
  const contains=(r,p,pad=0)=>p.x>=r.x-pad&&p.x<=r.x+width(r)+pad&&p.y>=r.y-pad&&p.y<=r.y+height(r)+pad;
  const inside=(r,c)=>contains(r,c)&&contains(r,{x:c.x+width(c),y:c.y+height(c)});
  const center=()=>({x:work.clientWidth/2,y:work.clientHeight/2});
  const local=p=>({x:(p.x-view.x)/view.zoom,y:(p.y-view.y)/view.zoom});
  const screen=p=>({x:p.x*view.zoom+view.x,y:p.y*view.zoom+view.y});
  const pointer=e=>{const r=work.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top};};
  function place(el,p) {
    el.style.left=p.x+'px';el.style.top=p.y+'px';
    if(p.w!=null){el.style.width=p.w+'px';el.style.height=p.h+'px';}
  }
  let cards=data?.cards||[],links=data?.links||[],rev=loaded.rev;
  const card=id=>cards.find(c=>c.id===id);
  const line=id=>links.find(l=>l.id===id);
  const selected=new Set(),past=[],future=[],elements=new Map(),labels=new Map();
  const chosen=o=>selected.has(o.id);
  const picks=()=>cards.filter(chosen);
  const edges=()=>links.filter(chosen);
  const copy=()=>structuredClone({cards,links});
  let drag,editing,space=false,locked=false,hover=null,ghost=null;
  let dirty=0,written=0,saving,timer,closing=false,disposed=false;
  const dialog=h('dialog','mind'),head=h('div','mind-head'),work=h('div','mind-work');
  const stage=h('div','mind-stage'),back=h('div','mind-layer mind-groups'),front=h('div','mind-layer mind-cards');
  const empty=h('div','mind-empty','双击空白处，写下第一个想法');
  const status=h('output'),hint=h('span','mind-hint'),rail=h('div','mind-rail mind-float');
  const dock=h('div','mind-dock mind-float'),tools=h('div','mind-tools mind-float');
  const popup=h('div','mind-pop mind-float'),marquee=h('div','mind-marquee');
  const fixedPorts=Array.from({length:4},()=>{
    const el=h('div','mind-port mind-fixed-port');el.hidden=true;
    el.title='拖到其他卡片连线，拖到空白处接着建卡';return el;
  });
  const port=h('div','mind-port'),dots=['a','b'].map(end=>{const d=h('div','mind-dot');d.dataset.end=end;return d;});
  dialog.setAttribute('aria-label','整理思绪');dialog.tabIndex=-1;
  const button=(parent,cls,name,fn,path)=>{
    const b=path?toolIcon(cls,name,[[path]]):h('button',cls,name);
    b.onclick=fn; parent.append(b); return b;
  };
  const icons={
    pen:'M4 20l4.5-1L21 6.5 17.5 3 5 15.5 4 20Zm11-14 3 3',
    copy:'M9 9h12v12H9zM15 6V3H3v12h3',remove:'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
    fit:'M3 9V4h5m8 0h5v5M3 15v5h5m8 0h5v-5',group:'M3 9V4h5m8 0h5v5M3 15v5h5m8 0h5v-5M8 9h8v6H8z',
    color:'M12 3a9 9 0 1 0 0 18c4 0-1-6 4-6 8 0 6-12-4-12ZM7 12v.5m2-5v.5m5-1v.5m3 3v.5',
    add:'M4 3h11l5 5v13H4zM15 3v5h5M9 14h6m-3-3v6',
    style:'M3 18C12 18 12 6 21 6m-5-4 5 4-4 5',
    settings:'M3 6h10m4 0h4M3 12h4m4 0h10M3 18h10m4 0h4M13 4h4v4h-4zM7 10h4v4H7zM13 16h4v4h-4z',
    align:'M4 3v18M8 5h12v5H8zM8 14h8v5H8z'
  };
  head.append(entry.firstChild.cloneNode(true),h('strong','','整理思绪'),h('span','mind-title',title),status);
  status.title=loaded.filename+' · 点击复制文件名';
  status.tabIndex=0;status.setAttribute('role','button');
  status.setAttribute('aria-label','复制白板文件名');
  status.onclick=async()=>{
    try{await navigator.clipboard.writeText(loaded.filename);}
    catch{window.prompt('白板文件名',loaded.filename);return;}
    if(!status.className&&written===dirty)status.textContent='文件名已复制 · 已保存';
  };
  status.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();status.click();}};
  const retry=button(head,'mind-retry','重试保存',()=>flush());
  const discard=button(head,'danger mind-discard','放弃更改',()=>close(true));
  const obsidian=toolIcon('mind-obsidian','在 Obsidian 中打开当前白板',[
    ['M13 4h7v7M20 4 10 14M10 5H5a1 1 0 0 0-1 1v13a1 1 0 0 0 1 1h13a1 1 0 0 0 1-1v-5']
  ]);
  obsidian.append(h('span','','Obsidian'));
  if(openExternal)head.append(obsidian);
  obsidian.onclick=async e=>{
    if(!e.isTrusted||closing||disposed||drag||obsidian.disabled)return;
    obsidian.disabled=true;
    try{
      finish();
      if(!await flush()||disposed||closing||dirty!==written)return;
      const result=await openExternal();
      if(disposed||dirty!==written)return;
      status.className=result.opened?'':'error';
      status.textContent=result.opened?'已保存 · 已请求打开 Obsidian':
        result.error==='vault'?'请先在 Obsidian 中将脑图文件夹作为仓库打开一次':
        result.error==='obsidian'?'无法启动 Obsidian，请检查安装及仓库设置':'文件不可用，请检查脑图目录';
    }finally{obsidian.disabled=false;}
  };
  button(head,'mind-close','关闭脑图',()=>close(),'M6 6l12 12M6 18 18 6');
  button(rail,'mind-settings','画布设置',e=>settings(e.currentTarget),icons.settings);
  button(rail,'mind-plus','放大',()=>zoomBy(1.2),'M5 12h14M12 5v14');
  const zoomLabel=button(rail,'mind-zoom','100%',()=>zoomBy(1/view.zoom));
  zoomLabel.title='恢复 100%';
  button(rail,'mind-minus','缩小',()=>zoomBy(1/1.2),'M5 12h14');
  button(rail,'mind-fit','查看全部  Shift + 1',()=>fit(cards),icons.fit);
  const undo=button(rail,'mind-undo','撤销  Ctrl + Z',()=>travel(past,future),'M9 5l-6 6 6 6M4 11h10a6 6 0 0 1 6 6v2');
  const redo=button(rail,'mind-redo','重做  Ctrl + Y',()=>travel(future,past),'M15 5l6 6-6 6M20 11H10a6 6 0 0 0-6 6v2');
  button(rail,'mind-help','操作指南',e=>help(e.currentTarget),'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0ZM9 9a3 3 0 1 1 4 2.8q-1 .5-1 2M12 17v.2');
  const add=button(dock,'mind-add','点击或拖入画布新建卡片',()=>create(local(center())),icons.add);
  add.append(h('span','','新建卡片'));
  const addGroup=button(dock,'mind-group','点击或拖入画布新建分组',()=>create(local(center()),null,true),icons.group);
  const preset=button(dock,'mind-preset','新连线样式',e=>styles(e.currentTarget,true),icons.style);
  const patternBar=h('div','mind-styles');
  const options=[];
  function group(field,title,choices) {
    const row=h('div','mind-style-group');
    row.setAttribute('role','group');
    row.setAttribute('aria-label',title);
    row.append(h('span','mind-style-caption',title));
    for(const [value,name,path] of choices) {
      const b=button(row,'mind-'+field+'-'+value,name,()=>applyChoice(field,value));
      b.title=name;b.setAttribute('aria-label',name);
      const ns='http://www.w3.org/2000/svg';
      const svg=document.createElementNS(ns,'svg'),line=document.createElementNS(ns,'path');
      svg.setAttribute('viewBox','0 0 36 18');svg.setAttribute('aria-hidden','true');
      line.setAttribute('d',path||'M3 9H33');
      if(field==='pattern') line.setAttribute('stroke-dasharray',dash[value]);
      svg.append(line);b.replaceChildren(svg,h('span','',name));
      options.push({field,value,b});
    }
    patternBar.append(row);
  }
  group('pattern','线型',[
    ['solid','实线'],['dashed','虚线'],['dotted','点线'],['dashdot','点划线']
  ]);
  const endArrow='M27 4l6 5-6 5',startArrow='M9 4 3 9l6 5';
  group('arrow','箭头',[
    ['none','无箭头','M4 9H32M4 6v6M32 6v6'],
    ['forward','正向','M3 9H33'+endArrow],['backward','反向','M3 9H33'+startArrow],
    ['both','双向','M3 9H33'+endArrow+startArrow]
  ]);
  group('route','走线',[
    ['straight','直线','M4 15L32 3'],['smooth','曲线','M3 15C24 15 12 3 33 3'],
    ['orth','折线','M3 15H18V3H33']
  ]);
  retry.hidden=discard.hidden=port.hidden=marquee.hidden=popup.hidden=tools.hidden=true;
  work.append(back,stage,front,empty,marquee,port,...fixedPorts,...dots,hint,rail,dock,tools,popup);
  dialog.append(head,work);ui.shadow.append(dialog);dialog.showModal();
  const graph=new Graph({container:stage,autoResize:true,async:false,grid:false,
    panning:false,scaling:{min:0.02,max:4},interacting:false});
  // 在不参与画布缩放的同一 Shadow DOM 中测量实际字体和换行。
  const probe=h('div','mind-measure'),sample=h('div','mind-body');
  probe.setAttribute('aria-hidden','true');
  probe.append(h('small','','标记 00'),sample);work.append(probe);
  function fitText(c){
    if(isGroup(c)||!c.autoSize)return;
    // 长摘录超过最大高度后在卡内滚动，避免每次按键都排版整篇长文。
    sample.textContent=c.text.slice(0,4096)+(c.text.endsWith('\n')?'\u200b':'');
    const w=c.text?probe.offsetWidth:W,h=c.text?probe.offsetHeight:H;
    if(c.w===w&&c.h===h)return false;
    c.w=w;c.h=h;return true;
  }
  const observer=new ResizeObserver(()=>overlay());
  observer.observe(work);
  // 从卡片所在边垂直引出，转向终点所在边，不改变用户在边上的落点。
  Graph.registerConnector('mindCurve',(a,b,_,{from,to})=>{
    const k=clamp(Math.hypot(b.x-a.x,b.y-a.y)*.48,30,320);
    return 'M '+a.x+' '+a.y+' C '+[a.x+from.x*k,a.y+from.y*k,b.x+to.x*k,b.y+to.y*k,b.x,b.y].join(' ');
  },true);
  function changed() {
    dirty++;status.textContent='保存中…';
    clearTimeout(timer);timer=setTimeout(flush,320);
  }
  async function flush() {
    clearTimeout(timer);
    if(drag?.before) return false;
    if(saving) return saving;
    if(written===dirty) return true;
    saving=(async()=>{
      while(!disposed && !drag?.before && written<dirty) {
        const seq=dirty;
        const result=await save({...copy(),snap:{...prefs},linkDefaults:{...defaults},view:{...view},version:1,seen:[...seen]},rev);
        if(result.error) {
          status.textContent=result.error==='conflict'?'外部白板已修改，未覆盖。请先复制本次修改':result.error==='size'?'脑图超过 32 MB，未保存':'保存失败，请检查文件夹';
          status.className='error'; retry.hidden=discard.hidden=false;
          return false;
        }
        rev=result.rev;stamp=result.stamp;written=seq;
      }
      if(written<dirty) return false;
      status.className='';status.textContent='已保存到 .canvas';retry.hidden=discard.hidden=true;
      return true;
    })().finally(()=>{saving=null;});
    return saving;
  }
  // 仅在画布空闲时应用外部变更。读文件期间若开始输入或拖动，留到下一轮处理。
  let watching=false,stamp=loaded.stamp;
  function idle(){
    return !disposed&&!closing&&!document.hidden&&!drag&&!editing&&!saving&&dirty===written&&popup.hidden;
  }
  async function refreshCanvas(){
    if(watching||!idle())return;
    const before=rev,seq=dirty;
    watching=true;
    try{
      const remote=await reload(stamp);
      if(!idle()||before!==rev||seq!==dirty||remote.unchanged)return;
      if(remote.error||!remote.data){
        status.textContent='无法读取外部白板，保留当前内容';status.className='error';return;
      }
      stamp=remote.stamp;
      if(remote.rev===rev){status.textContent='已保存到 .canvas';status.className='';return;}
      rev=remote.rev;
      cards=remote.data.cards;links=remote.data.links;
      for(const id of remote.data.seen)seen.add(id);
      for(const key of Object.keys(defaults)) defaults[key]=remote.data.linkDefaults?.[key]??defaults[key];
      if(remote.data.snap)Object.assign(prefs,remote.data.snap);
      for(const c of cards)fitText(c);
      past.length=future.length=0;draw();select();
      status.textContent='已载入外部更改 · 已保存';status.className='';
    }finally{watching=false;}
  }
  const watcher=setInterval(refreshCanvas,2000);
  window.addEventListener('focus',refreshCanvas);
  const onHide=()=>{if(document.hidden) flush();};
  document.addEventListener('visibilitychange',onHide);
  function dispose() {
    disposed=true;clearTimeout(timer);clearInterval(watcher);window.removeEventListener('focus',refreshCanvas);
    document.removeEventListener('visibilitychange',onHide);
    ui.skipDialogKey=performance.now()+300;
    observer.disconnect();window.removeEventListener('blur',blur);
    graph.dispose();dialog.close();dialog.remove();closed();
  }
  async function close(abandon=false) {
    if(closing) return;
    cancelDrag();finish();
    if(abandon&&!window.confirm('放弃尚未写入脑图文件的更改并关闭？')) return;
    closing=true;dialog.inert=true;
    if(abandon||await flush()) dispose();
    else dialog.inert=false;
    closing=false;
  }

  function remember(state=copy()) {
    past.push(state);if(past.length>60) past.shift();future.length=0;
  }
  function commit(ids=selected) {
    draw();select([...ids]);changed();
  }
  function travel(from,to) {
    if(!from.length||locked||drag) return;
    to.push(copy());({cards,links}=from.pop());commit();
  }
  function erase() {
    if(!selected.size||locked) return;
    remember();cards=cards.filter(c=>!chosen(c));
    links=links.filter(l=>!chosen(l)&&!selected.has(l.a.card)&&!selected.has(l.b.card));
    commit([]);
  }
  function expanded(list) {
    const groups=list.filter(isGroup);
    return groups.length?cards.filter(c=>list.includes(c)||groups.some(g=>inside(g,c))):list;
  }
  function duplicate(list,offset) {
    const map=new Map();
    for(const c of expanded(list)) {
      const id=uid();map.set(c.id,id);
      const {sourceId,sourceKey,...copy}=c;
      cards.push({...copy,id,number:null,x:c.x+offset,y:c.y+offset});
    }
    for(const l of links.slice()) if(map.has(l.a.card)&&map.has(l.b.card))
      links.push({...l,id:uid(),a:{...l.a,card:map.get(l.a.card)},b:{...l.b,card:map.get(l.b.card)}});
    return list.map(c=>map.get(c.id));
  }
  function cloneSelection(){
    if(locked||!picks().length) return;
    remember();commit(duplicate(picks(),40));
  }
  function placeView() {
    graph.scale(view.zoom,view.zoom);graph.translate(view.x,view.y);
    zoomLabel.textContent=Math.round(view.zoom*100)+'%';
    for(const layer of [front,back]) layer.style.transform='translate('+view.x+'px,'+view.y+'px) scale('+view.zoom+')';
    work.style.backgroundPosition=view.x+'px '+view.y+'px';
    let size=grid*view.zoom;while(size<12) size*=2;
    work.style.backgroundSize=size+'px '+size+'px';
    work.style.setProperty('--unit',1/view.zoom+'px');
    overlay();
  }
  function zoomBy(factor,p=center()) {
    const point=local(p);
    view.zoom=clamp(view.zoom*factor,.025,4);
    view.x=p.x-point.x*view.zoom;view.y=p.y-point.y*view.zoom;
    placeView();changed();
  }
  function focusPoint(p) {
    view.x=center().x-p.x*view.zoom;view.y=center().y-p.y*view.zoom;
    placeView();changed();
  }
  function fit(list,cap=1) {
    if(!list.length) return;
    const r=bounds(list);
    view.zoom=clamp(Math.min((work.clientWidth-164)/r.w,(work.clientHeight-180)/r.h),.025,cap);
    focusPoint(middle(r));
  }
  const edgeCards=l=>[card(l.a.card),card(l.b.card)];
  const focusSelection=()=>fit([...picks(),...edges().flatMap(edgeCards)],2);
  function normal(p){
    return p.x===0?{x:-1,y:0}:p.x===1?{x:1,y:0}:p.y===0?{x:0,y:-1}:p.y===1?{x:0,y:1}:null;
  }
  function locate(p){
    if(!p.card) return p;
    const c=card(p.card);return {x:c.x+p.x*width(c),y:c.y+p.y*height(c)};
  }
  function attach(c,p) {
    const w=width(c),h=height(c),dx=p.x-c.x,dy=p.y-c.y;
    const near=Math.min(dx,w-dx,dy,h-dy);
    const ratio=(d,len)=>Math.abs(d-len/2)*view.zoom<10 ? .5 : clamp(d,10,len-10)/len;
    return {card:c.id,x:near===dx?0:near===w-dx?1:ratio(dx,w),
      y:near===dx||near===w-dx?ratio(dy,h):near===dy?0:1};
  }
  function endpoint(p,arrow){
    if(!p.card) return p;
    return {cell:p.card,anchor:{name:'topLeft',args:{dx:p.x*100+'%',dy:p.y*100+'%'}},
      connectionPoint:normal(p)?{name:'anchor',args:{offset:arrow?4:0}}:{name:'bbox',args:{offset:arrow?4:0}}};
  }
  function drawLink(l,preview=false) {
    const {arrow,pattern,route}={...baseLine,...l};
    const start=arrow==='backward'||arrow==='both',end=arrow==='forward'||arrow==='both';
    const marker=()=>({name:'block',width:11,height:10});
    const from=l.a.card&&normal(l.a),to=l.b.card&&normal(l.b);
    const curve=from||to?{name:'mindCurve',args:{from:from||{x:-to.x,y:-to.y},to:to||{x:-from.x,y:-from.y}}}:'smooth';
    return graph.addEdge({
      id:l.id,source:endpoint(l.a,start),target:endpoint(l.b,end),
      router:route==='orth'?{name:'orth',args:{padding:12}}:'normal',
      connector:route==='orth'?{name:'rounded',args:{radius:6}}:route==='smooth'?curve:'normal',
      attrs:{
        wrap:{strokeWidth:16,pointerEvents:preview?'none':'stroke'},
        line:{stroke:preview?'#0a9078':colorValue(l.color)||'#70818d',strokeWidth:2.2,strokeLinecap:'round',
          strokeDasharray:dash[pattern],sourceMarker:start?marker():null,targetMarker:end?marker():null}
      }
    });
  }
  function atLine(l,ratio=.5){
    const path=graph.findViewByCell(l.id)?.container.querySelector('path:last-child');
    if(path?.getTotalLength()) return path.getPointAtLength(path.getTotalLength()*ratio);
    const a=locate(l.a),b=locate(l.b);return {x:a.x+(b.x-a.x)*ratio,y:a.y+(b.y-a.y)*ratio};
  }
  function draw() {
    hideMenu();hover=null;port.hidden=true;
    graph.clearCells();front.replaceChildren();back.replaceChildren();elements.clear();labels.clear();
    for(const c of cards) {
      const group=isGroup(c),el=h('div',group?'mind-card mind-group-box':'mind-card');
      el.dataset.id=c.id;place(el,rect(c));elements.set(c.id,el);
      if(c.color) {
        el.style.setProperty('--tint',colorValue(c.color));
        el.style.setProperty('--heading',inks[c.color]||'color-mix(in srgb,var(--tint) 72%,black)');
      }
      // X6 维护锚点和路由，文字由同坐标系内的 HTML 卡片呈现。
      graph.addNode({id:c.id,shape:'rect',x:c.x,y:c.y,width:width(c),height:height(c),
        attrs:{body:{fill:'none',stroke:'none',pointerEvents:'none'}}});
      if(group) {
        el.append(h('span','mind-group-title',c.text||'分组'));back.append(el);
      } else {
        const tag=h('small','',c.kind==='file'?'文件引用':c.kind==='link'?'网页引用':c.number?'标记 '+String(c.number).padStart(2,'0'):c.sourceId?'原标记':'自建卡');
        el.append(tag,h('div','mind-body',c.text||'双击写下想法'));front.append(el);
      }
      for(const side of ['n','ne','e','se','s','sw','w','nw']){
        const grip=h('i','mind-grip');grip.dataset.side=side;el.append(grip);
      }
    }
    for(const l of links) {
      drawLink(l);
      if(!l.label) continue;
      const el=h('span','mind-label',l.label);
      el.dataset.link=l.id;el.style.color=colorValue(l.color)||'#495966';
      labels.set(l.id,el);front.prepend(el);place(el,atLine(l));
    }
    empty.hidden=!!cards.length;
  }
  function syncGeometry(list) {
    for(const c of list) {
      place(elements.get(c.id),rect(c));
      const node=graph.getCellById(c.id);
      if(node){node.position(c.x,c.y);node.resize(width(c),height(c));}
    }
    for(const [id,el] of labels) place(el,atLine(line(id)));
  }
  function select(ids=[]) {
    selected.clear();hideMenu();
    for(const id of ids) if(elements.has(id)||line(id)) selected.add(id);
    for(const [id,el] of elements) el.classList.toggle('picked',selected.has(id));
    for(const l of links) {
      graph.getCellById(l.id).attr('line/stroke',chosen(l)?'#078b75':colorValue(l.color)||'#70818d');
      labels.get(l.id)?.classList.toggle('picked',chosen(l));
    }
    if(tools.contains(ui.shadow.activeElement))dialog.focus({preventScroll:true});
    tools.replaceChildren();
    if(selected.size&&!locked) selectionActions(tools);
    overlay();
  }
  function overlay() {
    const list=picks(),l=line(hover)||edges()[0];
    const moving=!!drag?.moved;
    tools.hidden=!selected.size||!!editing||moving||locked;
    if(!tools.hidden) {
      const r=list.length?bounds(list):atLine(edges()[0]);
      const p=screen({x:r.x+(r.w||0)/2,y:r.y});
      const shift=list.some(isGroup)?85:list.length?54:61;
      if(!list.length){
        const link=edges()[0];
        p.y=Math.min(p.y,screen(atLine(link,.14)).y,screen(atLine(link,.86)).y);
      }
      place(tools,{x:clamp(p.x-tools.offsetWidth/2,6,work.clientWidth-tools.offsetWidth-67),
        y:clamp(p.y-shift,6,work.clientHeight-108)});
    }
    const c=list[0];
    fixedPorts.forEach((el,i)=>{
      el.hidden=locked||space||moving||!!editing||selected.size!==1||!c||isGroup(c)||view.zoom<.3;
      if(el.hidden)return;
      el.dataset.id=c.id;
      const p=locate({card:c.id,x:[0,.5,1,.5][i],y:[.5,0,.5,1][i]});
      place(el,screen(p));
    });
    for(const dot of dots){
      dot.hidden=!l||moving||locked||!!editing;
      if(dot.hidden) continue;
      const start=dot.dataset.end==='a';
      dot.dataset.link=l.id;
      place(dot,screen(atLine(l,start ? .14 : .86)));
    }
    undo.disabled=!past.length||locked;redo.disabled=!future.length||locked;
    for(const b of [add,addGroup,preset]) b.disabled=locked;
    work.classList.toggle('readonly',locked);
    hint.textContent=locked?'只读 · 在画布设置中解锁':drag?.type==='wire'?
      drag.link?'拖到卡片改接 · 松在空白处断开':'拖向另一张卡片，或松手新建卡片':
      editing?'点击外部或按 Esc 完成':selected.size?'已选 '+selected.size+' 项 · Shift 加选':'双击新建 · 拖动框选 · 空格拖动画布';
  }
  // 悬浮菜单统一限定在画布内。菜单的操作对象随当前选择变化。
  let pendingLine;
  function hideMenu(){
    pendingLine?.remove();pendingLine=null;
    if(popup.contains(ui.shadow.activeElement))dialog.focus({preventScroll:true});
    popup.hidden=true;popup.replaceChildren();
  }
  function menu(anchor,title,cls=''){
    popup.replaceChildren();popup.className='mind-pop mind-float '+cls;popup.hidden=false;
    if(title) popup.append(h('strong','',title));
    const r=anchor.getBoundingClientRect?.(),base=work.getBoundingClientRect();
    return ()=>{
      const w=popup.offsetWidth,h=popup.offsetHeight;
      const x=r?r.x-base.x+r.width/2-w/2:anchor.x;
      let y=r?r.bottom-base.y+8:anchor.y;
      if(y+h>work.clientHeight-8) y=(r?r.y-base.y:anchor.y)-h-8;
      place(popup,{x:clamp(x,8,work.clientWidth-w-8),y:clamp(y,8,work.clientHeight-h-8)});
    };
  }
  function item(cls,name,fn){
    return button(popup,cls,name,e=>{hideMenu();fn(e);});
  }
  function help(anchor) {
    const done=menu(anchor,'画布操作','mind-guide');
    for(const [k,v] of [
      ['双击空白 / 卡片 / 线','新建 / 编辑 / 添加标签'],['拖卡片边缘圆点','连到卡片或新建卡片'],
      ['拖线上的圆点','改接，松在空白处断开'],['拖选中卡片外框','调整大小，Shift 等比'],
      ['拖空白 · Shift 点击','框选 · 加选或移除'],['Alt 拖动 · Shift 拖动','复制 · 沿单轴移动'],
      ['空格拖动 / 中键','平移画布'],['滚轮 / Shift + 滚轮','上下 / 左右平移'],
      ['Ctrl 或空格 + 滚轮','围绕指针缩放'],['Shift + 1 / 2','查看全部 / 选区'],
      ['Ctrl + A / D','全选卡片 / 复制选区'],['Ctrl + Z / Y','撤销 / 重做'],
      ['Delete · Esc','删除 · 完成或取消选择']]){
      const row=h('div');row.append(h('span','',k),h('span','',v));popup.append(row);
    }
    done();
  }
  function settings(anchor) {
    const done=menu(anchor,'画布设置');
    for(const [k,name] of [['grid','吸附网格'],['objects','吸附卡片'],['locked','本次只读']]){
      const active=k==='locked'?locked:prefs[k];
      const b=button(popup,'mind-setting-'+k,(active?'✓  ':'　 ')+name,()=>{
        if(k==='locked'){locked=!locked;select();}
        else {prefs[k]=!prefs[k];changed();}
        settings(anchor);
      });
      b.setAttribute('aria-pressed',String(active));
    }
    done();
  }
  let presetMode=false;
  function styles(anchor,isPreset=false) {
    presetMode=isPreset;
    const done=menu(anchor,isPreset?'新连线样式':'所选线样式','mind-style-pop');
    popup.append(patternBar);updateChoices();done();
  }
  function updateChoices() {
    const list=presetMode?[defaults]:edges();
    for(const {field,value,b} of options)
      b.setAttribute('aria-pressed',String(list.length>0&&list.every(l=>(l[field]??baseLine[field])===value)));
  }
  function applyChoice(field,value) {
    if(locked) return;
    if(presetMode){defaults[field]=value;changed();}
    else {
      const list=edges().filter(l=>(l[field]??baseLine[field])!==value);
      if(!list.length) return;
      remember();for(const l of list) l[field]=value;
      commit();styles(tools.querySelector('.mind-line-style'));
    }
    updateChoices();
  }
  function palette(anchor) {
    const done=menu(anchor,'设置颜色','mind-palette');
    for(const [i,name] of ['默认','红','橙','黄','绿','蓝','紫'].entries()){
      const b=item('mind-color-'+i,'',()=>{
        remember();for(const o of [...picks(),...edges()]) o.color=i;
        commit();
      });
      b.title=name;b.setAttribute('aria-label',name);b.style.backgroundColor=colors[i]||'#fff';
    }
    done();
  }
  function arrange(anchor) {
    const done=menu(anchor,'对齐与排列','mind-arrange');
    for(const [i,name] of ['左对齐','水平居中','右对齐','顶对齐','垂直居中','底对齐','横排','竖排','网格','水平分布','垂直分布','等宽','等高'].entries()){
      item('mind-align-'+i,name,()=>{
        const list=picks(),r=bounds(list),n=list.length;
        const w=Math.max(...list.map(width)),h=Math.max(...list.map(height));
        remember();
        if(i<6) for(const c of list) {
          if(i<3) c.x=r.x+(r.w-width(c))*i/2;
          else c.y=r.y+(r.h-height(c))*(i-3)/2;
        } else if(i<=8) {
          const cols=i===6?n:i===7?1:Math.ceil(Math.sqrt(n));
          list.sort((a,b)=>i===6?a.x-b.x:a.y-b.y||a.x-b.x).forEach((c,j)=>{
            c.x=r.x+(j%cols)*(w+60);c.y=r.y+Math.floor(j/cols)*(h+60);
          });
        } else if(i<=10) {
          const axis=i===9?'x':'y',size=i===9?width:height;
          const step=((i===9?r.w:r.h)-list.reduce((sum,c)=>sum+size(c),0))/(n-1);
          let next=r[axis];
          for(const c of list.sort((a,b)=>a[axis]-b[axis])){c[axis]=next;next+=size(c)+step;}
        } else for(const c of list) {
          c.autoSize=false;
          if(i===11)c.w=w;else c.h=h;
        }
        commit();
      });
    }
    done();
  }
  function selectionActions(parent,where) {
    const list=picks(),lines=edges(),one=selected.size===1;
    const action=(cls,name,fn,icon)=>button(parent,cls,name,e=>fn(where||e.currentTarget),where?null:icon);
    if(!locked){
      if(one&&!reference(list[0])) action('mind-revise',list.length?'编辑':'编辑标签',()=>edit(list[0]||lines[0]),icons.pen);
      if(lines.length) {
        action('mind-line-style','连线样式',a=>styles(a),icons.style);
        if(one&&lines[0].label) action('mind-unlabel','移除标签',()=>{remember();delete lines[0].label;commit();},'M4 12h16');
      }
      action('mind-color','设置颜色',palette,icons.color);
      if(list.length){
        action('mind-copy','复制卡片',cloneSelection,icons.copy);
        const manual=list.filter(c=>!c.kind&&!c.autoSize);
        if(manual.length)action('mind-auto-size','恢复自适应大小',()=>{
          remember();
          for(const c of manual){c.autoSize=true;fitText(c);}
          commit();
        },'M3 3l6 6M3 9h6V3M21 3l-6 6m6 0h-6V3M3 21l6-6m-6 0h6v6m12 0-6-6m6 0h-6v6');
        if(list.length>1&&!list.some(isGroup)){
          action('mind-align','对齐与排列',arrange,icons.align);
          action('mind-wrap','创建分组',()=>create(null,null,true,bounds(list)),icons.group);
        }
      }
    }
    action('mind-focus','缩放到选区',()=>{hideMenu();focusSelection();},icons.fit);
    if(where&&one&&lines.length) action('mind-follow','沿线跳转',()=>{
      const l=lines[0],p=local(where),dist=a=>Math.hypot(a.x-p.x,a.y-p.y);
      const c=card((dist(locate(l.a))<dist(locate(l.b))?l.b:l.a).card);
      select([c.id]);focusPoint(middle(c));
    });
    if(!locked) action('mind-remove danger','删除',erase,icons.remove);
  }
  function edit(o,newItem=false) {
    if(locked||!o||reference(o)) return;
    hideMenu();port.hidden=true;
    const isLine=!!line(o.id),group=isGroup(o);
    const field=isLine?'label':'text',target=elements.get(o.id);
    const input=h(isLine||group?'input':'textarea','mind-input');
    input.value=o[field]||'';input.placeholder=isLine?'关系标签':group?'分组名称':'写下想法…';
    input.setAttribute('aria-label',input.placeholder);
    if(isLine){
      work.append(input);const p=screen(atLine(o));
      place(input,{x:clamp(p.x-106,8,work.clientWidth-220),y:clamp(p.y-18,5,work.clientHeight-44)});
    } else {
      target.classList.add('editing');
      if(!group) target.querySelector('.mind-body').hidden=true;
      target.append(input);
    }
    editing={o,input,field,recorded:false};
    input.oninput=()=>{
      if(!editing.recorded&&!newItem){remember();editing.recorded=true;}
      o[field]=input.value;
      if(!isLine&&!group) {
        const w=o.w,h=o.h;
        if(fitText(o)){
          // 新接出的卡片沿连接方向增长，保持落点不动。
          const joint=newItem&&links.find(l=>l.b.card===o.id)?.b;
          if(joint){o.x+=(w-o.w)*joint.x;o.y+=(h-o.h)*joint.y;}
          syncGeometry([o]);overlay();
        }
      }
      changed();
    };
    input.onblur=()=>{if(editing?.input===input) finish();};
    overlay();input.focus({preventScroll:true});
    if(group||isLine) input.select();
  }
  function finish(){
    if(!editing) return;
    const {o,input,field}=editing;
    if(input.value!==(o[field]||'')) input.oninput();
    editing=null;input.onblur=null;input.remove();
    if(line(o.id)){
      if(o.label===''){delete o.label;changed();}
      draw();select([o.id]);
    } else {
      const el=elements.get(o.id);
      el.classList.remove('editing');
      const body=el.querySelector('.mind-body,.mind-group-title');
      body.hidden=false;body.textContent=o.text||(isGroup(o)?'分组':'双击写下想法');
    }
    dialog.focus({preventScroll:true});overlay();
  }
  function create(p,from=null,group=false,wrap=null) {
    if(locked) return;
    const w=wrap?wrap.w+80:group?440:W,h=wrap?wrap.h+80:group?300:H;
    const c={id:uid(),text:group?'分组':'',number:null,w,h,
      x:wrap?wrap.x-40:p.x-w/2,y:wrap?wrap.y-40:p.y-h/2};
    if(group)c.kind='group';else c.autoSize=true;
    remember();cards.push(c);
    if(from){
      const a=locate(from);
      const dir=Math.abs(p.x-a.x)>Math.abs(p.y-a.y)?{x:Math.sign(p.x-a.x),y:0}:{x:0,y:Math.sign(p.y-a.y)};
      c.x+=dir.x*w/2;c.y+=dir.y*h/2;
      links.push({id:uid(),a:from,b:{card:c.id,x:(1-dir.x)/2,y:(1-dir.y)/2},...defaults});
    }
    commit([c.id]);
    const start=screen(c),end=screen({x:c.x+w,y:c.y+h});
    if(end.x-start.x>work.clientWidth-90||end.y-start.y>work.clientHeight-130) fit([c],view.zoom);
    else {
      view.x+=Math.max(0,12-start.x)-Math.max(0,end.x-work.clientWidth+70);
      view.y+=Math.max(0,42-start.y)-Math.max(0,end.y-work.clientHeight+82);
      placeView();
    }
    edit(c,true);
  }
  // 所有指针手势在同一层判定。拖动期间仅预览，松手才把结果作为一步写入历史。
  const inUI=e=>e.target.closest('.mind-float,.mind-input');
  const targetId=e=>e.target.closest('.mind-card')?.dataset.id||
    e.target.closest('[data-link]')?.dataset.link||e.target.closest('.x6-edge')?.getAttribute('data-cell-id');
  function showPort(c,p) {
    port.hidden=true;
    if(!c||isGroup(c)||locked||editing||space) return;
    const a=attach(c,p),q=locate(a);
    if(Math.hypot(p.x-q.x,p.y-q.y)*view.zoom>15) return;
    port.hidden=false;port.dataset.id=c.id;place(port,screen(q));
  }
  function hoverAt(e) {
    if(inUI(e)||e.target===port)return;
    if(e.target.classList.contains('mind-fixed-port')){port.hidden=true;return;}
    const id=targetId(e);
    const next=line(id)?.id;
    if(next!==hover){hover=next;overlay();}
    showPort(e.target.dataset.side?null:card(id),local(pointer(e)));
  }
  work.onpointerleave=()=>{if(!drag){hover=null;port.hidden=true;overlay();}};
  work.ondblclick=e=>{
    if(inUI(e)||locked||space||e.button!==0||e.target.closest('.mind-port')||e.target.dataset.end) return;
    e.preventDefault();const id=targetId({target:ui.shadow.elementFromPoint(e.clientX,e.clientY)||e.target});
    if(id){select([id]);edit(card(id)||line(id));}
    else create(local(pointer(e)));
  };
  work.oncontextmenu=e=>{
    if(e.target.closest('.mind-input')) return;
    e.preventDefault();e.stopPropagation();
    if(drag||inUI(e))return;
    const p=pointer(e),id=targetId(e);
    if(!selected.has(id)) select(id?[id]:[]);
    const done=menu(p);
    if(id) selectionActions(popup,p);
    else {
      if(!locked){
        item('mind-add-here','新建卡片',()=>create(local(p)));
        item('mind-group-here','创建分组',()=>create(local(p),null,true));
      }
      item('mind-see-all','查看全部',()=>fit(cards));
      item('mind-canvas-settings','画布设置',()=>settings(p));
    }
    done();
  };
  work.addEventListener('wheel',e=>{
    if(e.target.closest('.mind-pop,.mind-input')) return;
    e.stopPropagation();e.preventDefault();
    if(drag) return;
    const body=e.target.closest('.mind-card.picked')?.querySelector('.mind-body');
    if(!space&&!e.ctrlKey&&!e.shiftKey&&body&&body.scrollHeight>body.clientHeight){
      body.scrollTop+=e.deltaY;return;
    }
    hideMenu();port.hidden=true;
    if(space||e.ctrlKey||e.metaKey) zoomBy(Math.exp(-clamp(e.deltaY,-160,160)*.002),pointer(e));
    else{
      view.x-=e.shiftKey?e.deltaY||e.deltaX:e.deltaX;
      if(!e.shiftKey)view.y-=e.deltaY;
      placeView();changed();
    }
  },{passive:false});
  dialog.addEventListener('pointerdown',e=>{
    if(!e.target.closest('.mind-input')) finish();
    if(!popup.contains(e.target)) hideMenu();
  },true);
  function begin(e,type,extra={}) {
    const start=pointer(e);
    drag={type,start,origin:local(start),id:e.pointerId,...extra};
    port.hidden=true;work.setPointerCapture(e.pointerId);
  }
  work.addEventListener('pointerdown',e=>{
    if(drag||e.button===2||inUI(e)) return;
    e.preventDefault();e.stopPropagation();dialog.focus({preventScroll:true});
    if(e.button===1||space) {begin(e,'pan',{base:{...view}});return;}
    const p=local(pointer(e)),id=targetId(e);
    const c=card(id),side=e.target.dataset.side,end=e.target.dataset.end;
    if(!locked&&end) {
      const link=line(id);select([id]);begin(e,'wire',{link,end,a:link[end==='a'?'b':'a']});return;
    }
    if(!locked&&side) {begin(e,'resize',{side,c,base:rect(c)});return;}
    if(!locked&&e.target.classList.contains('mind-port')) {
      const handle=e.target,source=card(handle.dataset.id);
      begin(e,'wire',{a:attach(source,local({x:handle.offsetLeft,y:handle.offsetTop}))});return;
    }
    if(id){
      if(e.shiftKey){
        if(selected.has(id)){select([...selected].filter(x=>x!==id));return;}
        select([...selected,id]);
      } else if(!selected.has(id)) select([id]);
      if(c&&!locked){
        for(const [key,el] of elements)el.style.zIndex=key===id?'2':'';
        begin(e,'move',{alt:e.altKey,ids:[...selected],c});
      }
    } else {
      if(!e.shiftKey)select();
      begin(e,'box',{ids:[...selected]});
    }
  },true);
  for(const b of [add,addGroup]){
    b.onpointerdown=e=>{
      if(locked||e.button!==0||drag)return;
      e.preventDefault();begin(e,'add',{group:b===addGroup});
    };
  }
  function snap(value,axis,offsets,ignore) {
    if(space) return value;
    let best=prefs.grid?Math.round(value/grid)*grid:value,dist=7/view.zoom;
    if(prefs.objects) for(const c of cards) if(!ignore.has(c.id)){
      const size=axis==='x'?width(c):height(c);
      for(const off of offsets) for(const gap of [0,size/2,size]){
        const n=c[axis]+gap-off,d=Math.abs(n-value);
        if(d<dist){dist=d;best=n;}
      }
    }
    return best;
  }
  function move(d,dx,dy,e) {
    if(!d.list){
      if(d.alt){const ids=duplicate(picks(),0);draw();select(ids);}
      d.list=expanded(picks());d.initial=d.list.map(rect);d.bounds=bounds(d.initial);
      d.ignore=new Set(d.list.map(c=>c.id));
    }
    const r=d.bounds,axis=e.shiftKey?(Math.abs(dx)>Math.abs(dy)?'x':'y'):'';
    dx=axis==='y'||!dx?0:snap(r.x+dx,'x',[0,r.w/2,r.w],d.ignore)-r.x;
    dy=axis==='x'||!dy?0:snap(r.y+dy,'y',[0,r.h/2,r.h],d.ignore)-r.y;
    d.list.forEach((c,i)=>{c.x=d.initial[i].x+dx;c.y=d.initial[i].y+dy;});
    syncGeometry(d.list);
  }
  function resize(d,dx,dy,e) {
    const {base:r,c,side:s}=d;
    const left=s.includes('w'),top=s.includes('n'),ignore=new Set([c.id]);
    let w=r.w,h=r.h;
    if(left||s.includes('e')) {
      const x=snap(r.x+(left?0:w)+dx,'x',[0],ignore);
      w=Math.max(120,left?r.x+w-x:x-r.x);
    }
    if(top||s.includes('s')){
      const y=snap(r.y+(top?0:h)+dy,'y',[0],ignore);
      h=Math.max(76,top?r.y+h-y:y-r.y);
    }
    if(e.shiftKey){
      const scale=Math.max(120/r.w,76/r.h,Math.abs(w/r.w-1)>Math.abs(h/r.h-1)?w/r.w:h/r.h);
      w=r.w*scale;h=r.h*scale;
    }
    if(!isGroup(c))c.autoSize=false;
    c.w=clamp(w,120,1e6);c.h=clamp(h,76,1e6);
    c.x=left?r.x+r.w-c.w:r.x;c.y=top?r.y+r.h-c.h:r.y;
    syncGeometry([c]);
  }
  function wireTarget(p) {
    const found=[...front.children].reverse().sort((a,b)=>Number(b.style.zIndex)-Number(a.style.zIndex)).find(el=>{
      const c=card(el.dataset.id);
      return c&&contains(c,p,10/view.zoom);
    });
    return found&&card(found.dataset.id);
  }
  function preview(d,p) {
    const target=wireTarget(p);
    const valid=target&&target.id!==d.a.card;
    d.target?.classList.remove('receiving');
    d.target=valid?elements.get(target.id):null;
    d.target?.classList.add('receiving');
    const b=valid?attach(target,p):p,reverse=d.end==='a';
    const side=valid?normal(b):null;
    const which=side?target.id+':'+side.x+','+side.y:'';
    if(ghost&&d.which!==which){ghost.remove();ghost=null;}
    d.which=which;
    if(!ghost){
      if(d.link)graph.findViewByCell(d.link.id).container.style.opacity='.15';
      ghost=drawLink({...(d.link||defaults),id:uid(),a:reverse?b:d.a,b:reverse?d.a:b},true);
    } else {
      const args=endpoint(b,false);
      if(reverse)ghost.setSource(args);else ghost.setTarget(args);
    }
  }
  work.onpointermove=e=>{
    const d=drag;
    if(!d){hoverAt(e);return;}
    if(e.pointerId!==d.id) return;
    if(!(e.buttons&5)){cancelDrag();return;}
    const pos=pointer(e),p=local(pos),x=pos.x-d.start.x,y=pos.y-d.start.y;
    if(!d.moved){
      if(Math.hypot(x,y)<4)return;
      if(['move','resize'].includes(d.type))d.before=copy();
      d.moved=true;overlay();
    }
    if(d.type==='wire') preview(d,p);
    if(d.type==='move') move(d,x/view.zoom,y/view.zoom,e);
    if(d.type==='resize') resize(d,x/view.zoom,y/view.zoom,e);
    if(d.type==='pan'){
      view.x=d.base.x+x;view.y=d.base.y+y;placeView();
    }
    if(d.type==='add'||d.type==='box'){
      marquee.hidden=false;
      if(d.type==='add'){
        const w=(d.group?440:W)*view.zoom,h=(d.group?300:H)*view.zoom;
        place(marquee,{x:pos.x-w/2,y:pos.y-h/2,w,h});
      }else{
        const r={x:Math.min(d.origin.x,p.x),y:Math.min(d.origin.y,p.y),w:Math.abs(x)/view.zoom,h:Math.abs(y)/view.zoom};
        place(marquee,{...screen(r),w:Math.abs(x),h:Math.abs(y)});
        select([...d.ids,...cards.filter(c=>inside(r,c)).map(c=>c.id)]);
      }
    }
  };
  function release(){
    const d=drag;drag=null;
    if(work.hasPointerCapture(d.id))work.releasePointerCapture(d.id);
    d.target?.classList.remove('receiving');
    ghost?.remove();ghost=null;
    if(d.link)graph.findViewByCell(d.link.id).container.style.opacity='';
    marquee.hidden=true;hover=null;overlay();
  }
  function cancelDrag(){
    if(!drag)return;
    const d=drag;release();
    if(d.before){({cards,links}=d.before);draw();select(d.ids||[...selected]);}
    if(d.type==='pan'){Object.assign(view,d.base);placeView();}
    if(d.type==='box')select(d.ids);
    if(written<dirty)flush();
  }
  work.onpointercancel=e=>{if(e.pointerId===drag?.id)cancelDrag();};
  work.onlostpointercapture=e=>{
    if(e.target!==work||e.pointerId!==drag?.id||work.hasPointerCapture(e.pointerId))return;
    // 浏览器有时会在指针仍按下时释放捕获。按键仍按下时接回同一次拖动。
    if(e.buttons&5){
      try{work.setPointerCapture(e.pointerId);return;}catch{}
    }
    cancelDrag();
  };
  work.onpointerup=e=>{
    const d=drag;
    if(!d||d.id!==e.pointerId)return;
    const pos=pointer(e),p=local(pos);
    release();
    if(d.type==='add'){
      if(!d.moved)create(local(center()),null,d.group);
      else if(contains({x:0,y:0,w:work.clientWidth,h:work.clientHeight},pos))create(p,null,d.group);
      return;
    }
    if(!d.moved)return;
    if(d.type==='move'||d.type==='resize'){remember(d.before);changed();overlay();return;}
    if(d.type==='pan'){changed();return;}
    if(d.type!=='wire'||!contains({x:0,y:0,w:work.clientWidth,h:work.clientHeight},pos))return;
    const target=wireTarget(p);
    if(target?.id===d.a.card)return;
    if(!target&&!d.link){
      pendingLine=drawLink({...defaults,id:uid(),a:d.a,b:p},true);
      const done=menu(pos,'连接到新卡片');
      item('mind-add-linked','＋ 新建卡片',()=>create(p,d.a));
      item('mind-cancel','取消',()=>{});done();
      return;
    }
    remember();
    if(!target){links=links.filter(l=>l!==d.link);commit([]);return;}
    const b=attach(target,p),l=d.link||{id:uid(),a:d.a,b,...defaults};
    if(d.link)l[d.end]=b;else links.push(l);
    commit([l.id]);
  };
  dialog.oncancel=e=>e.preventDefault();
  const setSpace=active=>{space=active;work.classList.toggle('space',space);if(space)port.hidden=true;overlay();};
  const blur=()=>{setSpace(false);cancelDrag();};
  window.addEventListener('blur',blur);
  dialog.onkeyup=e=>{e.stopPropagation();if(e.code==='Space')setSpace(false);};
  dialog.onkeydown=e=>{
    e.stopPropagation();
    if(e.isComposing) return;
    if(e.key==='Escape') {
      e.preventDefault();
      if(editing)finish();
      else if(drag)cancelDrag();
      else if(!popup.hidden)hideMenu();
      else if(selected.size)select();
      else close();
      return;
    }
    if(editing){
      if(e.key==='Enter'&&(e.ctrlKey||e.metaKey||editing.input.tagName==='INPUT')){e.preventDefault();finish();}
      return;
    }
    if(e.code==='Space'){e.preventDefault();setSpace(true);return;}
    if(drag)return;
    const key=e.key.toLowerCase(),mod=e.ctrlKey||e.metaKey;
    if(e.shiftKey&&e.code==='Digit1')fit(cards);
    else if(e.shiftKey&&e.code==='Digit2')focusSelection();
    else if(mod&&key==='a')select(cards.map(c=>c.id));
    else if(mod&&key==='d')cloneSelection();
    else if(mod&&(key==='z'||key==='y')) (key==='y'||e.shiftKey?redo:undo).click();
    else if(key==='delete'||key==='backspace')erase();
    else if(key==='enter'&&selected.size===1&&e.target===dialog)edit(picks()[0]||edges()[0]);
    else return;
    e.preventDefault();
  };
  // 旧标记卡没有尺寸，旧自建卡则写入了固定默认尺寸。保留其他自定义尺寸。
  for(const c of cards)if(!isGroup(c)){
    c.autoSize??=(c.w==null&&c.h==null)||(c.number===null&&c.w===268&&c.h===148);
    fitText(c);
  }
  const {fresh,updated}=reconcileMarks(cards,seen,marks);
  const cols=Math.max(1,Math.ceil(Math.sqrt(fresh.length*1.3)));
  let x=0,y=cards.length?Math.max(...cards.map(c=>c.y+height(c)))+gap:0,rowH=0,col=0;
  for(const m of fresh){
    const c={id:uid(),sourceId:m.id,sourceKey:m.sourceKey,number:m.number,text:m.text,autoSize:true};
    fitText(c);
    if(col&&(col>=cols||x+c.w>work.clientWidth-100)){
      x=0;y+=rowH+gap;rowH=0;col=0;
    }
    c.x=x;c.y=y;cards.push(c);
    x+=c.w+gap;rowH=Math.max(rowH,c.h);col++;
  }
  draw();select();placeView();
  if(!data||fresh.length||loaded.external) {
    if(cards.length)fit(cards);else changed();
  }else if(loaded.legacy||updated)changed();else status.textContent='已保存到 .canvas';
  dialog.focus();
  return {dispose,prepare:async()=>!drag&&await flush()};
}
