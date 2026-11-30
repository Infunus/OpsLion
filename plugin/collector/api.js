import JSZip from '../vendor/jszip.js';
import { get, put } from './store.js';
import { BrowserTransport, safeReader, sleep } from './transport.js';
import { parseBody, markdownBody, safeImage } from './content.js';
import { downloadImage, normalizeImage } from './image-download.js';
import { normalizeRange, sourceCovered, inDateRange } from './range.js';
import { scanSource, verifyHead, sourceReport } from './catalog.js';
import { existingLink, extractLink, validateMetadata, linkReasonText } from './links.js';
import { logger } from '../diagnostics.js';
const diag = logger('collector');
export { validateRange, inDateRange } from './range.js';

const LOCK='opslion-collector-job';
const urls=new Map();
const initial=()=>({accounts:[],session:{state:'unknown',message:'等待登录'},job:null,resume_job:null,exports:[]});
const readState=async()=>await get('meta','state') || initial();
const saveState=state=>put('meta','state',state);
export function articleUrl(value) {
  const u=new URL(value);if(u.origin!=='https://mp.weixin.qq.com' || u.username || u.password || !/^\/s(?:\/[-\w]+)?\/?$/.test(u.pathname))throw new Error('请粘贴 https://mp.weixin.qq.com/ 开头的公众号文章链接');return u;
}
export function bookIdFrom(value) {
  const match=value.match(/var\s+biz\s*=\s*["']([A-Za-z\d+/=]+)["']/) || value.match(/__biz=([A-Za-z\d+/=%]+)/);
  if(!match)return null;
  try { const id=atob(decodeURIComponent(match[1]));return /^\d+$/.test(id)?'MP_WXS_'+id:null; }catch{return null;}
}
async function fetchImage(source) {
  const url=safeImage(source);if(!url)throw new Error('配图地址不在允许的来源内');
  const cached=await get('images',url);
  if(cached) {try {return await normalizeImage(cached);}catch { /* Retry invalid legacy cache entries. */ }}
  const blob=await downloadImage(url,{safeUrl:safeImage});
  try {await put('images',url,blob);}catch(error) {void diag.warn('image.cache-failed',{sizeBytes:blob.size},error);}
  return blob;
}
async function progress(job,patch) {
  Object.assign(job,patch);const state=await readState();state.job=job;
  if(['collect','export'].includes(job.action))state.resume_job=job;
  await saveState(state);
}
async function session(value) {const state=await readState();state.session=value;await saveState(state);}
async function shelf(client) {
  const result=await client.request('shelf');await put('meta','shelf',result.books);
  await session({state:'ready',message:'已登录微信读书'});await put('meta','verification',null);return result.books;
}
async function scan(job,client,cancelled) {
  const state=await readState();const accounts=state.accounts.filter(account=>account.enabled!==false);
  if(!accounts.length)throw new Error('请添加并启用公众号');
  const previous=await get('meta','index');
  const index={...job.input,collected_at:new Date().toISOString(),sources:accounts.map(account=>({
    ...(previous?.sources?.find(source=>source.bookId===account.bookId) || {items:[]}),
    ...account,err:null,covered:false,scan:{version:2,state:'pending'},
  }))};
  // Every new/resumed collection refreshes all catalogs from offset zero. Body
  // and image stores remain reusable; old positional offsets are never resumed.
  await put('meta','index',index);
  for(const source of index.sources) {
    try {
      if(!safeReader(source.readerUrl))throw new Error('公众号缺少阅读入口，请重新添加');
      await progress(job,{stage:'reader',message:`正在刷新 ${source.name} 的最新目录…`});
      await client.tab(source.readerUrl);
      await scanSource(source,job.input,{
        fetchPage:async offset=>{
          if(await cancelled())throw Object.assign(new Error('已停止目录采集'),{code:'cancelled'});
          await progress(job,{stage:'index',message:`正在检查 ${source.name} 的目录（${offset===0?'刷新首页':'继续分页'}）…`});
          return client.request('page',{bookId:source.bookId,offset});
        },
        checkpoint:()=>put('meta','index',index),
      });
      await diag.info('catalog.scanned',{jobId:job.id,count:source.items.length,attempt:source.scan.attempt,state:source.scan.state});
    }catch(error) {source.err=error.message;source.covered=false;source.scan.state='failed';await put('meta','index',index);throw error;}
  }
  const usage=await get('meta','usage') || {used:0,runs:0};usage.runs++;await put('meta','usage',usage);
  return index;
}
async function checkHeads(job,index,client,cancelled) {
  let changed=false;
  for(const source of index.sources) {
    try {
      if(await cancelled())throw Object.assign(new Error('已停止目录复查'),{code:'cancelled'});
      await progress(job,{stage:'index',message:`正在复查 ${source.name} 的最新目录…`});
      await client.tab(source.readerUrl);
      if(!await verifyHead(source,offset=>client.request('page',{bookId:source.bookId,offset})))changed=true;
      await put('meta','index',index);
    }catch(error) {source.err=error.message;source.covered=false;source.scan.state='failed';await put('meta','index',index);throw error;}
  }
  return changed;
}
async function savedLink(item,bookId) {
  const stored=await get('meta','article-link:'+item.rid);
  if(stored?.url) {
    const checked=validateMetadata(item,bookId,{ok:true,url:stored.url,title:stored.title});
    if(checked.url)return checked;
  }
  return existingLink(item,bookId);
}
async function bodies(job,index,client,cancelled) {
  const enabled=new Set((await readState()).accounts.filter(row=>row.enabled!==false).map(row=>row.bookId));
  const items=index.sources.filter(source=>enabled.has(source.bookId)).flatMap(source=>source.items.filter(item=>inDateRange(item,job.input.start_date,job.input.end_date)).map(item=>({...item,entry:item,account:source.name,readerUrl:source.readerUrl,bookId:source.bookId})));
  for(const [i,item] of items.entries()) {
    if(await cancelled())throw Object.assign(new Error('已停止正文采集'),{code:'cancelled'});
    const cached=await get('bodies',item.rid);
    let link=await savedLink(item,item.bookId);
    Object.assign(item.entry,link);if(link.url)delete item.entry.linkReason;
    await put('meta','index',index);
    if(cached && link.url) {await progress(job,{completed:i+1,total:items.length});continue;}
    await progress(job,{stage:'body',message:`${cached?'正在补取原文链接':'正在读取正文和原文链接'}：${item.title}`,completed:i,total:items.length});
    try {
      const tab=client.tabId && await chrome.tabs.get(client.tabId).catch(()=>null);
      if(!tab || tab.url!==item.readerUrl)await client.tab(item.readerUrl);
      const response=await client.request('body',{rid:item.rid});
      const extracted=extractLink(response.raw,item,item.bookId);
      if(extracted.linkReason==='verification_page')await client.challenge({});
      if(extracted.url || !link.url)link=extracted;
      Object.assign(item.entry,link);if(link.url)delete item.entry.linkReason;
      await put('meta','index',index);
      if(extracted.url)await put('meta','article-link:'+item.rid,{...extracted,title:item.title});
      if(['title_mismatch','publisher_mismatch','invalid_review_id','ambiguous_meta'].includes(extracted.linkReason)) {
        throw Object.assign(new Error(linkReasonText(extracted.linkReason)+'，已保留进度，请核对后继续'),{code:'link_identity'});
      }
      if(!cached) {
        const body=parseBody(response.raw);
        await put('bodies',item.rid,{...body,collected_at:new Date().toISOString()});
        await put('meta','body-error:'+item.rid,null);
      }
    }catch(error) {
      if(!cached)await put('meta','body-error:'+item.rid,error.message);
      if(!link.url) {item.entry.linkReason=error.code==='link_identity'?link.linkReason:'request_failed';await put('meta','index',index);}
      // Unavailable individual posts must not hide later posts. Authentication,
      // verification and network failures still pause the job for a retry.
      if(!['body_unavailable',404,410].includes(error.code))throw error;
    }
    await progress(job,{completed:i+1});
  }
}
async function packageArchive(job,cancelled) {
  const index=await get('meta','index');if(!index)throw new Error('暂无文章目录，请先采集');
  const state=await readState();const enabled=new Set(state.accounts.filter(row=>row.enabled!==false).map(row=>row.bookId));
  if(!enabled.size)throw new Error('请启用要导出的公众号');
  const zip=new JSZip(),issues=[],articles=[],skipped=[],assets=[],sourceRecords=[];let number=0;
  for(const account of state.accounts.filter(row=>enabled.has(row.bookId))) {
    const source=index.sources.find(row=>row.bookId===account.bookId);
    if(!source) {issues.push({type:'coverage',message:`${account.name} 尚未取得目录`});continue;}
    if(index.start_date>job.input.start_date || index.end_date<job.input.end_date || !sourceCovered(source,job.input))issues.push({type:'coverage',message:`${source.name} 的目录尚未覆盖所选范围`});
    if(source.err)issues.push({type:'source',message:source.name+'：'+source.err});
    const selected=source.items.filter(item=>inDateRange(item,job.input.start_date,job.input.end_date));
    const report=sourceReport(source,job.input,{cachedExport:job.action==='export'});
    sourceRecords.push(report);
    for(const warning of report.warnings)issues.push({type:'coverage',message:source.name+'：'+warning});
    for(const original of selected) {
      if(await cancelled())throw Object.assign(new Error('已停止打包'),{code:'cancelled'});
      const item={...original,...await savedLink(original,source.bookId)};
      if(item.url)delete item.linkReason;
      else issues.push({type:'link',rid:item.rid,message:`${item.title}：原文链接未取得（${linkReasonText(item.linkReason)}）`});
      const body=await get('bodies',item.rid);
      if(body?.content_kind==='video') {
        skipped.push({title:item.title,url:item.url,account:source.name});
        articles.push({...item,account:source.name,status:'video',video_id:body.video_id});
        issues.push({type:'video',message:`${item.title}：视频消息${item.url?'已保留原文链接':'原文链接未取得'}，未下载视频文件`});
        continue;
      }
      number++;await progress(job,{stage:'pack',message:`正在打包第 ${number} 篇：${item.title}`,completed:number});
      if(!body) {issues.push({type:'body',message:item.title+'：'+(await get('meta','body-error:'+item.rid)||'尚未取得正文')});articles.push({...item,account:source.name,status:'missing'});continue;}
      let html=body.html;
      for(const [imageIndex,url] of body.images.entries()) {
        try {
          let asset=assets.find(row=>row.source_url===url);
          if(!asset) {const blob=await fetchImage(url);const ext=blob.type.split('/')[1].replace('jpeg','jpg');asset={source_url:url,path:`assets/${String(assets.length+1).padStart(4,'0')}.${ext}`,article_ids:[],mime_type:blob.type,size_bytes:blob.size};assets.push(asset);zip.file(asset.path,blob,{compression:'STORE'});}
          if(!asset.article_ids.includes(item.rid))asset.article_ids.push(item.rid);
          html=html.replaceAll(url.replaceAll('&','&amp;'),'../'+asset.path).replaceAll(url,'../'+asset.path);
        }catch(error) {issues.push({type:'image',rid:item.rid,image_number:imageIndex+1,source_url:url,code:error.code || 'image_failed',message:`${item.title}：第 ${imageIndex+1} 张配图：${error.message}`}); void diag.error('image.fetch-failed', error, { jobId: job.id, code:error.code || 'image_failed', sizeBytes:error.sizeBytes }); }
      }
      const date=new Date(item.t*1000).toLocaleString('sv-SE',{timeZone:'Asia/Shanghai'});
      const header=`# ${item.title}\n\n来源公众号：${source.name}\n发布时间：${date}\n原文链接：${item.url || '缺少原文链接'}\n\n`;
      const filename=`articles/${String(number).padStart(4,'0')}`;
      zip.file(filename+'.md',header+markdownBody(html));
      zip.file(filename+'.html','<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src \'self\' https: data:; style-src \'unsafe-inline\'">'+html.replaceAll('src="../assets/','src="../assets/'));
      articles.push({...item,account:source.name,status:'ok',text:body.text,markdown:header+markdownBody(html).replaceAll('../assets/','assets/'),file:filename+'.md'});
    }
  }
  const start=job.input.start_date,end=job.input.end_date;
  const rangeLabel=job.input.all_history?'全部历史（截至 '+end+'）':`${start}—${end}`;
  const allText=`# 公众号文字稿 ${rangeLabel}\n\n`+articles.map(row=>`## ${row.title}\n\n来源公众号：${row.account}\n发布时间：${new Date(row.t*1000).toLocaleString('sv-SE',{timeZone:'Asia/Shanghai'})}\n原文链接：${row.url || '缺少原文链接'}\n\n${row.status==='ok'?row.text:row.status==='video'?'[视频消息：请通过原文链接观看，未下载视频文件]':'[正文未取得，详见 manifest.json 中的缺失项]'}`).join('\n\n---\n\n');
  const manifest={schema:'opslion-article-bundle/v1',link_schema_version:1,all_history:!!job.input.all_history,start_date:start,end_date:end,review_range:{start,end},generated_at:new Date().toISOString(),sources:sourceRecords,article_count:articles.length,body_count:articles.filter(row=>row.status==='ok').length,image_count:assets.length,skipped_videos:skipped,archive_complete:issues.length===0,collection_coverage_confirmed:!issues.some(row=>['coverage','source'].includes(row.type)),coverage_scope:'本次扫描并复查的微信读书目录快照；不保证与微信内公众号同步',collection_method:'catalog-refresh-v2',issues};
  const summary=articles.map(({text,markdown,...item})=>item);
  zip.file('all-text.md',allText);zip.file('all-articles.md',articles.filter(row=>row.status==='ok').map(row=>row.markdown).join('\n\n---\n\n'));
  zip.file('manifest.json',JSON.stringify(manifest,null,2));zip.file('index.json',JSON.stringify(summary,null,2));zip.file('asset-index.json',JSON.stringify(assets,null,2));
  zip.file('说明.txt',`公众号推文资料\n范围：${rangeLabel}\n目录 ${manifest.article_count} 篇，已取得正文 ${manifest.body_count} 篇，图片 ${assets.length} 张\n\nall-text.md：合并文字及未取得正文的条目\nall-articles.md：含配图的合并 Markdown\narticles/：逐篇 Markdown 与 HTML\nassets/：本地配图\nindex.json：全部条目及状态（ok / missing / video）\nmanifest.json：采集范围、统计和缺失说明\n\n${issues.length?'需核对的条目：\n'+issues.map(row=>row.message).join('\n'):'已取得本次目录内的全部图文正文和配图'}\n`);
  const blob=await zip.generateAsync({type:'blob',compression:'DEFLATE'});if(await cancelled())throw Object.assign(new Error('已停止打包'),{code:'cancelled'});
  const id=crypto.randomUUID(),filename=`推文资料_${job.input.all_history?'全部历史':start}_${end}${issues.length?'_含缺失项':''}`;
  const meta={id,filename,link_schema_version:1,all_history:!!job.input.all_history,generated_at:manifest.generated_at,start_date:start,end_date:end,article_count:manifest.article_count,body_count:manifest.body_count,image_count:assets.length,complete:manifest.archive_complete,size:blob.size,sources:sourceRecords,issues};
  await put('archives',id,{meta,zip:blob,text:new Blob([allText],{type:'text/markdown;charset=utf-8'}),index:new Blob([JSON.stringify(summary,null,2)],{type:'application/json'})});
  const fresh=await readState();fresh.exports=[meta,...fresh.exports];await saveState(fresh);
  return {archive_id:id,message:`目录 ${manifest.article_count} 篇，已打包 ${manifest.body_count} 篇正文、${assets.length} 张图片${issues.length?'，请查看缺失项':''}`};
}
async function manage(job,client,cancelled) {
  const input=job.input;
  if(job.action==='open-browser') {await client.show();return {message:'已打开当前浏览器的登录或验证页面'};}
  if(job.action==='update') {
    const state=await readState(),account=state.accounts.find(row=>row.bookId===input.bookId);if(!account)throw new Error('公众号不存在！');
    if(input.operation==='remove')state.accounts=state.accounts.filter(row=>row!==account);
    else if(['pause','resume'].includes(input.operation))account.enabled=input.operation==='resume';else throw new Error('无效操作');
    await saveState(state);return {message:'公众号列表已更新'};
  }
  if(job.action==='logout') {
    // Only remove WeRead cookies, never clear all browser cookies or other websites.
    const cookies=await chrome.cookies.getAll({domain:'weread.qq.com'});
    for(const cookie of cookies)await chrome.cookies.remove({url:`https://${cookie.domain.replace(/^\./,'')}${cookie.path}`,name:cookie.name,storeId:cookie.storeId});
    await session({state:'logged_out',message:'已退出登录'});await put('meta','login',null);
    return {message:'已退出登录'};
  }
  await client.tab('https://weread.qq.com/');
  if(job.action==='login') {
    const started=Date.now();let displayed=false;
    while(Date.now()-started<300000) {
      if(await cancelled())throw Object.assign(new Error('已停止扫码'),{code:'cancelled'});
      const probe=await client.loginProbe();
      if(probe.state==='ready') {await shelf(client);await client.background();await put('meta','login',null);return {message:'登录有效，可以采集推文'};}
      if(probe.state==='expired')throw new Error('二维码已过期，请重新扫码');
      if(probe.data) {displayed=true;await put('meta','login',{id:job.id,state:'waiting',qr_available:true,qr_data:probe.data,revision:Date.now(),message:'用微信扫描二维码，确认后自动登录'});}
      if(!displayed && Date.now()-started>12000) {await client.show();displayed=true;await put('meta','login',{id:job.id,state:'external',qr_available:false,message:'二维码受页面限制，请在打开的登录页扫码'});}
      await progress(job,{stage:'login',message:displayed?'等待微信扫码确认…':'正在读取登录二维码…'});await sleep(1800);
    }
    throw new Error('扫码等待已结束，需重新获取二维码');
  }
  if(['check','shelf'].includes(job.action))return {books:await shelf(client),message:'登录有效，已读取公众号书架'};
  let bookId=input.bookId;
  if(job.action==='resolve') {
    const url=articleUrl(input.url);bookId=bookIdFrom(url.href);
    if(!bookId) {const response=await fetch(url.href,{credentials:'omit',signal:AbortSignal.timeout(20000)});articleUrl(response.url);const text=await response.text();if(text.length>4_000_000)throw new Error('文章页面过大');bookId=bookIdFrom(text);}
    if(!bookId)throw new Error('链接未提供可用的公众号信息，请从微信读书书架选择');
  }
  if(!/^MP_WXS_\d+$/.test(bookId || ''))throw new Error('公众号标识无效');
  let book=(await get('meta','shelf') || []).find(row=>row.bookId===bookId);
  if(!book) {await client.request('add',{bookId});book=(await shelf(client)).find(row=>row.bookId===bookId);}
  if(!book || !safeReader(book.readerUrl))throw new Error('微信读书尚未提供该公众号的阅读入口');
  const state=await readState();if(!state.accounts.some(row=>row.bookId===bookId))state.accounts.push({...book,enabled:true});await saveState(state);
  return {message:'已添加公众号：'+book.name};
}
async function run(job) {
  void diag.info('job.started', { operation: job.action, jobId: job.id });
  const cancelled=async()=>await get('meta','cancel')===job.id;
  const client=new BrowserTransport(cancelled);
  client.jobId = job.id;
  try {
    let result;
    if(job.action==='collect') {
      // Do not trust a cached "verification" or "unknown" marker from an older
      // job. A real shelf request refreshes session state before any collection.
      await client.tab('https://weread.qq.com/');
      await shelf(client);
      let index=await scan(job,client,cancelled);
      await bodies(job,index,client,cancelled);
      if(await checkHeads(job,index,client,cancelled)) {
        await progress(job,{stage:'index',message:'发现目录有更新，正在补采新增文章…'});
        index=await scan(job,client,cancelled);
        await bodies(job,index,client,cancelled);
        // Bound refreshes: if the provider keeps changing, export an explicit
        // incomplete snapshot rather than silently asserting complete coverage.
        await checkHeads(job,index,client,cancelled);
      }
      result=await packageArchive(job,cancelled);
    }
    else if(job.action==='export')result=await packageArchive(job,cancelled);
    else result=await manage(job,client,cancelled);
    await progress(job,{state:'complete',result,message:result.message});
    void diag.info('job.completed', { operation: job.action, jobId: job.id, completed: job.completed, total: job.total });
  }catch(error) {
    const state=error.code==='verification'?'paused':error.code==='cancelled'?'cancelled':'failed';
    if (error.code === 'verification' || error.code === 'cancelled') {
      await diag.warn('job.interrupted', { operation: job.action, jobId: job.id, code: error.code, stage: job.stage }, error);
    } else {
      await diag.error('job.failed', error, { operation: job.action, jobId: job.id, stage: job.stage, completed: job.completed, total: job.total });
    }
    if(error.code==='verification')await session({state:'verification',message:error.message});
    await progress(job,{state,result:{code:error.code,browser_opened:!!error.browser_opened},message:error.message});
  }finally {
    await put('meta','login',null);
    try {
      if (job.action === 'collect' && job.state === 'complete') await client.close();
      else await client.release();
    } catch (error) { void diag.warn('reader.cleanup-failed', {jobId:job.id}, error); }
  }
}
export async function start(input) {
  if(!['login','check','shelf','resolve','add','update','logout','open-browser','collect','export','resume','new-task'].includes(input.action))throw new Error('无效操作');
  return new Promise((resolve,reject)=>{
    void navigator.locks.request(LOCK,{ifAvailable:true},async lock=>{
      if(!lock) {reject(new Error('仍有任务正在运行或收尾，请先停止任务并等待结束；如在其他采集台运行，请返回该标签页处理'));return;}
      try {
        const state=await readState();let action=input.action;
        if(action==='new-task') {
          if((state.job?.id || null)!==(input.job_id || null))throw new Error('任务状态已变化，请刷新后再开始新任务');
          // The exclusive lock proves no worker can still write the old state.
          // Keep index/body/image/archive stores intact for reuse and downloads.
          state.job=null;state.resume_job=null;
          if(state.session?.state==='verification')state.session={state:'unknown',message:'开始抓取时将重新检查微信读书登录状态'};
          await put('meta','cancel',null);await put('meta','login',null);await put('meta','verification',null);
          await saveState(state);
          await diag.info('job.reset',{operation:'new-task'});
          resolve({reset:true,message:'已准备新任务，请选择日期后点击抓取。已采集资料和下载记录均已保留'});
          return;
        }
        if(action==='resume') {
          const old=state.resume_job;if(!old || !['collect','export'].includes(old.action) || old.id!==input.job_id || !['paused','failed','cancelled'].includes(old.state))throw new Error('找不到可继续的任务');
          action=old.action;input={...old.input,resume:true};
        }
        if(['collect','export'].includes(action))input=normalizeRange(input);
        const job={id:crypto.randomUUID(),action,input,state:'running',stage:'starting',message:'正在准备…',completed:0,total:0};
        await put('meta','cancel',null);await progress(job,{});resolve({job_id:job.id});await run(job);
      }catch(error) { await diag.error('job.start-failed', error, { operation: input.action }); reject(error); }
    }).catch(reject);
  });
}
export async function status() {
  const state=await readState();
  if(['running','cancelling'].includes(state.job?.state)) {
    await navigator.locks.request(LOCK,{ifAvailable:true},async lock=>{
      if(lock) {const latest=await readState();if(['running','cancelling'].includes(latest.job?.state)) {latest.job.state='paused';latest.job.message='采集页面已关闭或刷新，可继续进行上次任务';if(['collect','export'].includes(latest.job.action))latest.resume_job=latest.job;await saveState(latest);await put('meta','login',null);Object.assign(state,latest);}}
    });
  }
  const login=await get('meta','login');
  return {...state,books:await get('meta','shelf') || [],has_index:!!await get('meta','index'),login:['running','cancelling'].includes(state.job?.state)?login:null};
}
export async function download(id,kind) {
  if(!['zip','text','index'].includes(kind))throw new Error('无效下载类型');
  const archive=await get('archives',id);if(!archive)throw new Error('资料不存在');
  const blob=archive[kind];const key=id+kind;let url=urls.get(key);if(!url){url=URL.createObjectURL(blob);urls.set(key,url);}
  const a=document.createElement('a');a.href=url;a.download=archive.meta.filename+(kind==='zip'?'.zip':kind==='text'?'.md':'.json');a.click();
  void diag.info('download.started', { kind, sizeBytes: blob.size });
}
export async function request(url,options={}) {
  if(options.signal?.aborted)throw new DOMException('已取消','AbortError');
  if(url==='/local-api/collector/status')return status();
  const body=options.body?JSON.parse(options.body):{};
  if(url==='/local-api/collector/actions')return start(body);
  if(url==='/local-api/collector/cancel') {const state=await readState();if(state.job?.id!==body.job_id)throw new Error('任务已改变');await put('meta','cancel',body.job_id);return {ok:true};}
  throw new Error('未知的插件本机操作');
}

export async function openBrowser() {
  await new BrowserTransport().show();
}
