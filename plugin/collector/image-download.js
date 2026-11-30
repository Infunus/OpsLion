// Keep original image bytes (including every GIF frame). Do not rasterize or
// compress large images merely to satisfy the collector's download limit.
export const MAX_IMAGE_BYTES = 64 * 1024 * 1024;
export const IMAGE_TIMEOUT_MS = 120000;
const mib = size => (size / 1024 / 1024).toFixed(1);
const failure = (message, code, extra = {}) => Object.assign(new Error(message), {code, ...extra});

export function imageMime(bytes) {
  const ascii = (start, end) => String.fromCharCode(...bytes.slice(start,end));
  if (bytes.length >= 8 && [137,80,78,71,13,10,26,10].every((b,i)=>bytes[i]===b)) return 'image/png';
  if (bytes.length >= 3 && bytes[0]===255 && bytes[1]===216 && bytes[2]===255) return 'image/jpeg';
  if (['GIF87a','GIF89a'].includes(ascii(0,6))) return 'image/gif';
  if (ascii(0,4)==='RIFF' && ascii(8,12)==='WEBP') return 'image/webp';
  if (bytes.length >= 16 && ascii(4,8)==='ftyp') {
    const size = new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength).getUint32(0);
    for (let i=8;i+4<=Math.min(size,bytes.length);i+=4) {
      if (i!==12 && ['avif','avis'].includes(ascii(i,i+4))) return 'image/avif';
    }
  }
  return null;
}

export async function normalizeImage(blob, maxBytes = MAX_IMAGE_BYTES) {
  if (blob.size > maxBytes) throw failure(`配图大小 ${mib(blob.size)} MiB，超过 ${mib(maxBytes)} MiB 下载上限`, 'image_too_large', {sizeBytes:blob.size});
  if (!blob.size) throw failure('配图响应为空，请稍后重试', 'image_empty');
  const mime = imageMime(new Uint8Array(await blob.slice(0,256).arrayBuffer()));
  if (!mime) throw failure(`无法识别配图文件内容（响应类型：${(blob.type || '未提供').slice(0,80)}），可能是错误页面或暂不支持的格式`, 'image_format');
  // CDN headers can be missing or generic; the filename must match the bytes.
  return blob.type === mime ? blob : new Blob([blob], {type:mime});
}

async function readLimited(response, maxBytes) {
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(()=>{});
    throw failure(`配图大小 ${mib(declared)} MiB，超过 ${mib(maxBytes)} MiB 下载上限`, 'image_too_large', {sizeBytes:declared});
  }
  const reader = response.body?.getReader();
  if (!reader) return normalizeImage(await response.blob(),maxBytes);
  const chunks=[];let total=0;
  try {
    for (;;) {
      const {done,value}=await reader.read();if(done)break;
      total+=value.byteLength;
      if(total>maxBytes) {
        await reader.cancel().catch(()=>{});
        throw failure(`配图已下载 ${mib(total)} MiB，超过 ${mib(maxBytes)} MiB 下载上限`, 'image_too_large', {sizeBytes:total});
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  return normalizeImage(new Blob(chunks,{type:response.headers.get('content-type') || ''}),maxBytes);
}

export async function downloadImage(url, {safeUrl, fetcher=fetch, maxBytes=MAX_IMAGE_BYTES,
  timeoutMs=IMAGE_TIMEOUT_MS, delay=ms=>new Promise(resolve=>setTimeout(resolve,ms))} = {}) {
  if (!safeUrl?.(url)) throw failure('配图地址不在允许的来源内','image_source');
  for (let attempt=0;attempt<2;attempt++) {
    const controller=new AbortController();
    const timer=setTimeout(()=>controller.abort(),timeoutMs);
    let retry=false;
    try {
      const response=await fetcher(url,{credentials:'omit',referrerPolicy:'no-referrer',signal:controller.signal,
        ...(attempt ? {cache:'reload'} : {})});
      if (!safeUrl(response.url)) {
        await response.body?.cancel().catch(()=>{});
        throw failure('配图重定向到不受支持的来源','image_source');
      }
      if (!response.ok) {
        await response.body?.cancel().catch(()=>{});
        throw failure(`配图下载失败：HTTP ${response.status}`,'image_http',{status:response.status});
      }
      return await readLimited(response,maxBytes);
    } catch (error) {
      const aborted=controller.signal.aborted || ['AbortError','TimeoutError'].includes(error.name);
      const transient=aborted || error instanceof TypeError || error.code==='image_http' && error.status>=500;
      retry=attempt===0 && transient;
      if (!retry) {
        if(aborted)throw failure(`配图下载超时（${Math.round(timeoutMs/1000)}秒），请稍后重试`,'image_timeout');
        if(error instanceof TypeError)throw failure('配图下载网络异常，请稍后重试','image_network');
        throw error;
      }
    } finally { clearTimeout(timer); }
    if(retry)await delay(1000);
  }
}
