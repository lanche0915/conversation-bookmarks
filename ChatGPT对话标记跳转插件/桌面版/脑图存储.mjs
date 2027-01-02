import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { access, constants, lstat, mkdir, readFile, readdir, rmdir, unlink } from 'node:fs/promises';
import path from 'node:path';
import { chooseFolder, writeNew, replaceLocal } from './截图.mjs';
import { redact } from './保存文档.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const limit = 32 * 1024 * 1024;
async function atomic(file, data) {
  const tmp = file+'.'+randomUUID()+'.tmp';
  await writeNew(tmp, data);
  try { await replaceLocal(tmp, file); }
  catch (e) { await unlink(tmp).catch(()=>{}); throw e; }
}

// 只接收卡片和端点数据，不反序列化 X6 图形、任意 HTML 或文件路径。
function validate(data) {
  const {cards,links,seen,view} = data;
  const id = value => typeof value==='string' && /^[a-zA-Z0-9_-]{1,128}$/.test(value);
  const coord = v => Number.isFinite(v) && Math.abs(v)<1e8;
  const ratio = v => Number.isFinite(v) && v>=0 && v<=1;
  const ids = new Set();
  const endpoint = p => ids.has(p.card) && ratio(p.x) && ratio(p.y);
  if(data.version!==1 || !Array.isArray(cards) || !Array.isArray(links) ||
     !Array.isArray(seen) || !seen.every(id) || !coord(view.x) || !coord(view.y) ||
     !Number.isFinite(view.zoom) || view.zoom<0.02 || view.zoom>4) throw Error('脑图格式无效');
  const color=i=>i===undefined||hex(i)||Number.isInteger(i)&&i>=0&&i<=6;
  if(data.snap!==undefined&&(!data.snap||typeof data.snap.grid!=='boolean'||typeof data.snap.objects!=='boolean'))throw Error('吸附设置无效');
  for(const c of cards) {
    if((c.sourceId!==undefined&&(!id(c.sourceId)||c.kind!==undefined))||
       (c.sourceKey!==undefined&&(!c.sourceId||typeof c.sourceKey!=='string'||!/^[a-f0-9]{64}$/.test(c.sourceKey))))
      throw Error('卡片来源无效');
    if(c.autoSize!==undefined&&typeof c.autoSize!=='boolean')throw Error('卡片尺寸模式无效');
    if(!color(c.color)||!['group','file','link',undefined].includes(c.kind)||
       (c.w!==undefined&&(!coord(c.w)||c.w<1))||(c.h!==undefined&&(!coord(c.h)||c.h<1)))throw Error('卡片样式无效');
    if(!id(c.id) || ids.has(c.id) || !coord(c.x) || !coord(c.y) || typeof c.text!=='string' ||
       !(c.number===null || Number.isSafeInteger(c.number))) throw Error('卡片无效');
    ids.add(c.id);
  }
  // 旧脑图不含样式字段。只允许内置样式名，禁止文件直接指定 SVG 或 X6 配置。
  function validateStyle(style) {
    if(!style || typeof style!=='object' || Array.isArray(style) ||
       ![undefined,'solid','dashed','dotted','dashdot'].includes(style.pattern) ||
       ![undefined,'none','forward','backward','both'].includes(style.arrow) ||
       ![undefined,'straight','smooth','orth'].includes(style.route)) throw Error('连线样式无效');
  }
  if(data.linkDefaults!==undefined) validateStyle(data.linkDefaults);
  const edges = new Set();
  for(const l of links) {
    if(!id(l.id) || ids.has(l.id) || edges.has(l.id) || !endpoint(l.a) || !endpoint(l.b)) throw Error('连线无效');
    if(!color(l.color)||(l.label!==undefined&&typeof l.label!=='string'))throw Error('连线标注无效');
    validateStyle(l);
    edges.add(l.id);
  }
  return data;
}

// JSON Canvas 1.0。正文、布局与关系以 .canvas 为准。辅助文件只补充标准未覆盖的信息。
const sides={top:[.5,0],right:[1,.5],bottom:[.5,1],left:[0,.5]};
const hex=v=>typeof v==='string'&&/^#[\da-f]{6}$/i.test(v);
const paint=v=>v?String(v):undefined;
const byId=items=>new Map(items.map(o=>[o.id,o]));
function colorOf(v){
  if(v==null)return undefined;
  if(hex(v))return v;
  if(typeof v==='string'&&/^[1-6]$/.test(v))return Number(v);
  throw Error('白板颜色无效');
}
function sideOf(p,c){
  const w=c.width,h=c.height;
  const distances=[p.y*h,(1-p.x)*w,(1-p.y)*h,p.x*w];
  return Object.keys(sides)[distances.indexOf(Math.min(...distances))];
}
function record(value){
  if(!value||Array.isArray(value)||typeof value!=='object')throw Error('白板结构无效');
  return value;
}
// 旧版只存了导入顺序。在辅助记录完整时按这份顺序恢复关联，
// 不能依赖 Obsidian 中可能已经改变的节点叠放顺序。
function legacySources(cards,seen){
  const numbered=cards.filter(c=>c.number);
  if(numbered.length!==seen?.length||cards.some(c=>c.sourceId))return new Map();
  return new Map(numbered.map((c,i)=>[c.id,seen[i]]));
}
export function readCanvas(doc,meta={}){
  record(doc);record(meta);
  if((doc.nodes!==undefined&&!Array.isArray(doc.nodes))||(doc.edges!==undefined&&!Array.isArray(doc.edges)))throw Error('白板数组无效');
  if(meta.version!==undefined&&meta.version!==1)throw Error('辅助数据版本不支持');
  const sources=legacySources(meta.cards??[],meta.seen);
  const notes=byId(meta.cards??[]),styles=byId(meta.links??[]);
  const cards=(doc.nodes??[]).map(n=>{
    const m=notes.get(n.id);
    const field=({text:'text',group:'label',file:'file',link:'url'})[n.type];
    if(!['text','group','file','link'].includes(n.type)||![n.x,n.y,n.width,n.height].every(Number.isFinite)||
       n.width<=0||n.height<=0)throw Error('白板节点无效');
    const c={id:n.id,text:n.type==='group'?(n.label??''):n[field],number:n.type==='text'?m?.number??null:null,
      x:n.x,y:n.y,w:n.width,h:n.height};
    // 整数像素与上次写出值一致时，恢复助手的小数位置。尊重外部手动调整的尺寸。
    for(const [key,v] of [['x',n.x],['y',n.y],['w',n.width],['h',n.height]])
      if(m&&Math.round(m[key])===v)c[key]=m[key];
    if(n.type!=='text')c.kind=n.type;
    else if(m?.sourceId!==undefined){
      c.sourceId=m.sourceId;
      if(m.sourceKey!==undefined)c.sourceKey=m.sourceKey;
    }
    else if(sources.has(n.id))c.sourceId=sources.get(n.id);
    if(n.type==='text') c.autoSize=!!m?.autoSize&&c.w===m.w&&c.h===m.h;
    if(n.color!=null)c.color=colorOf(n.color);
    return c;
  });
  const nodes=byId(cards);
  const links=(doc.edges??[]).map(e=>{
    const m=styles.get(e.id);
    function end(which,slot){
      const card=e[which+'Node'],side=e[which+'Side']??(slot==='a'?'right':'left');
      if(!nodes.has(card)||!Object.hasOwn(sides,side))throw Error('白板连线端点无效');
      const prior=m?.[slot];
      if(prior?.card===card&&prior.side===side)return {card,x:prior.x,y:prior.y};
      const [x,y]=sides[side];return {card,x,y};
    }
    const from=e.fromEnd??'none',to=e.toEnd??'arrow';
    if(![from,to].every(v=>v==='arrow'||v==='none'))throw Error('箭头无效');
    const l={id:e.id,a:end('from','a'),b:end('to','b'),
      arrow:from==='arrow'?(to==='arrow'?'both':'backward'):(to==='arrow'?'forward':'none'),
      pattern:m?.pattern??'solid',route:m?.route??'smooth'};
    if(e.label!=null)l.label=e.label;
    if(e.color!=null)l.color=colorOf(e.color);
    return l;
  });
  const data={version:1,cards,links,seen:meta.seen??[],view:meta.view??{x:0,y:0,zoom:1}};
  if(meta.snap)data.snap=meta.snap;
  if(meta.linkDefaults)data.linkDefaults=meta.linkDefaults;
  return validate(data);
}
function encodeCanvas(data,previous={}){
  validate(data);
  const oldNodes=byId(previous.nodes??[]),oldEdges=byId(previous.edges??[]);
  const meta={version:1,seen:data.seen,view:data.view,snap:data.snap,linkDefaults:data.linkDefaults,cards:[],links:[]};
  const nodes=data.cards.map(c=>{
    const type=c.kind??'text',old=oldNodes.get(c.id);
    const w=c.w??268,h=c.h??148;
    meta.cards.push({id:c.id,number:c.number,sourceId:c.sourceId,sourceKey:c.sourceKey,autoSize:c.autoSize??(type==='text'&&
      (c.w==null&&c.h==null||c.number===null&&w===268&&h===148)),x:c.x,y:c.y,w,h});
    const field=({text:'text',group:'label',file:'file',link:'url'})[type];
    return {...(old?.type===type?old:{}),id:c.id,type,x:Math.round(c.x),y:Math.round(c.y),
      width:Math.max(1,Math.round(w)),height:Math.max(1,Math.round(h)),color:paint(c.color),[field]:c.text};
  });
  // 新建组框应位于卡片之下，已有白板的节点叠放顺序保持不变。
  const ordered=[...nodes.filter(n=>n.type==='group'&&!oldNodes.has(n.id)),
    ...nodes.filter(n=>n.type!=='group'||oldNodes.has(n.id))];
  const index=byId(nodes);
  const edges=data.links.map(l=>{
    const a={...l.a,side:sideOf(l.a,index.get(l.a.card))};
    const b={...l.b,side:sideOf(l.b,index.get(l.b.card))};
    meta.links.push({id:l.id,a,b,pattern:l.pattern??'solid',route:l.route??'straight'});
    return {...oldEdges.get(l.id),id:l.id,fromNode:a.card,toNode:b.card,fromSide:a.side,toSide:b.side,
      fromEnd:['backward','both'].includes(l.arrow)?'arrow':'none',
      toEnd:['forward','both'].includes(l.arrow)?'arrow':'none',label:l.label,color:paint(l.color)};
  });
  return {doc:{...previous,nodes:ordered,edges},meta};
}
const parseJSON=text=>JSON.parse(text.replace(/^\uFEFF/,''));
async function infoOf(file){
  try{
    const st=await lstat(file);
    if(!st.isFile()||st.size>limit)throw Error('脑图文件无效');
    return st;
  }catch(e){if(e.code!=='ENOENT')throw e;return null;}
}
async function contents(file){
  return await infoOf(file)?readFile(file,'utf8'):null;
}
function paths(folder,base){
  const dir=path.join(folder,'.cbkm');
  const side=path.join(dir,base+'.json');
  return {dir,side,pending:side+'.pending',file:path.join(folder,base+'.canvas'),legacy:path.join(folder,base+'.mind.json')};
}
async function checkDir(dir,create=false){
  if(create)await mkdir(dir,{recursive:true});
  try{if(!(await lstat(dir)).isDirectory())throw Error('辅助目录无效');}
  catch(e){if(create||e.code!=='ENOENT')throw e;}
}
async function stampOf(paths){
  await checkDir(paths.dir);
  const stats=await Promise.all([paths.file,paths.side,paths.pending].map(infoOf));
  return stats.map(st=>st?[st.ino,st.size,st.mtimeMs,st.ctimeMs].join('/'):'').join('|');
}
async function state(paths){
  // Obsidian 可能恰好正在替换文件，短暂退避后重新读取一对稳定快照。
  for(let attempt=0;;attempt++){
    try{return await snapshot(paths);}
    catch(e){
      if(attempt>=3||!(e instanceof SyntaxError||['EAGAIN','ENOENT','EBUSY','EPERM'].includes(e.code)))throw e;
      await new Promise(resolve=>setTimeout(resolve,80*(attempt+1)));
    }
  }
}
async function snapshot(paths){
  const stamp=await stampOf(paths);
  const [raw,side,pending]=await Promise.all([paths.file,paths.side,paths.pending].map(contents));
  if(stamp!==await stampOf(paths))throw Object.assign(Error('文件正在变化'),{code:'EAGAIN'});
  if(raw===null){
    if(side!==null)throw Error('白板已被移动或删除，未覆盖');
    const legacy=await contents(paths.legacy);
    const data=legacy===null?null:validate(parseJSON(legacy));
    if(data){
      const sources=legacySources(data.cards,data.seen);
      for(const c of data.cards)if(sources.has(c.id))c.sourceId=sources.get(c.id);
    }
    return {raw,stamp,rev:legacy===null?'':'old-'+hash(legacy),data};
  }
  const doc=parseJSON(raw),digest=hash(raw);
  const next=pending!==null?parseJSON(pending):null;
  const meta=next?.canvasHash===digest?next:side===null?{}:parseJSON(side);
  const data=readCanvas(doc,meta);
  return {raw,doc,data,stamp,rev:hash(digest+JSON.stringify(meta)),hasMeta:!!meta.version};
}
async function savePair(paths,data,prior){
  const {doc,meta}=encodeCanvas(data,prior.doc);
  // 仅平移、缩放或改辅助样式时无须触碰 Obsidian 正在查看的文件。
  const same=prior.doc&&JSON.stringify(doc)===JSON.stringify(encodeCanvas(prior.data,prior.doc).doc);
  const raw=same?prior.raw:JSON.stringify(doc,null,2)+'\n';
  meta.canvasHash=hash(raw);
  const extra=JSON.stringify(meta);
  if(Buffer.byteLength(raw)>limit||Buffer.byteLength(extra)>limit)return {error:'size'};
  await checkDir(paths.dir,true);
  const tmp=paths.file+'.'+randomUUID()+'.tmp';
  const replacing=!same&&prior.raw!==null;
  if(replacing)await writeNew(tmp,raw);
  try{
    if(prior.stamp!==await stampOf(paths)||(await state(paths)).rev!==prior.rev)return {error:'conflict'};
    if(!same){
      // 先留下可恢复的辅助数据。主文件写好后若中断，只按匹配的摘要读取它。
      await atomic(paths.pending,extra);
      if(await contents(paths.file)!==prior.raw)return {error:'conflict'};
      if(prior.raw===null){
        try{await writeNew(paths.file,raw);}
        catch(e){if(e.code==='EEXIST')return {error:'conflict'};throw e;}
      }else await replaceLocal(tmp,paths.file,prior.raw);
      await replaceLocal(paths.pending,paths.side);
    }else {
      await atomic(paths.side,extra);
      if(await infoOf(paths.pending))await unlink(paths.pending);
    }
    const stamp=await stampOf(paths);
    if(await contents(paths.file)!==raw)return {error:'conflict'};
    return {stamp,rev:hash(meta.canvasHash+extra)};
  }finally{if(replacing)await unlink(tmp).catch(()=>{});}
}
// 升级既有文件时只创建缺失的 .canvas，保留 .mind.json 原件。
export async function migrateBoard(folder,base){
  if(!/^(ChatGPT|ZCode)-[a-f0-9]{32}$/.test(base))throw Error('文件名无效');
  const files=paths(folder,base);
  if(await infoOf(files.file))return false;
  const before=await state(files);
  if(!before.data)return false;
  const result=await savePair(files,before.data,before);
  if(result.error)throw Error(result.error);
  return true;
}

// 只能打开当前会话对应的本地白板。路径来自已选目录，不接受页面传入的文件名或命令。
async function obsidianExe() {
  const reg=path.join(process.env.SystemRoot,'System32','reg.exe');
  const {stdout}=await promisify(execFile)(reg,['query','HKCR\\obsidian\\shell\\open\\command','/ve'],
    {windowsHide:true,encoding:'buffer',timeout:4000});
  // 只取程序路径，绝不执行注册表内的命令字符串。兼容中文 Windows 的本地编码。
  for(const encoding of ['utf-8','gb18030']){
    const entry=new TextDecoder(encoding).decode(stdout);
    const exe=entry.match(/REG_SZ\s+"([^"]+\\Obsidian\.exe)"\s/i)?.[1];
    if(!exe||!path.isAbsolute(exe)||exe.includes('\ufffd'))continue;
    try{await access(exe,constants.F_OK);}catch{continue;}
    return exe;
  }
  return null;
}
async function launchObsidian(uri) {
    const exe=await obsidianExe();
    if(!exe)throw Error('未找到 Obsidian');
    await new Promise((resolve,reject)=>{
      const child=spawn(exe,[uri],{stdio:'ignore',detached:true,shell:false});
      child.once('error',reject);
      child.once('spawn',()=>{child.unref();resolve();});
    });
}

// 仅在用户启用接入后检测。程序路径、仓库路径都由本机取得。
async function detected(){
  try{return !!await obsidianExe();}catch{return false;}
}
async function running(){
  const tasklist=path.join(process.env.SystemRoot,'System32','tasklist.exe');
  const {stdout}=await promisify(execFile)(tasklist,['/FI','IMAGENAME eq Obsidian.exe','/NH'],
    {windowsHide:true,timeout:8000});
  return /obsidian\.exe/i.test(stdout);
}
async function downloadPage(){
  // 固定官网地址，不接受页面传入的下载链接或安装命令。
  const child=spawn(path.join(process.env.SystemRoot,'explorer.exe'),['https://obsidian.md/download'],
    {stdio:'ignore',windowsHide:true,shell:false});
  await new Promise((resolve,reject)=>{child.once('spawn',resolve);child.once('error',reject);});
  child.unref();
}
function within(folder,file){
  const relative=path.relative(folder,file);
  return !path.isAbsolute(relative)&&relative!=='..'&&!relative.startsWith('..'+path.sep);
}
function containing(registry,folder){
  if(!folder)return;
  return Object.entries(registry.vaults??{}).filter(([,v])=>typeof v?.path==='string'&&
    path.isAbsolute(v.path)&&within(v.path,folder)).sort((a,b)=>b[1].path.length-a[1].path.length)[0];
}
function vaultConfig(profile){return path.join(profile,'obsidian','obsidian.json');}
async function vaultList(profile){
  const raw=await contents(vaultConfig(profile));
  const doc=raw===null?{}:record(parseJSON(raw));
  if(doc.vaults!==undefined)record(doc.vaults);
  return {raw,doc};
}
function validName(name){
  return typeof name==='string'&&name.length>0&&name.length<=80&&name===name.trim()&&
    !/[<>:"/\\|?*\x00-\x1f]/.test(name)&&!/[.]$/.test(name)&&
    !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)&&!name.startsWith('.');
}
async function writable(folder){
  const st=await lstat(folder);
  if(!st.isDirectory())throw Error('目录不可用');
  const probe=path.join(folder,'.cbkm-'+randomUUID()+'.tmp');
  await writeNew(probe,'');await unlink(probe);
}
// 官方 URI 可以打开仓库，尚无登记新仓库的命令。只在明确建库操作后追加一条本地记录。
async function createVault(profile,folder,reuse,isRunning){
  if(await isRunning())return {error:'running'};
  const file=vaultConfig(profile),dir=path.dirname(file);
  await mkdir(dir,{recursive:true});
  const lock=path.join(dir,'.cbkm-create.lock');
  try{await writeNew(lock,'');}catch(e){if(e.code==='EEXIST')return {error:'busy'};throw e;}
  let made=false,registered=false;
  const temp=file+'.'+randomUUID()+'.tmp';
  try{
    const {raw,doc}=await vaultList(profile);
    if(containing(doc,folder))return {error:'nested'};
    if(reuse){
      // 不把桌面、下载目录或含其他文档的文件夹整体变成仓库。
      if(folder===path.parse(folder).root||!(await readdir(folder)).every(n=>n==='.cbkm'||
        /^(ChatGPT|ZCode)-[a-f0-9]{32}\.(canvas|mind\.json)$/.test(n)))return {error:'mixed'};
      if(!((await readdir(folder)).some(n=>/\.(canvas|mind\.json)$/.test(n))))return {error:'empty'};
    }else{
      try{await mkdir(folder);made=true;}
      catch(e){if(e.code==='EEXIST')return {error:'exists'};throw e;}
    }
    await writable(folder);
    const id=randomUUID().replaceAll('-','').slice(0,16);
    doc.vaults??={};
    if(Object.hasOwn(doc.vaults,id))return {error:'busy'};
    doc.vaults[id]={path:folder,ts:Date.now(),open:false};
    const next=JSON.stringify(doc);
    await writeNew(temp,next);
    if(await isRunning())return {error:'running'};
    if(await contents(file)!==raw)return {error:'busy'};
    if(raw===null)await writeNew(file,next);
    else await replaceLocal(temp,file,raw,isRunning);
    registered=true;
    return {id};
  }finally{
    if(made&&!registered)await rmdir(folder).catch(()=>{});
    await unlink(temp).catch(()=>{});
    await unlink(lock).catch(()=>{});
  }
}

async function openCanvas(file,launch,profile) {
  if(!containing((await vaultList(profile)).doc,file))return {error:'vault'};
  const uri='obsidian://open?path='+encodeURIComponent(file)+'&paneType=tab';
  try{await launch(uri);return {opened:true};}
  catch{return {error:'obsidian'};}
}

export function createBoards(config, app, pick=chooseFolder,
  {launch=launchObsidian,profile=process.env.APPDATA,detect=detected,isRunning=running,download=downloadPage}={}) {
  let prefs, queue=Promise.resolve();
  async function readPrefs() {
    if(prefs) return prefs;
    try {
      const data=JSON.parse(await readFile(config,'utf8'));
      if((data.folder!==undefined&&!path.isAbsolute(data.folder))||(data.key!==undefined&&typeof data.key!=='string')||(data.key&&!data.folder)) throw Error('设置损坏');
      return prefs=data;
    } catch(e) {
      if(e.code!=='ENOENT') throw e;
      return prefs={};
    }
  }
  let pendingParent;
  async function info(){
    const p=await readPrefs();
    const result={enabled:false,obsidian:p.obsidian===true};
    if(p.key){
      result.folder=redact(p.folder);
      try{
        await access(p.folder,constants.W_OK);
        if(!(await lstat(p.folder)).isDirectory())throw Error();
        result.enabled=true;result.key=p.key;
      }catch{result.missing=true;}
    }
    if(result.obsidian){
      result.installed=await detect();
      if(result.installed){
        try{
          const {doc}=await vaultList(profile);
          const match=containing(doc,result.enabled?p.folder:null);
          if(match)result.vault=redact(path.basename(match[1].path));
        }catch{result.registryError=true;}
      }
    }
    return result;
  }
  async function persist(next){
    await mkdir(path.dirname(config),{recursive:true});
    await atomic(config,JSON.stringify(next));
    prefs=next;
    return info();
  }
  async function useFolder(old,folder){
    await writable(folder);
    return persist({...old,folder,key:old.folder===folder&&old.key||randomUUID()});
  }
  async function run(req) {
    const old=await readPrefs();
    if(req.type==='info')return info();
    if(req.type==='disable')return persist({...old,key:''});
    if(req.type==='connect'||req.type==='disconnect'){
      pendingParent=null;
      return persist({...old,obsidian:req.type==='connect'});
    }
    if(req.type==='choose'){
      const folder=await pick('选择脑图保存文件夹');
      if(!folder)return info();
      if(!path.isAbsolute(folder))throw Error('请选择绝对路径');
      return useFolder(old,folder);
    }
    if(['download','chooseVault','vaultParent','createVault','registerCurrent','openVault'].includes(req.type)){
      if(!old.obsidian)return {error:'off'};
      if(req.type==='download'){await download();return info();}
      if(!await detect())return {...await info(),notice:'absent'};
      if(req.type==='vaultParent'){
        pendingParent=null;
        const folder=await pick('选择新仓库的上级文件夹');
        if(!folder)return info();
        if(!path.isAbsolute(folder)||!(await lstat(folder)).isDirectory())return {error:'folder'};
        const token=randomUUID();
        pendingParent={folder,token};
        return {...await info(),parent:redact(folder),token};
      }
      if(req.type==='chooseVault'){
        const folder=await pick('选择已在 Obsidian 打开的仓库或其中的子文件夹');
        if(!folder)return info();
        if(!path.isAbsolute(folder)||!containing((await vaultList(profile)).doc,folder))return {error:'unknown'};
        pendingParent=null;
        return useFolder(old,folder);
      }
      if(req.type==='openVault'){
        const match=old.key&&containing((await vaultList(profile)).doc,old.folder);
        if(!match)return {error:'unknown'};
        await launch('obsidian://open?vault='+encodeURIComponent(match[0]));
        return info();
      }
      const reuse=req.type==='registerCurrent';
      if(reuse&&(!old.key||req.key!==old.key))return {error:'folder'};
      if(!reuse){
        if(!pendingParent||req.parentToken!==pendingParent.token)return {error:'parent'};
        if(!validName(req.name))return {error:'name'};
      }
      const folder=reuse?old.folder:path.join(pendingParent.folder,req.name);
      const result=await createVault(profile,folder,reuse,isRunning);
      if(result.error)return result;
      pendingParent=null;
      const ready=await useFolder(old,folder);
      try{await launch('obsidian://open?vault='+result.id);}
      catch{return {...ready,notice:'created'};}
      return ready;
    }
    const p=await readPrefs();
    if(!p.key || p.key!==req.key || typeof req.conv!=='string' || !req.conv ||
       req.conv==='new' || req.conv.length>2048) throw Error('脑图不可用');
    const base=app+'-'+hash(req.conv).slice(0,32),files=paths(p.folder,base);
    await access(p.folder,constants.W_OK);
    if(req.type==='load'&&req.stamp&&req.stamp===await stampOf(files))return {unchanged:true};
    const current=await state(files);
    if(req.type==='openObsidian'){
      if(!p.obsidian)return {error:'off'};
      if(!current.doc)return {error:'missing'};
      return openCanvas(files.file,launch,profile);
    }
    if(req.type==='load'){
      const {rev,data,stamp}=current;
      return {rev,data,stamp,filename:base+'.canvas',legacy:!!data&&current.raw===null,external:!!current.doc&&!current.hasMeta};
    }
    if(req.type!=='save')throw Error('未知操作');
    if(req.rev!==current.rev)return {error:'conflict'};
    return savePair(files,req.data,current);
  }
  // 同一个助手的各窗口共用队列，先核对读入的版本再写入。
  return req=>{
    const job=queue.then(()=>run(req));
    queue=job.catch(()=>{});
    return job;
  };
}

export async function bindBoards(session,match,boards,sessions,token) {
  const call=(s,method,...args)=>s.evaluate('document.getElementById("cbkm-root")?.cbkmBoard?.'+method+'(...'+JSON.stringify(args)+')');
  session.onEvent(async ({method,params})=>{
    if(method!=='Runtime.bindingCalled'||params.name!=='cbkmBoardRequest') return;
    const id=params.payload;
    if(!/^[a-z0-9-]{1,48}$/.test(id)) return;
    try {
      if(!match(await session.evaluate('location.href'))) return;
      const req=await call(session,'take',id);
      if(!token||req?.token!==token) return;
      const result=await boards(req);
      await call(session,'reply',id,result);
      if(['choose','disable','connect','disconnect','chooseVault','registerCurrent','createVault'].includes(req.type)) {
        for(const other of sessions.values()) if(other!==session) call(other,'refresh').catch(()=>{});
      }
    } catch {await call(session,'reply',id,{error:'io'}).catch(()=>{});}
  });
  await session.send('Runtime.addBinding',{name:'cbkmBoardRequest'});
}
