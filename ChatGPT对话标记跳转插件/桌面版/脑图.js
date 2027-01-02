// 注入器将此文件和标记面板封装在同一个闭包中。画布只接收摘录副本。
function setupBoard({ui,h,toolIcon,uid,toast,token,snapshot}) {
  const brain=[
    ['M12 5a3 3 0 0 0-6-.3A4 4 0 0 0 3.6 11a4 4 0 0 0 .6 6.9A4 4 0 0 0 12 18Zm0 0a3 3 0 0 1 6-.3A4 4 0 0 1 20.4 11a4 4 0 0 1-.6 6.9A4 4 0 0 1 12 18Z'],
    ['M6 5q0 3 2.5 3M3.6 11Q7 10 7 14m5-1q-3 0-3 3m9-11q0 3-2.5 3m4.9 3Q17 10 17 14m-5-1q3 0 3 3']
  ];
  const entry=toolIcon('cbkm-brain','整理思绪',brain);
  entry.disabled=true;
  ui.scope.classList.add('cbkm-scope');
  const count=h('span');
  ui.scope.append(count,entry);
  const row=h('div','cbkm-shot-settings'), label=h('label');
  const enable=h('input','cbkm-enable-board'), choose=h('button','cbkm-tool cbkm-board-folder','更改文件夹');
  const status=h('small');
  enable.type='checkbox';
  label.append(enable,'启用整理思绪');
  row.append(label,choose,status);
  ui.prefs.append(row);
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
      const timer=setTimeout(()=>finish({error:'io'}),req.type==='choose'?300000:15000);
      pending.set(id,{req,finish});
      try {window.cbkmBoardRequest(id);} catch {finish({error:'io'});}
    });
  }
  function update() {
    enable.checked=!!info.enabled;
    enable.disabled=choose.disabled=busy||!connected;
    choose.hidden=!info.enabled&&!info.missing;
    entry.disabled=!info.enabled||busy||opening;
    entry.title=info.enabled?'整理思绪':'请在设置中启用整理思绪并选择脑图文件夹';
    status.textContent=!connected?'请使用带画布组件的桌面助手':busy?'正在读取或选择文件夹…':
      info.missing?'脑图文件夹不可用，请重新选择':info.enabled?'脑图保存到 '+info.folder:'启用后选择独立的脑图文件夹';
  }
  async function configure(type) {
    if(!connected||busy) return;
    busy=true; update();
    const result=await request({type});
    busy=false;
    if(!result.error) info=result;
    update();
    if(result.error) status.textContent='无法更改脑图设置，请检查文件夹权限后重试';
    ui.placePanel?.();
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
      const loaded=await request({type:'load',conv,key});
      if(loaded.error) { configure('info'); return toast('无法读取脑图，请检查文件夹或文件内容。原文件已保留。',true); }
      if(!ui.host.isConnected||key!==info.key||ui.host.dataset.conv!==conv) return;
      if(!library) {
        library=loadBoardEngine();
        const sheet=new CSSStyleSheet();
        sheet.replaceSync(library.content);
        ui.shadow.adoptedStyleSheets=[sheet,...ui.shadow.adoptedStyleSheets];
      }
      board=openBoard({
        Graph:library.Graph,ui,h,toolIcon,uid,entry,title,marks,loaded,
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
    render(text,all) { count.textContent=text;entry.hidden=all; },
    refresh:()=>configure('info'),
    prepare:async()=>!opening&&!busy&&(!board||await board.prepare()),
    dispose() {
      board?.dispose();
      for(const job of pending.values()) job.finish({error:'io'});
      delete ui.host.cbkmBoard;
    }
  };
}

function openBoard({Graph,ui,h,toolIcon,uid,entry,title,marks,loaded,save,closed}) {
  const dialog=h('dialog','mind'), head=h('div','mind-head'), work=h('div','mind-work');
  const stage=h('div','mind-stage'), foot=h('div','mind-foot'), controls=h('div','mind-controls');
  const empty=h('div','mind-empty','双击空白处，写下第一个想法');
  const status=h('output'), hint=h('span'), actions=h('div','mind-actions');
  dialog.setAttribute('aria-label','整理思绪');
  dialog.tabIndex=-1;
  const button=(parent,cls,name,fn,path)=>{
    const b=path?toolIcon(cls,name,[[path]]):h('button',cls,name);
    b.onclick=fn; parent.append(b); return b;
  };
  head.append(entry.firstChild.cloneNode(true),h('strong','','整理思绪'),h('span','mind-title',title));
  button(head,'primary mind-add','＋ 新建卡片',()=>edit(null));
  const connect=button(head,'mind-link','连线',()=>setMode(!linking));
  head.append(controls);
  const undo=button(controls,'mind-undo','撤销',()=>travel(past,future),'M9 5l-6 6 6 6M4 11h10a6 6 0 0 1 6 6v2');
  const redo=button(controls,'mind-redo','重做',()=>travel(future,past),'M15 5l6 6-6 6M20 11H10a6 6 0 0 0-6 6v2');
  const revise=button(controls,'mind-revise','编辑',()=>edit(selected));
  const remove=button(controls,'mind-remove danger','删除',()=>erase());
  button(head,'mind-close','关闭脑图',()=>close(),'M6 6l12 12M6 18 18 6');
  work.append(stage,empty);
  foot.append(hint,status,actions);
  const retry=button(actions,'mind-retry','重试保存',()=>flush());
  const discard=button(actions,'danger mind-discard','放弃未保存的更改',()=>close(true));
  retry.hidden=discard.hidden=true;
  button(actions,'mind-minus','缩小',()=>zoomBy(1/1.2),'M5 12h14');
  const zoomLabel=button(actions,'mind-zoom','100%',()=>zoomBy(1/view.zoom));
  button(actions,'mind-plus','放大',()=>zoomBy(1.2),'M5 12h14M12 5v14');
  button(actions,'mind-fit','查看全部',()=>fit());
  const editor=h('div','mind-edit'), box=h('section'), input=h('textarea'), editTitle=h('strong');
  const bar=h('div','mind-actions');
  input.setAttribute('aria-label','卡片内容');
  input.placeholder='写下想法…';
  bar.append(h('span','','仅修改脑图 · Ctrl + Enter 完成'));
  button(bar,'mind-cancel','取消',()=>finish(false));
  button(bar,'primary mind-done','完成',()=>finish(true));
  box.append(editTitle,input,bar);editor.append(box);editor.hidden=true;
  dialog.append(head,work,foot,editor);ui.shadow.append(dialog);
  dialog.showModal();
  const graph=new Graph({container:stage,autoResize:true,async:false,grid:false,
    panning:true, scaling:{min:0.02,max:4}, interacting:{edgeMovable:false,arrowheadMovable:false}});
  const W=268,H=148, gap=44;
  const view=loaded.data?.view||{x:0,y:0,zoom:1};
  const seen=new Set(loaded.data?.seen);
  let cards=loaded.data?.cards||[],links=loaded.data?.links||[],rev=loaded.rev;
  let selected=null,linking=false,drag=null,editing=null,disposed=false;
  let dirty=0,written=0,saving,timer,closing=false,restoring=false;
  const past=[],future=[];
  const idOf=c=>c.id===selected;
  const card=id=>cards.find(c=>c.id===id);
  const clamp=(n,lo,hi)=>Math.min(hi,Math.max(lo,n));
  const center=()=>({x:stage.clientWidth/2,y:stage.clientHeight/2});
  const local=p=>({x:(p.x-view.x)/view.zoom,y:(p.y-view.y)/view.zoom});
  const screen=p=>({x:p.x*view.zoom+view.x,y:p.y*view.zoom+view.y});
  const copy=()=>structuredClone({cards,links});
  function changed() {
    dirty++;status.textContent='保存中…';
    clearTimeout(timer);timer=setTimeout(flush,320);
  }
  async function flush() {
    clearTimeout(timer);
    if(saving) return saving;
    if(written===dirty) return true;
    saving=(async()=>{
      while(!disposed && written<dirty) {
        const seq=dirty;
        const result=await save({...copy(),view:{...view},version:1,seen:[...seen]},rev);
        if(result.error) {
          status.textContent=result.error==='conflict'?'其他窗口已修改，未覆盖文件':result.error==='size'?'脑图超过 32 MB，未保存':'保存失败，请检查文件夹';
          status.className='error'; retry.hidden=discard.hidden=false;
          return false;
        }
        rev=result.rev;written=seq;
      }
      status.className='';status.textContent='已保存到脑图文件夹';retry.hidden=discard.hidden=true;
      return true;
    })().finally(()=>{saving=null;});
    return saving;
  }
  const onHide=()=>{if(document.hidden) flush();};
  document.addEventListener('visibilitychange',onHide);
  function dispose() {
    disposed=true;clearTimeout(timer);
    document.removeEventListener('visibilitychange',onHide);
    ui.skipDialogKey=performance.now()+300;
    graph.dispose();dialog.close();dialog.remove();closed();
  }
  async function close(abandon=false) {
    if(closing) return;
    if(!editor.hidden) {finish(false);return;}
    if(abandon&&!window.confirm('放弃尚未写入脑图文件的更改并关闭？')) return;
    closing=true;dialog.inert=true;
    if(abandon||await flush()) dispose();
    else dialog.inert=false;
    closing=false;
  }

  // 撤销栈只记录脑图编辑，不回退平移和缩放。
  function remember() {
    past.push(copy());if(past.length>60)past.shift();
    future.length=0;
  }
  function travel(from,to) {
    if(!from.length) return;
    to.push(copy());({cards,links}=from.pop());
    draw();changed();
  }
  function erase() {
    if(!selected) return;
    remember();
    cards=cards.filter(c=>!idOf(c));
    links=links.filter(l=>!idOf(l)&&l.a.card!==selected&&l.b.card!==selected);
    draw();changed();
  }
  function edit(id,at=local(center())) {
    const c=card(id);
    if(id&&!c) return;
    setMode(false);
    editing={c,at};
    head.inert=work.inert=foot.inert=true;
    editTitle.textContent=c?'编辑卡片':'新建卡片';
    input.value=c?.text||'';editor.hidden=false;input.focus();
  }
  function finish(ok) {
    const {c,at}=editing;
    if(ok && (!c||input.value!==c.text)) {
      remember();
      const target=c||{id:uid(),number:null,x:at.x-W/2,y:at.y-H/2};
      target.text=input.value;
      if(!c) cards.push(target);
      draw(target.id);changed();
    }
    head.inert=work.inert=foot.inert=false;
    editor.hidden=true;editing=null;dialog.focus();
  }
  function setMode(active) {
    linking=active; connect.setAttribute('aria-pressed',String(active));
    stage.classList.toggle('linking',active);
    hint.textContent=active?'从卡片任意位置拖到另一张卡片 · Esc 结束连线':'拖动卡片或画布 · 双击编辑或新建 · 滚轮缩放';
  }
  function placeView() {
    restoring=true;
    graph.scale(view.zoom,view.zoom);
    graph.translate(view.x,view.y);
    restoring=false;
    zoomLabel.textContent=Math.round(view.zoom*100)+'%';
    stage.style.backgroundPosition=view.x+'px '+view.y+'px';
    positionDots();
  }
  function zoomBy(factor,p=center()) {
    const point=local(p);
    view.zoom=clamp(view.zoom*factor,0.025,3);
    view.x=p.x-point.x*view.zoom;view.y=p.y-point.y*view.zoom;
    placeView();changed();
  }
  function fit() {
    if(!cards.length) return;
    const xs=cards.map(c=>c.x),ys=cards.map(c=>c.y);
    const x=Math.min(...xs),y=Math.min(...ys);
    const w=Math.max(...xs)+W-x,height=Math.max(...ys)+H-y;
    view.zoom=clamp(Math.min((stage.clientWidth-72)/w,(stage.clientHeight-72)/height),0.025,1);
    view.x=center().x-(x+w/2)*view.zoom;view.y=center().y-(y+height/2)*view.zoom;
    placeView();changed();
  }
  graph.on('translate',({tx,ty})=>{
    if(restoring||disposed) return;
    view.x=tx;view.y=ty;positionDots();changed();
    stage.style.backgroundPosition=tx+'px '+ty+'px';
  });
  const pointer=e=>{
    const r=stage.getBoundingClientRect();
    return {x:e.clientX-r.left,y:e.clientY-r.top};
  };
  stage.addEventListener('wheel',e=>{
    e.preventDefault(); e.stopPropagation();
    zoomBy(Math.exp(-clamp(e.deltaY,-140,140)*.002),pointer(e));
  },{passive:false});
  const endpoint=p=>({cell:p.card,anchor:{name:'topLeft',args:{dx:p.x*100+'%',dy:p.y*100+'%'}},connectionPoint:'anchor'});
  function draw(focus=null) {
    selected=null;
    graph.clearCells();
    for(const c of cards) {
      graph.addNode({id:c.id,x:c.x,y:c.y,width:W,height:H,shape:'rect',zIndex:1,
        markup:[{tagName:'rect',selector:'body'},{tagName:'text',selector:'tag'},{tagName:'text',selector:'label'}],
        attrs:{
          body:{fill:'#fff',stroke:'#c7d3da',strokeWidth:1.3,rx:12,ry:12},
          tag:{text:c.number?'标记  '+String(c.number).padStart(2,'0'):'自建卡',
            refX:17,refY:21,textAnchor:'start',textVerticalAnchor:'middle',fontSize:12,fontWeight:600,
            fill:c.number?'#097763':'#775494'},
          label:{textWrap:{text:c.text.slice(0,512).replace(/\s+/g,' ').trim()||'双击写下想法',width:234,height:95,ellipsis:true},
            refX:17,refY:44,textAnchor:'start',textVerticalAnchor:'top',lineHeight:22,fontSize:15,fill:'#1e303c'}
        }});
    }
    for(const l of links) graph.addEdge({id:l.id,source:endpoint(l.a),target:endpoint(l.b),
      zIndex:0,attrs:{line:{stroke:'#738996',strokeWidth:2.2,targetMarker:null}}});
    empty.hidden=!!cards.length;
    select(focus);
  }
  function style(id,on) {
    const cell=graph.getCellById(id);
    if(cell?.isNode()) cell.attr('body/stroke',on?'#008b71':'#c7d3da');
    if(cell?.isEdge()) cell.attr('line/stroke',on?'#008b71':'#738996');
  }
  function select(id) {
    if(selected) style(selected,false);
    selected=id;if(id) style(id,true);
    revise.disabled=!card(id);remove.disabled=!id;
    undo.disabled=!past.length;redo.disabled=!future.length;
    positionDots();
  }
  graph.on('blank:mousedown',()=>select(null));
  graph.on('blank:dblclick',({x,y})=>edit(null,{x,y}));
  graph.on('cell:mousedown',({cell})=>select(cell.id));
  graph.on('node:dblclick',({node})=>edit(node.id));
  graph.on('node:moved',({node})=>{
    const c=card(node.id);if(!c) return;
    remember();Object.assign(c,node.position());select(c.id);changed();
  });

  // 端点按卡片宽高比例存储，移动后仍落在同一位置。
  const dots=['a','b'].map(end=>{
    const dot=h('div','mind-dot');
    dot.dataset.end=end;dot.title='拖动调整端点';work.append(dot);return dot;
  });
  const ghost=h('div','mind-ghost');ghost.hidden=true;work.append(ghost);
  function locate(p) {
    const c=card(p.card);
    return screen({x:c.x+p.x*W,y:c.y+p.y*H});
  }
  function positionDots() {
    const l=links.find(idOf);
    for(const dot of dots) {
      dot.hidden=!l;
      if(!l) continue;
      const p=locate(l[dot.dataset.end]);
      dot.style.left=p.x+'px';dot.style.top=p.y+'px';
    }
  }
  function hit(e) {
    const el=ui.shadow.elementFromPoint(e.clientX,e.clientY)?.closest('.x6-node');
    const c=card(el?.getAttribute('data-cell-id'));
    if(!c) return;
    const p=local(pointer(e));
    return {card:c.id,x:clamp((p.x-c.x)/W,0,1),y:clamp((p.y-c.y)/H,0,1)};
  }
  work.addEventListener('pointerdown',e=>{
    if(e.button!==0||drag) return;
    const end=e.target.dataset.end;
    const link=end?links.find(idOf):null;
    const a=link?link[end==='a'?'b':'a']:linking?hit(e):null;
    if(!a) return;
    e.preventDefault();e.stopPropagation();
    drag={a,link,end,id:e.pointerId};
    work.setPointerCapture(e.pointerId);
  },true);
  work.onpointermove=e=>{
    if(drag?.id!==e.pointerId) return;
    const a=locate(drag.a),p=pointer(e),dx=p.x-a.x,dy=p.y-a.y;
    Object.assign(ghost.style,{left:a.x+'px',top:a.y+'px',width:Math.hypot(dx,dy)+'px',transform:'rotate('+Math.atan2(dy,dx)+'rad)'});
    ghost.hidden=false;
  };
  const cancelLine=()=>{ghost.hidden=true;drag=null;};
  work.onlostpointercapture=work.onpointercancel=cancelLine;
  work.onpointerup=e=>{
    if(drag?.id!==e.pointerId) return;
    const {a,link,end}=drag;
    cancelLine();
    const b=hit(e);
    if(!b||a.card===b.card) return;
    remember();
    const item=link||{id:uid(),a,b};
    if(link) link[end]=b;else links.push(item);
    draw(item.id);changed();
  };
  dialog.oncancel=e=>e.preventDefault();
  dialog.onkeyup=e=>e.stopPropagation();
  dialog.onkeydown=e=>{
    e.stopPropagation();
    if(e.isComposing) return;
    if(e.key==='Escape') {
      e.preventDefault();
      if(editing) finish(false);
      else if(drag||linking) {cancelLine();setMode(false);}
      else close();
      return;
    }
    if(editing) {
      if(e.ctrlKey&&e.key==='Enter') {e.preventDefault();finish(true);}
      return;
    }
    if(e.key==='Delete'||e.key==='Backspace') {e.preventDefault();erase();}
    const key=e.key.toLowerCase();
    if((e.ctrlKey||e.metaKey)&&['z','y'].includes(key)) {
      e.preventDefault();(key==='y'||e.shiftKey?redo:undo).click();
    }
  };

  const fresh=marks.filter(m=>!seen.has(m.id));
  const cols=Math.max(1,Math.min(Math.ceil(Math.sqrt(fresh.length*1.3)),Math.floor((stage.clientWidth+gap)/(W+gap))));
  const top=cards.length?Math.max(...cards.map(c=>c.y))+H+gap:0;
  fresh.forEach((m,i)=>{
    seen.add(m.id);
    cards.push({id:uid(),number:m.number,text:m.text,x:i%cols*(W+gap),y:top+Math.floor(i/cols)*(H+gap)});
  });
  setMode(false);draw();placeView();
  if(!loaded.data||fresh.length) {
    if(cards.length) fit();else changed();
  } else status.textContent='已保存到脑图文件夹';
  dialog.focus();
  return {dispose,prepare:async()=>!editing&&await flush()};
}
