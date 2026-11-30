import { callBlueprint } from './blueprint-client.js';
import { asNativePlan } from './bridge-import.js';
import { normalizeArticleMetadata, writeArticleMetadataInPage } from './article-metadata.js';
import { saveNewArticleInPage } from './save-new-article.js';
import { PAYLOAD_KEY } from './import-state.js';
import { logger } from './diagnostics.js';

const id = location.hash.slice(1);
const diag = logger('xiumi', () => ({ runId: id }));
let progressQueue = Promise.resolve();
let percent = 0;
function progress(p) {
  percent = Math.max(percent, Math.min(99, p.percent));
  document.getElementById('status').textContent = p.stage + (p.imageIndex && p.total > 0 ? ` ${p.imageIndex}/${p.total}` : '');
  document.getElementById('progress').value = percent;
  progressQueue = progressQueue.then(() => chrome.runtime.sendMessage({ action: 'native-import-progress', id, progress: p }))
    .catch(error => { void diag.warn('import.progress-unavailable', { reason: error.message }); });
}
async function run() {
  const ready = await chrome.runtime.sendMessage({ action: 'native-import-ready', id });
  if (!ready?.ok) throw new Error(ready?.message || '导入任务不可用');
  const job = ready.job;
  const saved = (await chrome.storage.local.get(PAYLOAD_KEY))[PAYLOAD_KEY];
  if (saved?.id !== id) throw new Error('导入文件已失效，请重新选择');
  const selected = saved.selected;
  const plan = asNativePlan({ schema: 'xiumi-bridge/v4', mode: 'native-layout', nativeLayout: selected.packet });
  if (!plan) throw new Error('请选择原生排版导入包（.xiumi.json）');
  const article = { ...normalizeArticleMetadata(selected.article), author: '大信科' };
  if (!Object.hasOwn(article, 'sourceUrl')) article.sourceUrl = '';
  void diag.info('import.started', { components: plan.sequence.length });
  // Pin all injections to this document and this editor model, including the final
  // metadata/save steps. A refresh or a switch to another draft must end this task.
  const [bound] = await chrome.scripting.executeScript({ target: { tabId: job.tabId }, world: 'MAIN',
    func: (id, href) => {
      if (location.href !== href) return { ok: false, message: '目标稿件已切换，请重新导入' };
      if (window.__opslionNativeBlueprintBusy_v1) return { ok: false, message: '另一次导入尚未完成' };
      const ng = window.angular;
      const injector = ng?.element(document.body).injector() || ng?.element(document.documentElement).injector();
      const comp = injector?.get('tnScrolledPageManager').getActivePage()?.find('.tn-page-inst').compInst()?.comp;
      if (!comp) return { ok: false, message: '秀米编辑器尚未初始化' };
      window.__opslionImportTarget_v1 = { id, href, comp };
      return { ok: true };
    }, args: [id, job.url] });
  if (!bound?.result?.ok) throw new Error(bound?.result?.message || '无法连接秀米编辑器');
  const target = { tabId: job.tabId, documentIds: [bound.documentId] };
  const result = await callBlueprint(job.tabId, { plan, importJob: id }, 'apply', progress, bound.documentId);
  progress({ stage: '正文模块已写入', percent: 86 });
  void diag.info('import.applied', { durationMs: Date.now() - job.startedAt, images: result.uploadedImages });
  progress({ stage: '正在填写标题、摘要等图文信息', percent: 90 });
  const [metaResponse] = await chrome.scripting.executeScript({ target, world: 'MAIN',
    func: writeArticleMetadataInPage, args: [article, id] });
  if (!metaResponse?.result?.ok) throw new Error(`图文信息填写失败：${metaResponse?.result?.message || '无法连接编辑器'}，请检查稿件并手动保存`);
  void diag.info('article.filled');
  if (/#\/paper\/for\/\d+/.test(job.url)) return '导入完成，请保存';
  progress({ stage: '正在保存秀米稿件，请稍候', percent: 95 });
  try {
    const [saveResponse] = await chrome.scripting.executeScript({ target, world: 'MAIN', func: saveNewArticleInPage, args: [id] });
    if (!saveResponse?.result?.ok) throw new Error(saveResponse?.result?.message || '未取得新稿件 ID');
    void diag.info('save.completed', { durationMs: Date.now() - job.startedAt });
  } catch (error) {
    throw new Error(`保存失败：${error.message || error}，请在秀米手动保存`);
  }
  return '导入完成';
}
let state = 'complete', message;
try { message = await run(); }
catch (error) {
  state = 'error'; message = error.message || '导入失败';
  await diag.error('import.failed', error);
}
await progressQueue;
// The coordinator persists the outcome before closing this task tab.
const finished = await chrome.runtime.sendMessage({ action: 'native-import-finish', id, state, message }).catch(() => null);
if (finished && !finished.ok) {
  // A restored/reloaded task page must not rerun an old import.
  const tab = await chrome.tabs.getCurrent();
  if (tab?.id) await chrome.tabs.remove(tab.id);
}
