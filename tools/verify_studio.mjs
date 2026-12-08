/** Exercise the production extension against a local, read-only cache of the official studio. */
import {readFile,writeFile,mkdir,mkdtemp} from 'node:fs/promises';
import {resolve,join,dirname,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import assert from 'node:assert/strict';

const renderOnly = process.argv.includes("--render-only");
const [cache,blankFile,extension,packetFile,out,metaFile] = process.argv.slice(2).filter(x => x !== "--render-only");
if (!out) throw Error('Usage: node verify_studio.mjs studio-cache blank-model.json plugin article.xiumi.json evidence-dir [document.meta.json]');
const {chromium}=await import(process.env.OPSLION_PLAYWRIGHT ? pathToFileURL(process.env.OPSLION_PLAYWRIGHT).href : 'playwright');
const packet=JSON.parse(await readFile(packetFile,'utf8'));
const meta=metaFile && JSON.parse(await readFile(metaFile,'utf8'));
const plan=packet.nativeLayout, bp=plan.blueprint;
const catalog=JSON.parse(await readFile(join(cache,'studio-static/map.json'),'utf8'));
const localFiles=new Map(catalog.filter(x=>x.file).map(x=>[new URL(x.url).pathname,x.file]));
const blank=JSON.parse(await readFile(blankFile,'utf8'));
const models=new Map([['8877001',blank]]);
const images=new Map(), storage=new Map();
function assets(v) {
  if (typeof v==='string' && /^data:image\/[\w+]+;base64,/.test(v) && !images.has(v)) {
    const i=v.indexOf(','),type=v.slice(5,v.indexOf(';')),body=Buffer.from(v.slice(i+1),'base64');
    const key='/opslion-local-review/'+createHash('sha256').update(body).digest('hex').slice(0,24)+'.'+type.split('/')[1];
    images.set(v,'https://img.xiumi.us'+key);storage.set(key,{contentType:type,body});
  } else if(typeof v==='string' && v.includes('url(')){
    for(const m of v.matchAll(/url\(\s*["']?(data:image\/[\w+.-]+;base64,[\w+/=\s]+)/gi))assets(m[1]);
  } else if (v && typeof v==='object') Object.values(v).forEach(assets);
}
assets(plan);
const mediaFolder=process.env.OPSLION_STUDIO_MEDIA_CACHE;
const originalMedia=mediaFolder ? JSON.parse(await readFile(join(mediaFolder,'urls.json'),'utf8')) : {};

await mkdir(out,{recursive:true});
const ctx=await chromium.launchPersistentContext(await mkdtemp(join(tmpdir(),'opslion-studio-')),{
  channel:process.env.OPSLION_BROWSER_CHANNEL||'msedge',headless:true,viewport:{width:1480,height:980},
  args:['--disable-background-networking','--disable-extensions-except='+resolve(extension),'--load-extension='+resolve(extension)]});
try {
  const worker=ctx.serviceWorkers()[0]||await ctx.waitForEvent('serviceworker');
  const ui=await ctx.newPage();await ui.goto(new URL('popup.html',worker.url()).href);
  const studioHtml=await readFile(join(cache,'studio.html'));
  await ctx.route(/^https?:\/\//,async rt=>{
    const req=rt.request(), url=new URL(req.url()),path=url.pathname;
    if(req.method()!=='GET')return rt.abort();
    const media=originalMedia[url.href];
    if(media)return rt.fulfill({contentType:media.mime,body:await readFile(join(mediaFolder,media.file)),headers:{'Access-Control-Allow-Origin':'*'}});
    if(url.host==='xiumi.us' && path==='/studio/v5')return rt.fulfill({contentType:'text/html; charset=utf-8',body:studioHtml});
    const id=path.match(/^\/api\/shows\/(887700[12])(\/tags)?$/);
    if(id)return rt.fulfill({json:id[2]?{data:{tags:[]}}:{data:{show_id:Number(id[1]),type_text:'paper',title:'',right_access_privilege:0,show_data_url:'https://xiumi.us/__offline__/'+id[1]+'.json',tags:[]}}});
    const model=path.match(/^\/__offline__\/(\d+)\.json$/);
    if(model&&models.has(model[1]))return rt.fulfill({json:models.get(model[1])});
    if(storage.has(path))return rt.fulfill({...storage.get(path),headers:{'Access-Control-Allow-Origin':'*'}});
    if(localFiles.has(path))return rt.fulfill({contentType:path.endsWith('.css')?'text/css':'application/javascript',
      body:await readFile(join(cache,'studio-static',localFiles.get(path))),headers:{'Access-Control-Allow-Origin':'*'}});
    return rt.abort();
  });
  async function open(id){
    const page=await ctx.newPage();
    await page.goto('https://xiumi.us/studio/v5#/paper/for/'+id+'/cube/0',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.angular?.element(document.body)?.injector()?.get('tnScrolledPageManager')?.getActivePage()?.find('.tn-page-inst')?.find('.tn-comp-slot')?.cellInst()?.cellArray);
    return page;
  }
  const page=await open('8877001');
  await page.evaluate(entries=>{
    const map=new Map(entries);
    window.angular.element(document.body).injector().get('wxArticleTransfer').fetchBase64ImgsToStorage=async batch=>Object.fromEntries(batch.map(src=>{
      if(!map.has(src))throw Error('Unregistered local image');return [src,map.get(src)];
    }));
  },[...images]);
  await ui.locator('#file').setInputFiles(packetFile);
  await ui.waitForFunction(()=>!!document.querySelector('#import')&&!document.querySelector('#import').disabled);
  await page.bringToFront();
  await ui.evaluate(async()=>{const [t]=await chrome.tabs.query({url:'https://xiumi.us/*'});await chrome.tabs.update(t.id,{active:true});document.querySelector('#import').click();});
  await ui.waitForFunction(()=>document.querySelector('#importProgress')?.value===100||document.querySelector('#status')?.classList.contains('error'),null,{timeout:45000});
  const job=await ui.locator('#status').innerText();assert.match(job,/导入完成/);

  function referenceEdges(roots){
    const byId=new Map(), refs=[];
    function walk(v,path){
      if(!v || typeof v!=='object')return;
      if(v._comp?._$uuid)byId.set(v._comp._$uuid,JSON.stringify(path));
      if(typeof v.refCompId==='string')refs.push([path.join('.')+'.refCompId',v.refCompId]);
      const links=Array.isArray(v.link)?v.link:[v.link];
      for(const l of links){
        const url=typeof l==='string'?l:l?.href;
        const turn=url?.match(/^xiumish:\/\/turn\.opera\/cubes\/[^/]+\/pages\/uuid\/([\w.-]+)/i);
        if(turn)refs.push([path.join('.')+'.link',turn[1]]);
        if(l?.targets && /^xiumish:\/\/action\.opera\//i.test(url))for(const k of Object.keys(l.targets))refs.push([path.join('.')+'.targets',k]);
      }
      Object.entries(v).forEach(([k,c])=>walk(c,[...path,Array.isArray(v)?Number(k):k]));
    }
    walk(roots,[]);
    return refs.map(([from,id])=>{assert.ok(byId.has(id),'Unresolved native reference '+from);return [from,byId.get(id)];}).sort();
  }
  async function adapter(id,action){
    return ui.evaluate(async({id,action})=>{
      const t=(await chrome.tabs.query({url:'https://xiumi.us/*'})).find(t=>t.url.includes('/for/'+id));
      return (await import('./blueprint-client.js')).callBlueprint(t.id,{},action);
    },{id,action});
  }
  const captured=(await adapter('8877001','capture')).blueprint;
  const diagnostics=renderOnly ? null : await adapter('8877001','diagnose');
  if(bp.pageStyle.backgroundImage?.includes('data:image/')){
    assert.ok(captured.pageStyle.backgroundImage.includes('/opslion-local-review/'));
    assert.ok(!captured.pageStyle.backgroundImage.includes('data:image/'));
  }
  const checkedEdges=referenceEdges(captured.modules);
  if(plan.sequence.every((e,i)=>e.source===i))assert.deepEqual(checkedEdges,referenceEdges(bp.modules));
  assert.equal(captured.modules.length,plan.sequence.length);
  function signature(blueprint){
    return blueprint.slots.map(s=>[JSON.stringify(s.path),s.run??s.field,s.kind==='image'?(images.get(s.original)||s.original).replace(/^https?:/,''):s.original]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  }
  if(plan.sequence.every((e,i)=>e.source===i&&!Object.keys(e.edits).length))assert.deepEqual(signature(captured),signature(bp));
  if(diagnostics)await writeFile(join(out,'editor-nodes.json'),JSON.stringify(diagnostics));
  const header=await page.evaluate(()=>{
    const model=angular.element(document.body).injector().get('tower').require('showDataManager').export();
    return {title:model.title,author:model.wx_author||'',summary:model.desc||''};
  });
  if(packet.article?.title)assert.equal(header.title,packet.article.title);
  assert.equal(header.author,packet.article?.author||blank.wx_author||'');
  if(packet.article?.summary)assert.equal(header.summary,packet.article.summary);

  const views=[];
  await page.locator('button.op-btn.preview:visible').click();
  const host='.tn-page-container.tn-editing-mode-preview.active';
  const paper=page.locator(host+' .tn-page-inst').first();await paper.waitFor();
  for(const w of [320,375,414]){
    await page.evaluate(({host,w})=>{
      const h=document.querySelector(host),p=h.querySelector('.tn-page-inst');
      h.style.setProperty('width',w+32+'px','important');h.style.setProperty('max-width','none','important');
      for(const key of ['width','min-width','max-width'])p.style.setProperty(key,w+'px','important');
    },{host,w});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    await paper.locator('img').evaluateAll(els=>Promise.all(els.map(e=>e.decode().catch(()=>false))));
    const view=await paper.evaluate(n=>{
      const r=n.getBoundingClientRect(),tops=[...n.querySelectorAll('.tn-comp-slot > .tn-group-box-wrapper > .tn-comp-top-level')];
      const height=Math.ceil(tops.at(-1).getBoundingClientRect().bottom-r.top);
      const overflow=[];
      for(const p of n.querySelectorAll('.tn-cell-text')){
        const walk=document.createTreeWalker(p,NodeFilter.SHOW_TEXT);
        while(walk.nextNode()){
          if(!walk.currentNode.textContent.trim())continue;
          const range=document.createRange();range.selectNodeContents(walk.currentNode);
          if([...range.getClientRects()].some(b=>b.width>0&&(b.left<r.left-1||b.right>r.right+1)))overflow.push(walk.currentNode.textContent.slice(0,45));
        }
      }
      return {articleWidth:r.width,height,clip:{x:r.left+scrollX,y:r.top+scrollY,width:r.width,height},
        overflow,failedImages:[...n.querySelectorAll('img')].filter(e=>!e.naturalWidth).length,
        failedImageSources:[...new Set([...n.querySelectorAll('img')].filter(e=>!e.naturalWidth).map(e=>e.src.startsWith('data:')?'embedded':e.src))]};
    });
    assert.equal(Math.round(view.articleWidth),w);
    // Playwright clips requests to the document viewport; make the canvas taller than the article.
    await page.setViewportSize({width:1480,height:Math.max(1100,Math.ceil(view.height)+1000)});
    await page.evaluate(()=>{window.scrollTo(0,0);for(const el of document.querySelectorAll('.tn-page-container,.tn-page-inst'))for(let p=el;p;p=p.parentElement)if(p.scrollTop)p.scrollTop=0;});
    await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
    const clip=await paper.evaluate(n=>{
      const b=n.getBoundingClientRect(),last=[...n.querySelectorAll('.tn-comp-slot > .tn-group-box-wrapper > .tn-comp-top-level')].at(-1).getBoundingClientRect();
      return {x:Math.round(b.left+scrollX),y:Math.floor(b.top+scrollY),width:Math.round(b.width),height:Math.ceil(last.bottom+scrollY)-Math.floor(b.top+scrollY)};
    });
    if(renderOnly){
      const geometry=await paper.evaluate(root=>{
        const base=root.getBoundingClientRect();
        const rect=r=>[r.x-base.x,r.y-base.y,r.width,r.height];
        return [...root.querySelectorAll('.tn-comp-inst,.tn-cell-inst')].map(el=>{
          const lines=[];
          if(el.matches('.tn-cell-text')){
            const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
            while(walker.nextNode()){
              const range=document.createRange();range.selectNodeContents(walker.currentNode);
              lines.push(...[...range.getClientRects()].filter(r=>r.width&&r.height).map(rect));
            }
          }
          return [rect(el.getBoundingClientRect()),lines];
        });
      });
      view.geometryObjects=geometry.length;
      view.geometrySha256=createHash('sha256').update(JSON.stringify(geometry)).digest('hex');
    }
    const shot=await page.screenshot({path:join(out,'studio-'+w+'.png'),clip,animations:'disabled'});
    assert.equal(shot.readUInt32BE(16),w);assert.equal(shot.readUInt32BE(20),clip.height);
    view.height=clip.height;
    if(meta) {
      const geometry=await paper.evaluate((root,nodes)=>{
        const $=window.jQuery, base=root.getBoundingClientRect();
        const tree=$(root).find('.tn-comp-slot').cellInst()?.cellArray;
        const seen=new Map();
        for(const el of root.querySelectorAll('.tn-comp-inst,.tn-cell-inst')){
          const node=el.classList.contains('tn-comp-inst')?$(el).compInst()?.comp:$(el).cellInst()?.cell;
          if(!node || !el.getClientRects().length)continue;
          if(!seen.has(node))seen.set(node,[]);seen.get(node).push(el);
        }
        const rect=r=>({x:r.x-base.x,y:r.y-base.y,width:r.width,height:r.height});
        return Object.fromEntries(nodes.map(([id,path])=>{
          const model=path.reduce((o,k)=>o?.[k],tree),els=seen.get(model)||[];
          return [id,{path,status:els.length?'snapshot':'unmapped',uuid:model?._comp?._$uuid||null,
            rects:els.map(e=>rect(e.getBoundingClientRect())),lines:els.flatMap(el=>{
              if(model?.type!=='text')return [];
              const walker=document.createTreeWalker(el,NodeFilter.SHOW_TEXT),lines=[];
              while(walker.nextNode()){const range=document.createRange();range.selectNodeContents(walker.currentNode);lines.push(...[...range.getClientRects()].filter(r=>r.width&&r.height).map(rect));}
              return lines;
            })}];
        }));
      },Object.entries(meta.nodes).map(([id,n])=>[id,n.path]));
      await writeFile(join(out,'studio-nodes-'+w+'.json'),JSON.stringify({revision:basename(dirname(metaFile)),width:w,nodes:geometry}));
    }
    delete view.clip;views.push(view);
    if(meta){
      for(const row of Object.values(meta.nodes).filter(x=>x.binding?.kind==='image')){
        const s=bp.slots.find(s=>s.kind==='image'&&JSON.stringify(s.path)===JSON.stringify(row.path));
        const url=images.get(s?.original);
        if(url)await paper.locator('img').filter({visible:true}).evaluateAll((els,url)=>els.some(e=>e.src.startsWith(url)),url).then(async found=>{
          assert.ok(found);await paper.locator('img[src*="'+new URL(url).pathname.split('/').at(-1).split('.')[0]+'"]').first().screenshot({path:join(out,'source-'+row.binding.source+'-'+w+'.png')});
        });
      }
    }
  }
  if(renderOnly){
    const result={plugin:await ui.evaluate(()=>chrome.runtime.getManifest().version),modules:captured.modules.length,
      views,metadata:header,uniqueEmbeddedImages:images.size,referenceEdges:checkedEdges};
    await writeFile(join(out,'render-check.json'),JSON.stringify(result,null,2));
    console.log(JSON.stringify(result));
  } else {
  // Close preview by reopening the editable surface in the same page, using its existing manager.
  const textSlots=captured.slots.filter(s=>s.kind==='text'&&s.original.trim());
  const imageSlots=captured.slots.filter(s=>s.kind==='image');
  const bound=meta?Object.values(meta.nodes):[];
  function choose(role, fallback){return bound.find(role)?.path||fallback;}
  const heading=choose(r=>r.role==='heading'&&r.owner==='lecturer',textSlots[0]?.path);
  const note=choose(r=>r.owner==='student'&&r.binding?.source&&r===bound.filter(x=>x.owner==='student'&&x.binding?.kind==='text').at(-1),textSlots.at(-1)?.path);
  const image=choose(r=>r.binding?.kind==='image'&&r.owner==='student',imageSlots[0]?.path);
  const trial=[{path:heading,key:'text',value:'<p>独立编辑核验标题</p>'},{path:note,key:'text',value:'<p>独立编辑核验说明</p>'}].filter(x=>x.path);
  if(image&&imageSlots.length){const other=imageSlots.find(s=>JSON.stringify(s.path)!==JSON.stringify(image));if(other)trial.push({path:image,key:'src',value:other.original});}
  const beforeSave=await page.evaluate(ops=>{
    const injector=angular.element(document.body).injector(),manager=injector.get('tower').require('editingManager');
    const active=injector.get('tnScrolledPageManager').getActivePage().find('.tn-page-inst');
    const root=active.find('.tn-comp-slot').cellInst().cellArray;
    const byModel=new Map();
    for(const e of active[0].querySelectorAll('.tn-cell-inst')){
      const ci=window.jQuery(e).cellInst();if(ci?.cell)byModel.set(ci.cell,ci);
    }
    for(const {path,key,value} of ops){
      const obj=path.reduce((p,k)=>p[k],root),cell=byModel.get(obj);
      if(!cell?.cellPath)throw Error('Editable cell path not mapped '+JSON.stringify(path));
      manager.update(cell.cellPath,obj,{[key]:value});
    }
    const scope=injector.get('$rootScope');if(!scope.$$phase)scope.$digest();
    const store=injector.get('tower').require('showDataManager');
    const button=document.querySelector('[ng-click*="onBtnClickSave"],[data-ng-click*="onBtnClickSave"]');
    if(!button)throw Error('Studio save control missing');
    let atSave=null;
    const holders=new Set();
    for(let el=button;el;el=el.parentElement){
      const wrapped=angular.element(el);
      for(const first of [wrapped.scope?.(),wrapped.isolateScope?.()]){
        for(let scope=first;scope;scope=scope.$parent){
          for(const owner of [scope,scope.vm,scope.$ctrl,scope.ctrl,scope.controller,scope.deskCtrl]){
            if(owner&&typeof owner.onBtnClickSave==='function')holders.add(owner);
          }
        }
      }
    }
    if(!holders.size)throw Error('Studio save handler unavailable');
    for(const holder of holders){
      const save=holder.onBtnClickSave;
      holder.onBtnClickSave=function(...args){atSave=structuredClone(JSON.parse(JSON.stringify(store.export())));return save.apply(this,args);};
    }
    button.click();
    if(!atSave)throw Error('Studio save handler did not observe the trial edit');
    return atSave;
  },trial);
  models.set('8877002',beforeSave);
  const reopened=await open('8877002');
  await reopened.waitForFunction(n=>angular.element(document.body).injector().get('tnScrolledPageManager').getActivePage().find('.tn-page-inst').find('.tn-comp-slot').cellInst().cellArray.length===n,plan.sequence.length);
  const after=(await adapter('8877002','capture')).blueprint;
  assert.deepEqual(referenceEdges(after.modules),checkedEdges);
  const again=await adapter('8877002','diagnose');
  await writeFile(join(out,'reopened-nodes.json'),JSON.stringify(again));
  for(const edit of trial){
    const value=edit.path.reduce((o,k)=>o[k],after.modules)[edit.key];
    if(edit.key==='text')assert.equal(value.replace(/<[^>]+>/g,''),edit.value.replace(/<[^>]+>/g,''));
    else assert.equal(value.replace(/^https?:/,''),edit.value.replace(/^https?:/,''));
  }
  const unchanged=signature(captured).filter(s=>!trial.some(e=>JSON.stringify(e.path)===s[0]));
  assert.deepEqual(signature(after).filter(s=>!trial.some(e=>JSON.stringify(e.path)===s[0])),unchanged);
  const result={environment:'官方秀米 v5 前端，本地隔离的图片和稿件存储',plugin:await ui.evaluate(()=>chrome.runtime.getManifest().version),
    revision:metaFile ? basename(dirname(metaFile)) : undefined,modules:after.modules.length,uniqueEmbeddedImages:images.size,metadata:header,views,referenceEdges:checkedEdges,
    mapped:diagnostics.nodes.filter(x=>x.status==='mapped').length,nodes:diagnostics.nodes.length,
    editsReopened:trial.map(t=>({path:t.path,key:t.key})),unchangedSlots:unchanged.length,saveHandler:'已触发官方保存控件并取得该时刻的原生序列化稿件',cloudSave:'未测试'};
  await writeFile(join(out,'studio-check.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));
  }
}finally{await ctx.close();}

