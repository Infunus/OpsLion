// Runs the real collector orchestration against isolated stores and a fake
// provider. No browser profile, user data, or network is accessed.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
const plugin=resolve(dirname(fileURLToPath(import.meta.url)),'../plugin');
const range={start_date:'2026-11-20',end_date:'2026-11-29'};

async function harness(oldCounts,newCounts,{updateDuringBodies=false}={}) {
  const store=new Map(),requests=[],zipFiles=[];
  const accounts=newCounts.map((_,i)=>({bookId:`MP_WXS_${100+i}`,name:`Account ${i}`,readerUrl:`https://weread.qq.com/web/mp/reader/${100+i}`,enabled:true}));
  const article=(i,n)=>({rid:`MP_WXS_${100+i}_article${n}`,title:`Article ${i}-${n}`,t:Date.parse('2026-11-28T12:00:00+08:00')/1000,
    url:`https://mp.weixin.qq.com/s/article_${i}_${n}`});
  const articles=newCounts.map((n,i)=>Array.from({length:n},(_,j)=>article(i,j)));
  store.set('meta:state',{accounts,exports:[],session:{state:'ready'}});
  store.set('meta:index',{...range,sources:accounts.map((a,i)=>({...a,items:articles[i].slice(0,oldCounts[i]),offset:999,ended:true}))});
  for(const [i,n] of oldCounts.entries())for(let j=0;j<n;j++)store.set('bodies:'+article(i,j).rid,{text:'Cached body',html:'<p>Cached body</p>',images:[]});
  let current=accounts[0].readerUrl,updated=false;
  class Transport {
    tabId=1;
    async tab(url){current=url;}
    async request(action,args){
      requests.push({action,...args});
      if(action==='shelf')return {books:structuredClone(accounts)};
      if(action==='page'){
        const i=accounts.findIndex(a=>a.bookId===args.bookId);
        if(args.offset===0)return {reviews:articles[i].length,items:structuredClone(articles[i])};
        return {reviews:0,items:[]};
      }
      if(action==='body') {
        if(updateDuringBodies&&!updated){articles[0].push(article(0,100));updated=true;}
        return {raw:args.rid};
      }
      throw Error('Unexpected action');
    }
    async close(){} async release(){}
  }
  class Zip {
    files=new Map();
    file(name,value){this.files.set(name,value);}
    async generateAsync(){zipFiles.push(this.files);return new Blob(['zip']);}
  }
  const lockState={held:false};
  const locks={async request(name,options,callback){
    if(lockState.held)return callback(null);
    lockState.held=true;
    try{return await callback({name});}finally{lockState.held=false;}
  }};
  const context=vm.createContext({URL,Blob,AbortSignal,Date,Intl,console,crypto,structuredClone,Map,Set,
    chrome:{tabs:{get:async()=>({url:current})}},navigator:{locks},setTimeout,clearTimeout});
  const stubs={
    'vendor/jszip.js':{default:Zip},
    'collector/store.js':{get:async(s,k)=>structuredClone(store.get(s+':'+k)),put:async(s,k,v)=>store.set(s+':'+k,structuredClone(v))},
    'collector/transport.js':{BrowserTransport:Transport,safeReader:v=>v,sleep:async()=>{}},
    'collector/content.js':{parseBody:()=>({text:'New body',html:'<p>New body</p>',images:[]}),markdownBody:v=>v,safeImage:v=>v},
    'collector/links.js':{existingLink:i=>({url:i.url}),extractLink:raw=>({url:`https://mp.weixin.qq.com/s/${raw}`}),validateMetadata:()=>({}),linkReasonText:String},
    'diagnostics.js':{logger:()=>({info:async()=>{},warn:async()=>{},error:async()=>{}})},
  };
  const modules=new Map();
  async function load(path){
    if(modules.has(path))return modules.get(path);
    const key=path.slice(plugin.length+1).replaceAll('\\','/');
    let mod;
    if(stubs[key])mod=new vm.SyntheticModule(Object.keys(stubs[key]),function(){for(const [k,v] of Object.entries(stubs[key]))this.setExport(k,v);},{context,identifier:path});
    else {
      let code=await readFile(path,'utf8');
      if(key==='collector/api.js')code+='\nexport { run as testRun, packageArchive as testPackage };';
      mod=new vm.SourceTextModule(code,{context,identifier:path});
    }
    modules.set(path,mod);
    await mod.link((specifier,ref)=>load(resolve(dirname(ref.identifier),specifier)));
    return mod;
  }
  const api=await load(resolve(plugin,'collector/api.js'));await api.evaluate();
  return {api:api.namespace,store,requests,zipFiles,lockState};
}

test('new task clears obsolete progress while preserving collected data',async()=>{
  const h=await harness([1],[1]);
  const state=h.store.get('meta:state');
  state.job={id:'old',action:'collect',state:'complete'};state.resume_job=state.job;
  state.session={state:'verification'};state.exports=[{id:'archive'}];
  for(const key of ['cancel','login','verification'])h.store.set('meta:'+key,{old:true});
  h.store.set('images:image',new Blob(['image']));h.store.set('archives:archive',{zip:new Blob(['archive'])});
  const before=new Map(h.store);
  assert.equal((await h.api.start({action:'new-task',job_id:'old'})).reset,true);
  const after=h.store.get('meta:state');
  assert.equal(after.job,null);assert.equal(after.resume_job,null);assert.equal(after.session.state,'unknown');
  assert.deepEqual(after.accounts,state.accounts);assert.deepEqual(after.exports,state.exports);
  for(const key of ['cancel','login','verification'])assert.equal(h.store.get('meta:'+key),null);
  for(const [key,value] of before)if(!['meta:state','meta:cancel','meta:login','meta:verification'].includes(key))assert.deepEqual(h.store.get(key),value);
  assert.equal(h.requests.length,0);
});

test('new task refuses an active worker and stale UI job identifiers',async()=>{
  const h=await harness([1],[1]);
  h.store.get('meta:state').job={id:'current',state:'running'};
  const before=structuredClone([...h.store]);
  h.lockState.held=true;
  await assert.rejects(h.api.start({action:'new-task',job_id:'current'}),/仍有任务/);
  assert.deepEqual([...h.store],before);
  h.lockState.held=false;
  await assert.rejects(h.api.start({action:'new-task',job_id:'stale'}),/任务状态已变化/);
  assert.deepEqual([...h.store],before);
});

test('new task recovers abandoned and interrupted jobs without a worker lock',async()=>{
  for(const state of ['running','paused','failed','cancelled']){
    const h=await harness([1],[1]);
    h.store.get('meta:state').job={id:'old',state};
    assert.equal((await h.api.start({action:'new-task',job_id:'old'})).reset,true);
    assert.equal(h.store.get('meta:state').job,null);
  }
});

test('collection refreshes stale verification before requesting articles',async()=>{
  const h=await harness([0],[1]);
  h.store.get('meta:state').session={state:'verification'};
  await h.api.testRun({id:'fresh',action:'collect',input:range,state:'running'});
  assert.equal(h.requests[0].action,'shelf');
  assert.equal(h.store.get('meta:state').session.state,'ready');
  assert.equal(h.store.get('meta:state').job.state,'complete');
});

test('full resume refreshes all eight accounts and recovers 44 articles while reusing 31 bodies',async()=>{
  const h=await harness([13,6,2,0,3,4,0,3],[13,6,15,4,9,19,0,9]);
  await h.api.testRun({id:'run',action:'collect',input:{...range,resume:true},state:'running'});
  const state=h.store.get('meta:state');assert.equal(state.job.state,'complete',state.job.message);
  const manifest=JSON.parse(h.zipFiles[0].get('manifest.json'));
  assert.equal(manifest.article_count,75);assert.equal(manifest.body_count,75);
  assert.equal(h.requests.filter(r=>r.action==='body').length,44);
  for(let i=0;i<8;i++)assert(h.requests.some(r=>r.action==='page'&&r.bookId===`MP_WXS_${100+i}`&&r.offset===0));
  assert(manifest.sources.every(s=>s.catalog_check.state==='verified'));
  // The empty account remains explicitly uncertain about upstream synchronization.
  assert.equal(manifest.collection_coverage_confirmed,false);
  assert(manifest.issues.some(i=>i.message.includes('Account 6')&&i.message.includes('空档')));
});

test('new articles arriving during body collection trigger a bounded supplemental scan',async()=>{
  const h=await harness([0],[1],{updateDuringBodies:true});
  await h.api.testRun({id:'run',action:'collect',input:range,state:'running'});
  assert.equal(h.store.get('meta:state').job.state,'complete');
  const manifest=JSON.parse(h.zipFiles[0].get('manifest.json'));
  assert.equal(manifest.article_count,2);assert.equal(manifest.body_count,2);
  assert.equal(manifest.collection_coverage_confirmed,true);
  assert.equal(h.requests.filter(r=>r.action==='body').length,2);
});

test('exporting an old index cannot produce a confirmed-coverage manifest',async()=>{
  const h=await harness([1],[1]);
  await h.api.testPackage({id:'export',action:'export',input:range},async()=>false);
  const manifest=JSON.parse(h.zipFiles[0].get('manifest.json'));
  assert.equal(manifest.article_count,1);
  assert.equal(manifest.collection_coverage_confirmed,false);
  assert(manifest.issues.some(i=>i.message.includes('仅打包')));
});

test('cached image MIME is normalized and archive image links preserve original bytes',async()=>{
  const h=await harness([1],[1]);
  const imageUrl='https://mmbiz.qpic.cn/animation';
  const bytes=new TextEncoder().encode('GIF89aoriginal-animation');
  h.store.set('images:'+imageUrl,new Blob([bytes],{type:'application/octet-stream'}));
  h.store.set('bodies:MP_WXS_100_article0',{text:'Body',html:`<p><img src="${imageUrl}"></p>`,images:[imageUrl]});
  await h.api.testPackage({id:'export',action:'export',input:range},async()=>false);
  const files=h.zipFiles[0];const manifest=JSON.parse(files.get('manifest.json'));
  assert.equal(manifest.image_count,1);
  assert.equal(manifest.issues.filter(i=>i.type==='image').length,0);
  const asset=JSON.parse(files.get('asset-index.json'))[0];
  assert.equal(asset.path,'assets/0001.gif');assert.equal(asset.mime_type,'image/gif');
  assert.equal(asset.size_bytes,bytes.length);
  assert.deepEqual(new Uint8Array(await files.get(asset.path).arrayBuffer()),bytes);
  assert(files.get('articles/0001.html').includes('../assets/0001.gif'));
});

test('page requests bypass HTTP cache and unparsed groups fail visibly',async()=>{
  let response={reviews:[{subReviews:[{review:{reviewId:'MP_WXS_123_a',createTime:123,mpInfo:{title:'A'}}}]}]};
  const calls=[];
  const context=vm.createContext({URL,AbortController,setTimeout,clearTimeout,
    location:{origin:'https://weread.qq.com',pathname:'/web/mp/reader/123'},
    document:{body:{innerText:'Reader'},querySelectorAll:()=>[],querySelector:()=>null},
    fetch:async(url,options)=>{calls.push(options);return {ok:true,text:async()=>JSON.stringify(response)};}});
  const mod=new vm.SourceTextModule(await readFile(resolve(plugin,'collector/page-api.js'),'utf8'),{context});
  await mod.link(()=>{});await mod.evaluate();
  const request=()=>mod.namespace.inReader('page',{bookId:'MP_WXS_123',offset:0});
  assert.equal((await request()).items.length,1);assert.equal(calls[0].cache,'no-store');
  response={reviews:[{subReviews:[]}]};assert.equal((await request()).code,'invalid_page');
  response={reviews:[{subReviews:[{review:{mpInfo:{}}}]}]};assert.equal((await request()).code,'invalid_page');
});
