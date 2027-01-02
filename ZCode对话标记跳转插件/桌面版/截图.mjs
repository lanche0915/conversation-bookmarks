// 通过系统 IFileOpenDialog 选目录。路径只在桌面助手中保存，页面只能发起选择。
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {readFile,rename,mkdir,rmdir,unlink,open,stat,lstat,access,copyFile,constants} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import {WINDOWS_UI, redact} from './保存文档.mjs';

export const folderDialog = `
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
${WINDOWS_UI}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FolderPicker {
  [ComImport, Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7")] class OpenDialog {}
  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface Item {
    void Bind(); void Parent();
    void GetDisplayName(uint format, out IntPtr result);
  }
  [ComImport, Guid("42F85136-DB7E-439C-85F1-E4075D135FC8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface Dialog {
    [PreserveSig] int Show(IntPtr owner);
    void Types(); void SetIndex(); void GetIndex(); void Advise(); void Unadvise();
    void SetOptions(uint flags); void GetOptions(out uint flags);
    void DefaultFolder(); void Folder(); void GetFolder(); void Selection(); void FileName(); void GetName();
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string title);
    void Label(); void NameLabel(); void GetResult(out Item item);
  }
  public static string Choose(IntPtr owner) {
    var d=(Dialog)new OpenDialog();
    try {
      uint flags; d.GetOptions(out flags);
      d.SetOptions(flags | 0x20u | 0x40u | 0x800u | 0x2000000u);
      d.SetTitle("选择截图保存文件夹");
      int hr=d.Show(owner);
      if(hr==unchecked((int)0x800704C7))return "";
      Marshal.ThrowExceptionForHR(hr);
      Item item; d.GetResult(out item);
      IntPtr p; item.GetDisplayName(0x80058000u,out p);
      try {return Marshal.PtrToStringUni(p);}
      finally { Marshal.FreeCoTaskMem(p); Marshal.ReleaseComObject(item); }
    } finally { Marshal.ReleaseComObject(d); }
  }
}
'@
$owner=New-Object Windows.Forms.Form
$owner.TopMost=$true
$owner.ShowInTaskbar=$false
try { [Console]::Write([FolderPicker]::Choose($owner.Handle)) }
finally { $owner.Dispose() }
`;
export async function chooseFolder(title='选择截图保存文件夹') {
  const {stdout}=await promisify(execFile)('powershell.exe',
    ['-NoProfile','-NonInteractive','-STA','-EncodedCommand',Buffer.from(folderDialog.replace('选择截图保存文件夹',title),'utf16le').toString('base64')],
    {windowsHide:true});
  return stdout;
}

const guid='[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}';
const shotPattern = new RegExp('^('+guid+')/(CBKM-'+guid+'[.]png)$');
async function writable(dir) {
  if(!path.isAbsolute(dir)||!(await stat(dir)).isDirectory()) throw Error('截图目录不可用');
  await access(dir,constants.W_OK);
}
export async function writeNew(file,bytes) {
  const handle=await open(file,'wx');
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
      if((await handle.stat()).size!==Buffer.byteLength(bytes))throw Error('文件写入不完整');
    } finally {await handle.close();}
  } catch(e) {await unlink(file).catch(()=>{});throw e;}
}

// 部分 Windows 加密目录即使同目录也返回 EXDEV。保留旧内容直到新文件刷盘并校验完毕。
export async function replaceLocal(source,target,expected,isRunning){
  try{return await rename(source,target);}
  catch(e){
    if(e.code!=='EXDEV'||process.platform!=='win32'||path.dirname(source)!==path.dirname(target))throw e;
  }
  async function current(){
    try{
      const file=await lstat(target);
      if(!file.isFile()||file.size>32*1024*1024)throw Error('文件无效');
      return await readFile(target,'utf8');
    }catch(e){if(e.code==='ENOENT')return null;throw e;}
  }
  const next=await readFile(source),old=await current();
  if(expected!==undefined&&expected!==old)throw Error('文件已变化');
  if(old===null)await writeNew(target,next);
  else{
    const backup=source+'.bak';
    await writeNew(backup,old);
    let keep=false;
    try{
      if(isRunning&&await isRunning())throw Error('请退出 Obsidian');
      if(await current()!==old)throw Error('文件已变化');
      const handle=await open(target,'r+');
      async function commit(bytes){
        let offset=0;
        while(offset<bytes.length){
          const {bytesWritten}=await handle.write(bytes,offset,bytes.length-offset,offset);
          if(!bytesWritten)throw Error('文件写入不完整');
          offset+=bytesWritten;
        }
        await handle.truncate(bytes.length);
        await handle.sync();
        if(!(await readFile(target)).equals(bytes))throw Error('文件校验失败');
      }
      try{await commit(next);}
      catch(e){
        keep=true;
        await commit(Buffer.from(old));
        keep=false;
        throw e;
      }finally{await handle.close();}
    }finally{if(!keep)await unlink(backup).catch(()=>{});}
  }
  await unlink(source).catch(()=>{});
}

// 更换目录或停用后，旧图仍通过各自的目录编号定位。
export function createShots(config,choose=chooseFolder) {
  let state={dirs:{},active:null},busy=false;
  const ready=readFile(config,'utf8').then(raw=>{
    const data=JSON.parse(raw);
    if(!data?.dirs||typeof data.dirs!=='object'||Array.isArray(data.dirs))throw Error('截图设置损坏');
    state=data;
  },e=>{if(e.code!=='ENOENT')throw e;}).catch(()=>{state=null;});
  async function info() {
    await ready;
    if(!state)return {error:true};
    const dir=state.dirs[state.active];
    if(!dir)return {enabled:false};
    try {await writable(dir);return {enabled:true,folder:redact(dir),key:state.active};}
    catch {return {enabled:false,missing:true,folder:redact(dir)};}
  }
  async function configure(enable) {
    await ready;
    if(!state||busy)throw Error('无法更改截图设置');
    busy=true;
    try {
      const next=structuredClone(state);
      next.active=null;
      if(enable) {
        const dir=await choose();
        if(!dir)return 'cancel';
        await writable(dir);
        const probe=path.join(dir,'.cbkm-'+randomUUID()+'.tmp');
        await writeNew(probe,Buffer.alloc(0));
        await unlink(probe);
        next.active=Object.keys(next.dirs).find(k=>next.dirs[k]===dir)||randomUUID();
        next.dirs[next.active]=dir;
      }
      await mkdir(path.dirname(config),{recursive:true});
      const tmp=config+'.'+randomUUID()+'.tmp';
      await writeNew(tmp,JSON.stringify(next));
      try {await replaceLocal(tmp,config);}catch(e){await unlink(tmp).catch(()=>{});throw e;}
      state=next;
      return 'saved';
    } finally {busy=false;}
  }
  async function capture(session,request) {
    const {key,x,y,width,height}=request;
    await ready;
    if(!key||state?.active!==key||busy)throw Error('请先启用截图');
    const dir=state.dirs[key];
    await writable(dir);
    const {cssVisualViewport:v}=await session.send('Page.getLayoutMetrics');
    if(!v||![x,y,width,height].every(Number.isSafeInteger)||x<0||y<0||width<5||height<5||
      width+x>v.clientWidth+1||height+y>v.clientHeight+1)throw Error('截图超出可见区域');
    const clip={x:v.pageX+x,y:v.pageY+y,width,height,scale:1};
    const {data}=await session.send('Page.captureScreenshot',{format:'png',fromSurface:true,captureBeyondViewport:false,clip});
    const png=Buffer.from(data,'base64');
    if(png.length<60||png.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||
      png.subarray(-8,-4).toString()!=='IEND'||state.active!==key)throw Error('截图未完成');
    const name='CBKM-'+randomUUID()+'.png',file=path.join(dir,name);
    await writeNew(file,png);
    return {ref:key+'/'+name,discard:()=>unlink(file).catch(()=>{})};
  }
  async function resolveShot(ref) {
    await ready;
    const match=typeof ref==='string' && shotPattern.exec(ref);
    const dir=match && state?.dirs[match[1]];
    if(!dir || !path.isAbsolute(dir)) throw Error('截图目录未登记');
    const file=path.join(dir,match[2]);
    const meta=await lstat(file);
    if(!meta.isFile()||meta.isSymbolicLink())throw Error('截图文件无效');
    return {file,name:match[2],meta};
  }
  async function image(ref,md) {
    let file;
    try {({file}=await resolveShot(ref));}
    catch {return '（截图文件已移动或删除）';}
    const rel=path.relative(path.dirname(md),file);
    const href=path.isAbsolute(rel)||rel!==redact(rel)
      ? pathToFileURL(file).href
      : rel.split(path.sep).map(encodeURIComponent).join('/');
    return '![我的截图]('+href.replaceAll('(','%28').replaceAll(')','%29')+')';
  }
  async function preview(ref) {
    const {file,meta}=await resolveShot(ref);
    if(meta.size>64*1024*1024)throw Error('图片过大');
    const bytes=await readFile(file);
    if(bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a')throw Error('不是 PNG');
    return bytes.toString('base64');
  }

  // 先移除用户确认的原图。标记落盘失败或退出时放弃编辑，均可原位恢复。
  const undoDir=path.join(path.dirname(config),'pending-'+randomUUID());
  const undo=new Map();
  let removing=null;
  async function finish(files,restore) {
    let failure;
    for(const [ref,{file,temp}] of files) {
      try {
        if(restore)await copyFile(temp,file,constants.COPYFILE_EXCL);
        await unlink(temp);
        files.delete(ref);
      } catch(e) {failure=e;} // 某个磁盘离线时仍继续处理其他目录。
    }
    await rmdir(undoDir).catch(()=>{});
    if(failure)throw failure;
  }
  async function remove(refs,commit) {
    const moved=new Map();
    let missing=0;
    try {
      for(const ref of new Set(refs)) {
        let entry;
        try {entry=await resolveShot(ref);}
        catch(e) {
          if(e.code!=='ENOENT')throw e;
          // 目录本身不可用（如移动硬盘离线）时，保留标记供重试。
          const key=shotPattern.exec(ref)[1];
          if(!(await stat(state.dirs[key])).isDirectory())throw e;
          missing++;
          continue;
        }
        const {file,name,meta}=entry;
        await mkdir(undoDir,{recursive:true});
        const temp=path.join(undoDir,ref.slice(0,36)+'_'+name);
        await copyFile(file,temp,constants.COPYFILE_EXCL);
        try {
          const header=Buffer.alloc(8);
          const handle=await open(temp,'r');
          try {await handle.read(header,0,8,0);} finally {await handle.close();}
          if(header.toString('hex')!=='89504e470d0a1a0a')throw Error('原图已被替换');
          const now=await lstat(file);
          if(now.ino!==meta.ino||now.size!==meta.size||now.mtimeMs!==meta.mtimeMs)throw Error('原图已更改');
          await unlink(file);
        } catch(e) {await unlink(temp).catch(()=>{});throw e;}
        moved.set(ref,{file,temp});
      }
      const result=await commit();
      if(!result?.ok)throw Error('标记未能保存');
      const keep=new Set(result.undo);
      for(const [ref,record] of moved)if(keep.has(ref)) {
        undo.set(ref,record);
        moved.delete(ref);
      }
    } catch(e) {
      await finish(moved,true);
      throw e;
    }
    await finish(moved,false);
    return {missing};
  }
  function erase(refs,commit) {
    if(removing)throw Error('正在处理截图');
    removing=remove(refs,commit).finally(()=>{removing=null;});
    return removing;
  }
  async function settle(discard) {
    await removing?.catch(()=>{});
    await finish(undo,discard);
  }
  return {info,configure,capture,image,preview,erase,settle};
}

export async function bindShots(session,match,shots,sessions,imageKey) {
  const api='document.getElementById("cbkm-root")?.cbkmShots';
  const call=(s,method,...args)=>s.evaluate(api+'?.'+method+'(...'+JSON.stringify(args)+')');
  const sync=async(s,status,id)=>call(s,'sync',await shots.info(),status,id).catch(()=>{});
  let pending=false;
  session.onEvent(async ({method,params})=>{
    if(method!=='Runtime.bindingCalled'||params.name!=='cbkmScreenshot'||!/^[a-z0-9-]{1,48}$/.test(params.payload))return;
    const id=params.payload;
    try {
      if(!match(await session.evaluate('location.href')))return;
      if(id==='read')return await sync(session,'read',id);
      if(id.startsWith('view-')) {
        const request=await call(session,'previewRef',id);
        if(!imageKey || request?.token!==imageKey)return;
        const ref=request.ref;
        const png=await shots.preview(ref).catch(()=>null);
        return await call(session,'show',id,png);
      }
      if(id.startsWith('erase-')) {
        let result;
        try {
          const request=await call(session,'deleting',id);
          if(!imageKey || request?.token!==imageKey)return;
          const refs=request.refs;
          if(!Array.isArray(refs)||!refs.length)return;
          result=await shots.erase(refs,()=>call(session,'confirm',id));
        } catch {result={error:true};}
        return await call(session,'removed',id,result);
      }
      if(pending)return await sync(session,'busy',id);
      pending=true;
      try {
        const req=await call(session,'take',id);
        if(!req)return;
        if(req.type==='capture') {
          const image=await shots.capture(session,req);
          // 明确拒收才撤回本次新建的文件。断线时保留已写入的用户截图。
          const accepted=await call(session,'commit',id,image.ref);
          if(accepted===false)await image.discard();
        } else if(req.type==='choose'||req.type==='disable') {
          const result=await shots.configure(req.type==='choose');
          await Promise.all([...sessions.values()].map(s=>sync(s,s===session?result:'read',id)));
        }
      } finally {pending=false;}
    } catch {await sync(session,'error',id);}
  });
  await session.send('Runtime.addBinding',{name:'cbkmScreenshot'});
}
