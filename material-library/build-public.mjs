import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { randomUUID } from 'node:crypto';
import { validateLayoutPlan } from '../plugin/blueprint-core.js';
const [cache, out, mode] = process.argv.slice(2);
if (!cache || !out) throw new Error('Usage: node build-public.mjs SNAPSHOT OUTPUT');
const additions=[];
for(const file of ['activity-selection.json','popular-selection.json']){
  additions.push(...JSON.parse(await readFile(new URL(file,import.meta.url),'utf8')));
}
const reserved=new Set(additions.map(rule=>rule[3]));
const extend=mode==='--extend';
if(mode&&!extend)throw Error('Unknown option '+mode);
const rules=extend ? additions : [...JSON.parse(await readFile(new URL('./selection.json',import.meta.url),'utf8')),...additions];
const groups=JSON.parse(await readFile(join(cache,'categories.json'),'utf8')).groups;
const leaves=groups.flatMap(g=>g.childTags);
const {chromium}=await import(process.env.OPSLION_PLAYWRIGHT ? pathToFileURL(resolve(process.env.OPSLION_PLAYWRIGHT)).href : 'playwright');
const browser=await chromium.launch({channel:process.env.OPSLION_BROWSER||'msedge',headless:true});
const context=await browser.newContext({viewport:{width:400,height:770},deviceScaleFactor:1,javaScriptEnabled:false});
const page=await context.newPage();
const allowed=url=>/^https?:\/\/(?:[\w-]+\.)*(?:xiumi\.us|xiumius\.cn|qpic\.cn)\//i.test(url);
await context.route('**/*',route=>allowed(route.request().url())&&['image','font'].includes(route.request().resourceType())?route.continue():route.abort());
for(const sub of ['items','previews'])await mkdir(join(out,sub),{recursive:true});
const labels=['简约','清新','商务','手绘','卡通','复古','科技','国风','几何','渐变','线条','框线','纯色','阴影','圆角'];
const palette=['红色','橙色','黄色','绿色','青色','蓝色','紫色','粉色','黑色','灰色','棕色'];
function classify(row,tag){
  const tags=row.tags.map(t=>t[1]).filter(t=>!t.startsWith('$'));
  const styles=labels.filter(t=>tags.some(s=>s.includes(t))||tag.includes(t));
  if(tag.includes('极简')&&!styles.includes('简约'))styles.unshift('简约');
  const colors=palette.filter(t=>tags.includes(t)||tags.includes(t[0]));
  return {styles,colors};
}
function evaluate(row,tag,group){
  let mods=Array.isArray(row.matrix)?row.matrix:[row.matrix];
  if(row.category!=='paper-cp'||!mods.length||!mods.every(m=>m?._comp)||!row.preview)return null;
  const indices=mods.map((m,i)=>[m,i]).filter(([m])=>group!=='互动'||mods.length===1||
    /"(?:svgAnim|carouselAnimatedArgs)":/.test(JSON.stringify(m))||
    !/SVG互动效果|使用组件|使用功能|SVG图集.{0,20}(?:<|使用)/.test(JSON.stringify(m))).map(([,i])=>i);
  mods=indices.map(i=>mods[i]);if(!mods.length)return null;
  const ts=row.tags.map(t=>t[1]);const raw=JSON.stringify(mods);
  const pics=(raw.match(/"type":"image"/g)||[]).length;
  const texts=(raw.match(/"type":"text"/g)||[]).length;
  const trees=(raw.match(/"tplId":/g)||[]).length;
  if(group==='互动'&&!/"(?:svgAnim|carouselAnimatedArgs)":/.test(raw))return null;
  if(group==='配图'&&!pics)return null;
  if(group==='标题'&&(!texts||texts>12))return null;
  if(group==='正文'&&!texts)return null;
  const specific=ts.filter(t=>/节日|春节|中秋|国庆|圣诞|新年|冬至|儿童节|建党|抗战|二十四节气|清明|端午|双十一|中考|高考|生肖|新春|劳动节|情人节|妇女节|周年|植树节/.test(t)).length;
  const theme=ts.some(t=>/^(简约|极简|通用|基础|纯色|线条)$/.test(t));
  const dated=ts.some(t=>/年终|新年季|工作总结|马年/.test(t));
  const rank=20*(theme?1:0)-specific*32-(dated?20:0)-Math.min(trees,60)*0.12-Math.max(0,mods.length-1)*2;
  return {row,mods,indices,rank,shape:[mods.length,pics,texts,trees,mods[0]._comp.tplId].join('/'),...classify(row,tag)};
}
// Use Chromium's text-node numbering, as used by the native importer.
function scan(modules){
  const slots=[];
  function walk(o,path){
    if(!o||typeof o!=='object')return;
    if(o.type==='text'&&typeof o.text==='string'){
      const el=document.createElement('template');el.innerHTML=o.text;
      const w=document.createTreeWalker(el.content,NodeFilter.SHOW_TEXT);let run=0;
      while(w.nextNode()){
        const original=w.currentNode.nodeValue;
        if(original.trim())slots.push({kind:'text',module:path[0],path,run,original,id:'t:'+JSON.stringify(path)+':'+run});
        run++;
      }
      if(!run)slots.push({kind:'text',module:path[0],path,run:0,original:'',empty:true,id:'t:'+JSON.stringify(path)+':0'});
    }
    if(o.type==='image'){
      const field=['src','url','uri','imageUrl','imageURL'].find(k=>typeof o[k]==='string'&&o[k].trim());
      if(field)slots.push({kind:'image',module:path[0],path,field,original:o[field],id:'i:'+JSON.stringify([...path,field])});
    }
    for(const [k,v] of Object.entries(o))if(k!=='$$hashKey'&&v&&typeof v==='object')walk(v,[...path,Array.isArray(o)?Number(k):k]);
  }
  modules.forEach((m,i)=>walk(m,[i]));return slots;
}
const index=extend ? JSON.parse(await readFile(join(out,'index.json'),'utf8')).filter(row=>row.id.startsWith('T')) : [];
const seen=new Set(index.map(row=>Number(row.id.slice(1))));
try {
  for(const [tag,group,role,pinnedId,visualStyles,previewTime=0.02] of rules){
    if(pinnedId&&seen.has(pinnedId))continue;
    const leaf=leaves.find(t=>t.tag_name===tag);
    const pool=new Map();
    for(const part of ['classic','0']){
      const rows=JSON.parse(gunzipSync(await readFile(join(cache,'pick-'+leaf.tag_id+'-'+part+'.json.gz')))).items;
      for(const row of rows)if(!seen.has(row.id)&&(pinnedId ? row.id===pinnedId : !reserved.has(row.id))){
        const x=evaluate(row,tag,group);if(x)pool.set(row.id,x);
      }
    }
    const sorted=[...pool.values()].sort((a,b)=>b.rank-a.rank||a.row.id-b.row.id);
    const first=sorted[0];if(!first)throw Error('缺少适用模板 '+tag+' '+(pinnedId||''));
    const second=pinnedId ? undefined : sorted.find(x=>x.shape!==first.shape&&x.row.id!==first.row.id);
    for(const x of [first,second].filter(Boolean)){
      const {row,mods,styles,colors}=x,id='T'+row.id;
      seen.add(row.id);
      function initialize(o) {
        if(!o||typeof o!=='object')return;
        if(o._comp&&!o._comp._$uuid)o._comp._$uuid='comp-'+randomUUID().replaceAll('-','').slice(0,16);
        Object.values(o).forEach(initialize);
      }
      mods.forEach(m=>{m._comp.tplId ||= row.atom; initialize(m)});
      const slots=await page.evaluate(scan,mods);
      const blueprint={schema:'opslion-native-blueprint/v1',source:{paperId:'0'},pageStyle:{},modules:mods,slots};
      const plan=validateLayoutPlan({schema:'opslion-native-layout-plan/v1',blueprint,sequence:mods.map((_,i)=>({id:id+'-'+(i+1),source:i,edits:{}}))});
      const file='items/'+id+'.xiumi.json',preview='previews/'+id+'.png';
      await writeFile(join(out,file),JSON.stringify({schema:'xiumi-bridge/v4',mode:'native-layout',title:role,nativeLayout:plan}));
      const css='*{box-sizing:border-box}html,body{margin:0}body{padding:12px;background:white;color:#333;font:16px/1.5 "Microsoft YaHei",sans-serif}p{margin:0}img{max-width:100%}#sample{min-height:18px;overflow:hidden}';
      await page.setContent('<meta charset="utf-8"><base href="https://xiumi.us/"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src https: data:; style-src \'unsafe-inline\'; font-src https:"><style>'+css+'</style><main id="sample">'+row.preview+'</main>',{waitUntil:'domcontentloaded'});
      await page.evaluate(([indices,total,time])=>{
        const root=document.querySelector('#sample');
        if(root.children.length===total)Array.from(root.children).forEach((el,i)=>{if(!indices.includes(i))el.remove()});
        for(const svg of root.querySelectorAll('svg'))if(svg.pauseAnimations){svg.pauseAnimations();svg.setCurrentTime(time)}
      },[x.indices,Array.isArray(row.matrix)?row.matrix.length:1,previewTime]);
      await page.waitForLoadState('networkidle',{timeout:9000}).catch(()=>{});
      const height=await page.locator('#sample').evaluate(el=>Math.min(1000,Math.ceil(el.getBoundingClientRect().height)+24));
      await page.setViewportSize({width:400,height:Math.max(50,height)});
      await page.screenshot({path:join(out,preview),timeout:12000,animations:'disabled'});
      const hint=visualStyles ?? (styles.length?styles:(colors.length?['配色装饰']:['基础排版']));
      index.push({id,group,role,column:'',style:hint,color:colors,text:slots.filter(s=>s.kind==='text').length,
        images:slots.filter(s=>s.kind==='image').length,modules:mods.length,file,preview});
    }
    console.log(role,index.length);
  }
  await writeFile(join(out,'public-index.json'),JSON.stringify(index,null,2));
} finally {await browser.close()}
