// 两款桌面助手共用同一组鼠标操作。在独立浏览器配置里运行。
import assert from 'node:assert/strict';
import {sleep} from './检验基础.mjs';

export async function testLauncher(page, key) {
  const host = 'document.getElementById("cbkm-root")';
  const ball = host+'.shadowRoot.querySelector(".cbkm-launcher")';
  const panel = host+'.shadowRoot.querySelector(".cbkm-panel")';
  const open = host+'.dataset.panel==="open"';
  const ready = host+'?.dataset.panel==="closed"';
  const opacity = 'Number(getComputedStyle('+ball+').opacity)';
  const rect = (el=ball)=>page.ev(el+'.getBoundingClientRect().toJSON()');
  const point = async()=>{const r=await rect(); return [r.x+r.width/2,r.y+r.height/2]};
  const drag = async(x,y)=>{
    const [u,v]=await point();
    await page.mouse('mouseMoved',u,v);
    await page.mouse('mousePressed',u,v,{button:'left',buttons:1,clickCount:1});
    for (const t of [0.3,0.7,1]) await page.mouse('mouseMoved',u+(x-u)*t,v+(y-v)*t,{button:'left',buttons:1});
    await page.mouse('mouseReleased',x,y,{button:'left',buttons:0,clickCount:1});
  };
  const checkBounds = async()=>{
    await sleep(100);
    const [w,h]=await page.ev('[document.documentElement.clientWidth,document.documentElement.clientHeight]');
    const b=await rect(), p=await rect(panel);
    assert.ok(b.x>=0 && b.y>=0 && b.right<=w && b.bottom<=h);
    assert.ok(p.width && p.x>=0 && p.y>=0 && p.right<=w && p.bottom<=h);
    assert.ok(p.left>=b.right || p.right<=b.left || p.top>=b.bottom || p.bottom<=b.top);
  };
  await page.wait(ready);
  const original=await point();
  await drag(263,174);
  assert.deepEqual(await point(),[263,174]);
  assert.ok(!await page.ev(open),'拖动不能误开面板');
  await page.click(...await point());
  await checkBounds();
  await drag(-20,-12);
  await checkBounds();
  assert.ok((await rect()).x===8 && (await rect()).y===8);
  await drag(1800,1400);
  await checkBounds();
  await drag(413,272);
  await page.click(...await point());
  assert.ok(!await page.ev(open));
  await page.reload();
  await page.wait(ready);
  assert.deepEqual(await point(),[413,272]);
  await page.session.send('Emulation.setDeviceMetricsOverride',{width:470,height:650,deviceScaleFactor:1,mobile:false});
  await sleep(150);
  await page.click(...await point());
  await checkBounds();
  await drag(...await page.ev('[document.documentElement.clientWidth/2,document.documentElement.clientHeight/2]'));
  await checkBounds();
  await page.click(...await point());
  const ratio = ((await point())[0]-30)/(await page.ev('document.documentElement.clientWidth')-60);
  assert.ok(Math.abs(ratio-0.5)<0.003);
  await page.session.send('Emulation.clearDeviceMetricsOverride');
  await sleep(150);
  const expected = 30 + ratio*(await page.ev('document.documentElement.clientWidth')-60);
  assert.ok(Math.abs((await point())[0]-expected)<=1);
  assert.ok(await page.ev('!!localStorage.getItem('+JSON.stringify(key+'.launcher')+')'));
  console.log('通过 自由拖动、单击区分、打开时拖动、四边限制、重载和缩放');
  if (process.argv.includes('--idle')) {
    await page.mouse('mouseMoved',10,10);
    const start=Date.now();
    await sleep(59000);
    assert.equal(await page.ev(opacity),1);
    await page.wait(opacity+'<=0.31',5000);
    assert.ok(await page.ev(opacity)>=0.29);
    console.log('通过 空闲约 '+Math.round((Date.now()-start)/1000)+' 秒后不透明度为 30%');
    await page.mouse('mouseMoved',...await point());
    await page.wait(opacity+'===1',1200);
    await page.click(...await point());
    assert.ok(await page.ev(open));
    await page.mouse('mouseMoved',10,10);
    await page.ev(ball+'.dataset.idle="true"');
    await sleep(800);
    assert.equal(await page.ev(opacity),1);
    await page.click(...await point());
    console.log('通过 移入恢复、打开面板后保持清晰');
  }
  await drag(...original);
  await page.mouse('mouseMoved',8,8);
  await page.ev('localStorage.removeItem('+JSON.stringify(key+'.launcher')+')');
  await page.reload();
  await page.wait(ready);
  assert.deepEqual(await point(),original);
}
