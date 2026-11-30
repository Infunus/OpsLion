import { inReader, loginFrameQr } from './page-api.js';
import { get, put } from './store.js';
import { logger } from '../diagnostics.js';
const diag = logger('collector');
const READER_TAB_KEY = 'opslion-reader-tab';
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export function safeReader(value) {
  try { const u = new URL(value); return u.origin === 'https://weread.qq.com' && !u.username && !u.password && (/^\/web\/mp\/reader\/[a-z\d]+$/i.test(u.pathname) || u.pathname === '/') ? u.href : null; } catch { return null; }
}
export function safeVerification(value) {
  try { const u = new URL(value); return u.origin === 'https://weread.qq.com' && !u.username && !u.password && (u.pathname === '/' || u.pathname.startsWith('/web/')) ? u.href : null; } catch { return null; }
}
async function call(tabId, action, args) {
  // Bound the injection too: a frozen or closed tab must not hang the job forever.
  let timer;
  try {
    return await Promise.race([
      chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: inReader, args: [action, args || {}] }).then(rows => { if (!rows[0]?.result) throw new Error('无法读取微信读书页面'); return rows[0].result; }),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('阅读页响应超时，请保持页面打开后继续')),35000);}),
    ]);
  } finally { clearTimeout(timer); }
}
export class BrowserTransport {
  constructor(cancelled = () => false) { this.cancelled = cancelled; this.lastRequest = 0; }
  async tab(url, active = false) {
    if (!safeReader(url)) throw new Error('无效的阅读入口');
    let tab = await this.ownedTab();
    if (!tab) {
      const collector = await chrome.tabs.getCurrent();
      tab = await chrome.tabs.create({ url, active: false, ...(collector?.id ? {windowId:collector.windowId,openerTabId:collector.id} : {}) });
      await chrome.storage.session.set({[READER_TAB_KEY]:{id:tab.id,returnTabId:collector?.id}});
    }
    this.tabId = tab.id;
    if (!active) await this.background();
    if ((tab.pendingUrl || tab.url) !== url) await chrome.tabs.update(tab.id,{url});
    if (active) await this.foreground();
    await chrome.tabs.update(tab.id,{autoDiscardable:false});
    await put('meta','readerTab',tab.id);
    const start=Date.now();
    while (Date.now()-start<90000) {
      if (await this.cancelled()) throw Object.assign(new Error('已停止'),{code:'cancelled'});
      const current=await chrome.tabs.get(tab.id);
      if (current.status==='complete') {
        const probe=await call(tab.id,'probe');
        if (probe.code==='verification') await this.challenge(probe);
        if (probe.ok && probe.ready) return tab.id;
      }
      await sleep(500);
    }
    throw new Error('阅读入口在 90 秒内未加载完成，请打开阅读页面后继续');
  }
  async challenge(result) {
    const url=safeVerification(result.verificationUrl);
    if (url) await chrome.tabs.update(this.tabId,{url});
    await this.foreground();
    const tab=await chrome.tabs.get(this.tabId);
    await put('meta','verification',{tabId:this.tabId,url:url || tab.url});
    throw Object.assign(new Error('已打开当前浏览器的验证页面，请在完成验证后点击继续上次任务'),{code:'verification',browser_opened:true});
  }
  async request(action,args = {}) {
    const elapsed=Date.now()-this.lastRequest;
    if (elapsed<3000) await sleep(3000-elapsed);
    if (await this.cancelled()) throw Object.assign(new Error('已停止'),{code:'cancelled'});
    const probe=await call(this.tabId,'probe');if (probe.code==='verification') await this.challenge(probe);
    this.lastRequest=Date.now();
    const result=await call(this.tabId,action,args);
    const usage=await get('meta','usage') || {used:0,runs:0};usage.used++;await put('meta','usage',usage);
    if (result.code==='verification') await this.challenge(result);
    if (!result.ok) {
      const error = Object.assign(new Error(result.error || '微信读书接口返回异常'), { code: result.code });
      void diag.warn('reader.request-failed', { operation: action, code: result.code || 'unknown', jobId: this.jobId }, error);
      throw error;
    }
    return result;
  }
  async loginProbe() {
    const result=await call(this.tabId,'login');if(result.code==='verification')await this.challenge(result);
    if(result.state==='frame') {
      const frames=await chrome.scripting.executeScript({target:{tabId:this.tabId,allFrames:true},func:loginFrameQr}).catch(()=>[]);
      const data=frames.find(row=>typeof row.result==='string' && row.result.startsWith('data:image/'))?.result;
      if(data)return {ok:true,state:'qr',data};
    }
    return result;
  }
  // Session ownership prevents stale IDs from targeting tabs after a browser restart.
  async ownedTab() {
    const saved = (await chrome.storage.session.get(READER_TAB_KEY))[READER_TAB_KEY];
    if (!Number.isInteger(saved?.id) || this.tabId && this.tabId !== saved.id) return null;
    const tab = await chrome.tabs.get(saved.id).catch(()=>null);
    return tab && safeVerification(tab.pendingUrl || tab.url) ? tab : null;
  }
  async foreground() {
    const tab = await this.ownedTab();
    if (!tab) throw new Error('阅读页面已关闭，请重试');
    this.tabId = tab.id;
    if (!tab.active) {
      const [previous] = await chrome.tabs.query({windowId:tab.windowId,active:true});
      const saved = (await chrome.storage.session.get(READER_TAB_KEY))[READER_TAB_KEY];
      await chrome.storage.session.set({[READER_TAB_KEY]:{...saved,returnTabId:previous?.id}});
    }
    await chrome.tabs.update(tab.id,{active:true});
    await chrome.windows.update(tab.windowId,{focused:true});
  }
  async background() {
    const tab = await this.ownedTab();
    if (!tab?.active) return;
    const collector = await chrome.tabs.getCurrent();
    const saved = (await chrome.storage.session.get(READER_TAB_KEY))[READER_TAB_KEY];
    const previous = Number.isInteger(saved?.returnTabId) ? await chrome.tabs.get(saved.returnTabId).catch(()=>null) : null;
    const target = collector?.windowId === tab.windowId ? collector : previous;
    if (target?.id !== tab.id && target?.windowId === tab.windowId) await chrome.tabs.update(target.id,{active:true});
  }
  async close() {
    const tab = await this.ownedTab();
    if (!tab) return;
    await chrome.tabs.remove(tab.id);
    await chrome.storage.session.remove(READER_TAB_KEY);
    if (await get('meta','readerTab') === tab.id) await put('meta','readerTab',null);
    const verification = await get('meta','verification');
    if (verification?.tabId === tab.id) await put('meta','verification',null);
    this.tabId = null;
  }
  async release() {
    const tab = await this.ownedTab();
    if (tab) await chrome.tabs.update(tab.id,{autoDiscardable:true});
  }
  async show() {
    const tab = await this.ownedTab();
    if (tab) { this.tabId=tab.id;await this.foreground(); }
    else await this.tab('https://weread.qq.com/',true);
  }
}
