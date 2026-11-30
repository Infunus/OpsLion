// Only extension-owned pages can request opening the collector. No website messaging API.
import { logger } from './diagnostics.js';
import './import-jobs.js';
const diag = logger('background');
let opening;
chrome.runtime.onMessage.addListener((message,sender,reply)=>{
  if(sender.id!==chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL('')) || message?.action!=='open-collector')return;
  opening ||= (async()=>{
    const url=chrome.runtime.getURL('collector.html');
    const contexts=await chrome.runtime.getContexts({contextTypes:['TAB'],documentUrls:[url]});const existing=contexts[0];
    if(existing) {await chrome.tabs.update(existing.tabId,{active:true});await chrome.windows.update(existing.windowId,{focused:true});}
    else await chrome.tabs.create({url});
  })().finally(()=>{opening=null;});
  void opening.then(async () => { await diag.info('collector.opened'); reply({ok:true}); }, async error => { await diag.error('collector.open-failed',error); reply({ok:false,message:error.message}); });
  return true;
});
