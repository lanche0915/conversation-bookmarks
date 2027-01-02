import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const out = '../.build-x6';
await mkdir(out, {recursive:true});
// 只引入图编辑器及所用图形，不注册全局键盘快捷键。样式由面板挂到 Shadow DOM。
const result = await build({
  stdin:{resolveDir:process.cwd(), contents:`
    import {Graph} from '@antv/x6/es/graph';
    import {Config} from '@antv/x6/es/config';
    import {content} from '@antv/x6/es/style/raw';
    import '@antv/x6/es/shape/rect';
    import '@antv/x6/es/shape/edge';
    Config.autoInsertCSS = false;
    export {Graph, content};
  `},
  bundle:true, format:'iife', globalName:'X6', target:'chrome110', minify:true,
  metafile:true, outfile:out+'/x6.js',
});
const licenses = {'@antv/x6':'LICENSE','lodash-es':'LICENSE','dom-align':'LICENSE.md','tslib':'LICENSE.txt'};
const included = new Set(Object.keys(result.metafile.inputs)
  .map(path=>path.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)/)?.[1]).filter(Boolean));
const notices = [];
for(const name of [...included].sort()){
  if(!licenses[name]) throw Error('缺少第三方声明 '+name);
  const read=file=>readFile('node_modules/'+name+'/'+file,'utf8');
  const {version}=JSON.parse(await read('package.json'));
  console.log(name,version);
  notices.push(name+' '+version+'\n'+await read(licenses[name]));
  if(name==='tslib') notices.push(await read('CopyrightNotice.txt'));
}
await writeFile(out+'/X6-LICENSE.txt',notices.join('\n\n'));
