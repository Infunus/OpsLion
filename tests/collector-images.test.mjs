import test from 'node:test';
import assert from 'node:assert/strict';
import { downloadImage, normalizeImage, imageMime, MAX_IMAGE_BYTES } from '../plugin/collector/image-download.js';
const url='https://mmbiz.qpic.cn/test/image';
const safeUrl=value=>value.startsWith('https://mmbiz.qpic.cn/');
const gif=()=>new TextEncoder().encode('GIF89a\x01\x00\x01\x00original-animation-bytes');
function response(data,headers={},status=200){
  const res=new Response(data,{headers,status});Object.defineProperty(res,'url',{value:url});return res;
}
const settings=fetcher=>({safeUrl,fetcher,delay:async()=>{}});

test('a GIF larger than the former 12 MiB limit keeps its original bytes and animation payload',async()=>{
  const bytes=new Uint8Array(26*1024*1024);bytes.set(gif());bytes[bytes.length-1]=59;
  const original=new Blob([bytes],{type:'image/gif'});
  const saved=await normalizeImage(original);
  assert.equal(saved,original);assert.equal(saved.size,bytes.length);
  assert.equal(MAX_IMAGE_BYTES,64*1024*1024);
});

test('generic or incorrect CDN MIME is corrected from file bytes',async()=>{
  for(const type of ['application/octet-stream','image/jpg','text/plain','']) {
    const saved=await downloadImage(url,settings(async()=>response(gif(),{'content-type':type})));
    assert.equal(saved.type,'image/gif');assert.deepEqual(new Uint8Array(await saved.arrayBuffer()),gif());
  }
});

test('supported image signatures map to canonical MIME values',()=>{
  assert.equal(imageMime(Uint8Array.from([137,80,78,71,13,10,26,10])),'image/png');
  assert.equal(imageMime(Uint8Array.from([255,216,255,224])),'image/jpeg');
  assert.equal(imageMime(new TextEncoder().encode('RIFF1234WEBP')),'image/webp');
  assert.equal(imageMime(Uint8Array.from([0,0,0,24,...new TextEncoder().encode('ftypavif'),0,0,0,0])),'image/avif');
});

test('HTML errors cannot masquerade as image bytes by advertising an image MIME',async()=>{
  let calls=0;
  await assert.rejects(downloadImage(url,settings(async()=>{calls++;return response('<html>error</html>',{'content-type':'image/gif'});})),e=>e.code==='image_format');
  assert.equal(calls,1);
});

test('declared oversized responses are cancelled before consuming the body',async()=>{
  let cancelled=false;
  const stream=new ReadableStream({cancel(){cancelled=true;}});
  await assert.rejects(downloadImage(url,{...settings(async()=>response(stream,{'content-length':'100'})),maxBytes:50}),e=>e.code==='image_too_large'&&e.sizeBytes===100);
  assert.equal(cancelled,true);
});

test('actual streamed bytes enforce the cap even with a false content-length',async()=>{
  let cancelled=false;
  const stream=new ReadableStream({start(c){c.enqueue(gif());c.enqueue(new Uint8Array(60));},cancel(){cancelled=true;}});
  await assert.rejects(downloadImage(url,{...settings(async()=>response(stream,{'content-length':'1'})),maxBytes:50}),e=>e.code==='image_too_large'&&e.sizeBytes>50);
  assert.equal(cancelled,true);
});

test('empty images have a specific error',async()=>{
  await assert.rejects(downloadImage(url,settings(async()=>response(new Uint8Array()))),e=>e.code==='image_empty');
});

test('transient network failure retries once with a fresh request',async()=>{
  const calls=[];
  const saved=await downloadImage(url,settings(async(_url,options)=>{
    calls.push(options);if(calls.length===1)throw new TypeError('network');return response(gif());
  }));
  assert.equal(saved.type,'image/gif');assert.equal(calls.length,2);
  assert.equal(calls[0].credentials,'omit');assert.equal(calls[0].referrerPolicy,'no-referrer');
  assert.equal(calls[1].cache,'reload');
});

test('HTTP 503 retries once, but 404 does not',async()=>{
  for(const [status,expected] of [[503,2],[404,1]]){
    let calls=0;
    await assert.rejects(downloadImage(url,settings(async()=>{calls++;return response('error',{},status);})),e=>e.code==='image_http'&&e.status===status);
    assert.equal(calls,expected);
  }
});

test('timeouts abort requests and stop after one retry',async()=>{
  let calls=0;
  await assert.rejects(downloadImage(url,{...settings(async(_url,{signal})=>{
    calls++;return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(new DOMException('aborted','AbortError')),{once:true}));
  }),timeoutMs:5}),e=>e.code==='image_timeout');
  assert.equal(calls,2);
});

test('unsafe original and redirect sources are rejected',async()=>{
  let calls=0;
  await assert.rejects(downloadImage('https://example.com/pic',settings(async()=>{calls++;})),e=>e.code==='image_source');
  assert.equal(calls,0);
  await assert.rejects(downloadImage(url,settings(async()=>{
    const res=new Response(gif());Object.defineProperty(res,'url',{value:'https://example.com/pic'});return res;
  })),e=>e.code==='image_source');
});
