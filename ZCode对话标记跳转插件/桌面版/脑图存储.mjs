import { createHash, randomUUID } from 'node:crypto';
import { access, constants, lstat, mkdir, readFile, rename, unlink } from 'node:fs/promises';
import path from 'node:path';
import { chooseFolder, writeNew } from './截图.mjs';
import { redact } from './保存文档.mjs';

const hash = text => createHash('sha256').update(text).digest('hex');
const limit = 32 * 1024 * 1024;
async function atomic(file, data) {
  const tmp = file+'.'+randomUUID()+'.tmp';
  await writeNew(tmp, data);
  try { await rename(tmp, file); }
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
  for(const c of cards) {
    if(!id(c.id) || ids.has(c.id) || !coord(c.x) || !coord(c.y) || typeof c.text!=='string' ||
       !(c.number===null || Number.isSafeInteger(c.number))) throw Error('卡片无效');
    ids.add(c.id);
  }
  const edges = new Set();
  for(const l of links) {
    if(!id(l.id) || ids.has(l.id) || edges.has(l.id) || !endpoint(l.a) || !endpoint(l.b)) throw Error('连线无效');
    edges.add(l.id);
  }
  return data;
}

export function createBoards(config, app, pick=()=>chooseFolder('选择脑图保存文件夹')) {
  let prefs, queue=Promise.resolve();
  async function readPrefs() {
    if(prefs) return prefs;
    try {
      const data=JSON.parse(await readFile(config,'utf8'));
      if(!path.isAbsolute(data.folder) || typeof data.key!=='string') throw Error('设置损坏');
      return prefs=data;
    } catch(e) {
      if(e.code!=='ENOENT') throw e;
      return prefs={};
    }
  }
  async function info() {
    const p=await readPrefs();
    if(!p.key) return {enabled:false};
    const folder=redact(p.folder);
    try {
      await access(p.folder,constants.W_OK);
      return {enabled:true,folder,key:p.key};
    } catch {return {enabled:false,missing:true,folder};}
  }
  async function run(req) {
    if(req.type==='info') return info();
    if(req.type==='choose'||req.type==='disable') {
      const old=await readPrefs();
      if(req.type==='disable'&&!old.folder) return info();
      const folder=req.type==='choose'?await pick():old.folder;
      if(!folder) return info();
      if(!path.isAbsolute(folder)) throw Error('请选择绝对路径');
      if(req.type==='choose') {
        const probe=path.join(folder,'.cbkm-'+randomUUID()+'.tmp');
        await writeNew(probe,'');
        await unlink(probe);
      }
      const next={folder,key:req.type==='choose'?(old.folder===folder&&old.key||randomUUID()):''};
      await mkdir(path.dirname(config),{recursive:true});
      await atomic(config,JSON.stringify(next));
      prefs=next;
      return info();
    }
    const p=await readPrefs();
    if(!p.key || p.key!==req.key || typeof req.conv!=='string' || !req.conv ||
       req.conv==='new' || req.conv.length>2048) throw Error('脑图不可用');
    const file=path.join(p.folder,app+'-'+hash(req.conv).slice(0,32)+'.mind.json');
    await access(p.folder,constants.W_OK);
    let raw=null;
    try {
      const meta=await lstat(file);
      if(!meta.isFile()||meta.size>limit) throw Error('脑图文件无效');
      raw=await readFile(file,'utf8');
    } catch(e) { if(e.code!=='ENOENT') throw e; }
    const rev=raw===null?'':hash(raw);
    if(req.type==='load') return {rev,data:raw===null?null:validate(JSON.parse(raw))};
    if(req.type!=='save') throw Error('未知操作');
    if(req.rev!==rev) return {error:'conflict'};
    const next=JSON.stringify(validate(req.data));
    if(Buffer.byteLength(next)>limit) return {error:'size'};
    await atomic(file,next);
    return {rev:hash(next)};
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
      if(req.type==='choose'||req.type==='disable') {
        for(const other of sessions.values()) if(other!==session) call(other,'refresh').catch(()=>{});
      }
    } catch {await call(session,'reply',id,{error:'io'}).catch(()=>{});}
  });
  await session.send('Runtime.addBinding',{name:'cbkmBoardRequest'});
}
