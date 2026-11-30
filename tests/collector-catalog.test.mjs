import test from 'node:test';
import assert from 'node:assert/strict';
import { scanSource, verifyHead, pageEndsRange, sourceReport, validatePage } from '../plugin/collector/catalog.js';
import { sourceCovered } from '../plugin/collector/range.js';

const input = {start_date:'2026-11-20',end_date:'2026-11-29'};
const bookId = 'MP_WXS_123';
const item = (id, day) => ({rid:bookId+'_'+id,title:'Article '+id,t:Date.parse(`2026-11-${day}T12:00:00+08:00`)/1000,url:''});
const page = (...items) => ({reviews:items.length,items});
const source = items => ({bookId,name:'Test account',items,offset:200,ended:true,covered:true});
const options = fetchPage => ({fetchPage,checkpoint:async()=>{},now:()=> '2026-11-29T10:00:00Z'});

test('old completed catalogs cannot certify coverage without a fresh traversal',()=>{
  assert.equal(sourceCovered(source([item('old',21),item('boundary',19)]),input),false);
});

test('resume starts at zero and supplements previously covered articles without duplicate failure',async()=>{
  const s=source([item('old',21),item('boundary',19)]);const offsets=[];
  await scanSource(s,input,options(async offset=>{
    offsets.push(offset);
    return offset===0?page(item('new',28),item('old',21)):page(item('boundary',19));
  }));
  assert.deepEqual(offsets,[0,2,0]);
  assert.equal(sourceCovered(s,input),true);
  assert.equal(s.items.length,3);
});

test('an old pinned entry cannot end a mixed page before later in-range pages',async()=>{
  const mixed=page(item('pin',10),item('new',28));
  assert.equal(pageEndsRange(mixed,input),false);
  const s=source([]);const offsets=[];
  await scanSource(s,input,options(async offset=>{
    offsets.push(offset);
    return offset===0?mixed:offset===2?page(item('middle',24)):page(item('boundary',19));
  }));
  assert.deepEqual(offsets,[0,2,3,0]);
  assert(s.items.some(i=>i.rid.endsWith('_middle')));
});

test('changing head restarts pagination, recovers new items and deduplicates overlap',async()=>{
  const s=source([]);let heads=0;
  await scanSource(s,input,options(async offset=>{
    if(offset===0)return ++heads===1?page(item('a',27)):page(item('new',29),item('a',27));
    return page(item('boundary',19));
  }));
  assert.equal(s.scan.attempt,2);
  assert.equal(sourceCovered(s,input),true);
  assert.equal(s.items.length,3);
});

test('provider regression preserves known articles and refuses a complete flag after bounded retry',async()=>{
  const s=source([item('known',28)]);let calls=0;
  await scanSource(s,input,options(async offset=>{
    calls++;return offset===0?page(item('old',21)):page(item('boundary',19));
  }));
  assert.equal(calls,6);
  assert.equal(sourceCovered(s,input),false);
  assert(s.items.some(i=>i.rid.endsWith('_known')));
  assert.equal(s.scan.missing_known_count,1);
  assert(sourceReport(s,input).warnings.some(w=>w.includes('此前')));
});

test('repeated nonempty pages fail instead of pretending the history ended',async()=>{
  await assert.rejects(scanSource(source([]),input,options(async()=>page(item('a',28)))),/分页重复/);
});

test('a failed fresh scan invalidates the earlier completed checkpoint',async()=>{
  const s=source([item('a',28)]);
  await assert.rejects(scanSource(s,input,options(async()=>{throw new Error('network');})),/network/);
  assert.equal(sourceCovered(s,input),false);
  assert.equal(s.items.length,1);
});

test('all-history must reach EOF even when articles predate a date range',async()=>{
  const s=source([]);const range={...input,all_history:true};const offsets=[];
  await scanSource(s,range,options(async offset=>{offsets.push(offset);return offset===0?page(item('old',10)):page();}));
  assert.deepEqual(offsets,[0,1,0]);
  assert.equal(sourceCovered(s,range),true);
});

test('final head check detects updates during body downloads',async()=>{
  const s=source([]);
  await scanSource(s,input,options(async offset=>offset===0?page(item('a',28)):page(item('b',19))));
  assert.equal(await verifyHead(s,async()=>page(item('new',29),item('a',28))),false);
  assert.equal(sourceCovered(s,input),false);
});

test('empty and old catalogs expose date gaps without claiming confirmed missing articles',async()=>{
  const s=source([]);
  await scanSource(s,input,options(async()=>page()));
  assert.equal(sourceCovered(s,input),true);
  assert(sourceReport(s,input).warnings.some(w=>w.includes('可能未发文')));
  assert.equal(sourceReport(s,input).latest_article,null);
});

test('cached exports always disclose lack of fresh verification',async()=>{
  const s=source([]);
  await scanSource(s,input,options(async offset=>offset===0?page(item('a',28)):page(item('b',19))));
  assert.equal(sourceReport(s,input).warnings.length,0);
  assert(sourceReport(s,input,{cachedExport:true}).warnings.some(w=>w.includes('仅打包')));
});

test('malformed or wrong-account entries cannot silently pass',()=>{
  assert.throws(()=>validatePage({reviews:0,items:[item('a',28)]},bookId));
  assert.throws(()=>validatePage({reviews:1,items:[]},bookId));
  assert.throws(()=>validatePage(page({...item('a',28),rid:'MP_WXS_999_a'}),bookId));
  assert.throws(()=>validatePage(page({...item('a',28),t:0}),bookId));
});
