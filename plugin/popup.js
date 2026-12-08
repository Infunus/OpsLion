import { callBlueprint, exportJson } from './blueprint-client.js';
import { initialSequence } from './blueprint-core.js';
import { asNativePlan, createNativeBridgePacket } from './bridge-import.js';
import { JOB_KEY } from './import-state.js';
import { logger, getPendingReport, downloadPendingReport } from './diagnostics.js';
import { normalizeArticleMetadata, readArticleMetadataInPage } from './article-metadata.js';
/* global chrome */

const $ = (id) => document.getElementById(id);
let operationId = null;
const diag = logger('xiumi', () => operationId ? { runId: operationId } : {});
let selected = null;
let busy = false;
let importPercent = 0;
const CACHE_KEY = 'lastImportPacket';
let selectionVersion = 0;
const selectionLabel = entry => `${entry.filename}（${entry.packet.sequence.length} 个原生模块）`;
async function cacheSelection() {
  if (!selected) return;
  selected.cacheId ||= crypto.randomUUID();
  try {
    await chrome.storage.local.set({ [CACHE_KEY]: selected });
    void diag.info('cache.saved', { kind: selected.kind });
  } catch (e) {
    await diag.error('cache.save-failed', e);
    status('status', `导入包缓存失败：${e.message || e}`, 'error');
    selected = null;
    throw e;
  }
}
async function restoreCache() {
  const version = selectionVersion;
  try {
    const saved = (await chrome.storage.local.get(CACHE_KEY))[CACHE_KEY];
    if (version !== selectionVersion || selected || !saved) return;
    if (saved.kind !== 'native') return;
    const plan = asNativePlan({ schema: 'xiumi-bridge/v4', mode: 'native-layout', nativeLayout: saved.packet });
    selected = { kind: 'native', packet: plan, filename: saved.filename || '上次导入包', article: normalizeArticleMetadata(saved.article), cacheId: saved.cacheId };
    if (!selected.cacheId) await cacheSelection();
    status('status', `已恢复上次导入包：${selectionLabel(selected)}`, 'ok');
    void diag.info('cache.restored', { kind: selected.kind });
  } catch (e) {
    await diag.error('cache.restore-failed', e);
    status('status', '本地缓存不可用，请重新选择导入包', 'error');
  }
}
let displayedJob = null;
let initializing = true;
function showJob(job) {
  if (!job || (displayedJob?.id === job.id && displayedJob.revision > job.revision)) return;
  if (job.state !== 'running' && job.cacheId !== selected?.cacheId && displayedJob?.id !== job.id) return;
  if (displayedJob?.id !== job.id) importPercent = 0;
  displayedJob = job;
  if (job.state === 'running') {
    setBusy(true);
    importProgress(job.progress);
  } else {
    if (!initializing) setBusy(false);
    if (job.state === 'complete') importComplete(job.message);
    else status('status', job.message, 'error');
  }
}
async function initialize() {
  setBusy(true);
  await restoreCache();
  try {
    const response = await chrome.runtime.sendMessage({ action: 'native-import-status' });
    if (!response?.ok) throw new Error(response?.message || '读取导入任务失败');
    showJob(response.job);
  } catch (error) { status('status', error.message, 'error'); }
  finally { initializing = false; setBusy(displayedJob?.state === 'running'); }
}
void initialize();
function status(id, text, type = '') {
  $(id).textContent = text;
  $(id).className = `status ${type}`;
  if (id === 'status') $('importProgress').hidden = true;
}
function importProgress({ stage, percent, imageIndex, total }) {
  importPercent = Math.max(importPercent, Math.min(99, Math.round(percent)));
  const count = Number.isFinite(imageIndex) && total > 0 ? ` ${imageIndex}/${total}` : '';
  status('status', `${stage}${count}`);
  $('importProgress').value = importPercent;
  $('importProgress').hidden = false;
}
function importComplete(message = '导入完成') {
  status('status', message, 'ok');
  $('importProgress').value = 100;
  $('importProgress').hidden = false;
}
function setBusy(value) {
  busy = value;
  $('capture').disabled = value;
  $('import').disabled = value;
  $('clearCache').disabled = value;
  $('file').disabled = value;
}
function filename(title) {
  return `${String(title || '秀米模板').replace(/[\\/:*?"<>|\x00-\x1f]/g, '-').trim().slice(0, 70) || '秀米模板'}.xiumi.json`;
}
async function currentTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id || !/^https:\/\/xiumi\.us\//i.test(tab.url || '') || !/#\/paper\//.test(tab.url || '')) {
    throw new Error('请先打开秀米图文编辑页');
  }
  return tab;
}
async function loadFile(file) {
  if (!file) return;
  if (busy) return;
  setBusy(true);
  operationId = crypto.randomUUID();
  selectionVersion++;
  selected = null;
  try {
    const data = JSON.parse(await file.text());
    const plan = asNativePlan(data);
    if (!plan) throw new Error('请选择原生排版导入包（.xiumi.json）');
    selected = { kind: 'native', packet: plan, filename: file.name, article: normalizeArticleMetadata(data.article) };
    status('status', `已选择：${selectionLabel(selected)}`, 'ok');
    void diag.info('file.accepted', { kind: selected.kind, sizeBytes: file.size, components: selected.packet.sequence.length });
    await cacheSelection();
  } catch (e) {
    await diag.error('file.invalid', e, { sizeBytes: file.size });
    status('status', `无法读取文件：${e.message}`, 'error');
  } finally { setBusy(displayedJob?.state === 'running'); }
}
$('file').addEventListener('change', async (event) => {
  await loadFile(event.target.files?.[0]);
  event.target.value = '';
});
$('inspectNative').addEventListener('click', async () => {
  if (busy) return;
  setBusy(true);
  try {
    const tab = await currentTab();
    const report = await callBlueprint(tab.id, {}, 'diagnose');
    exportJson(report, '秀米节点诊断.json');
    status('captureStatus', '已下载当前编辑器中的节点位置和图片加载情况', 'ok');
  } catch (error) { status('captureStatus', error.message, 'error'); }
  finally { setBusy(false); }
});
$('capture').addEventListener('click', async () => {
  if (busy) return;
  setBusy(true);
  status('captureStatus', '正在抓取……');
  operationId = crypto.randomUUID();
  const opStarted = performance.now();
  void diag.info('capture.started');
  try {
    const tab = await currentTab();
    const { blueprint } = await callBlueprint(tab.id, {}, 'capture');
    // Header fields are not part of the native component tree. Capture separately.
    let article = null;
    try {
      const [metaResponse] = await chrome.scripting.executeScript({
        target: { tabId: tab.id }, world: 'MAIN', func: readArticleMetadataInPage,
      });
      if (metaResponse?.result?.ok) article = normalizeArticleMetadata(metaResponse.result.article);
    } catch (error) { void diag.warn('article.capture-unavailable', { reason: String(error?.message || error) }); }
    const packet = createNativeBridgePacket({
      schema: 'opslion-native-layout-plan/v1',
      blueprint,
      sequence: initialSequence(blueprint),
    }, tab.title || '秀米模板');
    if (article) packet.article = article;
    exportJson(packet, filename(packet.title));
    selectionVersion++;
    selected = { kind: 'native', packet: packet.nativeLayout, filename: filename(packet.title), article: packet.article || null };
    await cacheSelection();
    status('captureStatus', '已下载排版文件并缓存', 'ok');
    void diag.info('capture.completed', { durationMs: performance.now() - opStarted, components: packet.nativeLayout.sequence.length });
    status('status', `已选择刚抓取的模板：${selectionLabel(selected)}`, 'ok');
  } catch (e) {
    await diag.error('capture.failed', e, { durationMs: performance.now() - opStarted });
    status('captureStatus', e.message || '抓取失败', 'error');
  } finally { setBusy(false); }
});
$('import').addEventListener('click', async () => {
  if (busy) return;
  if (!selected) return status('status', '请先选择导入文件', 'error');
  setBusy(true);
  importPercent = 0;
  importProgress({ stage: '正在连接秀米编辑器', percent: 1 });
  try {
    // Payload is already cached when file selection completes. The small start
    // message transfers ownership immediately; closing the popup has no cancel path.
    const response = await chrome.runtime.sendMessage({ action: 'native-import-start', cacheId: selected.cacheId });
    if (!response?.ok) throw new Error(response?.message || '导入启动失败');
    showJob(response.job);
  } catch (error) {
    await diag.error('import.start-failed', error);
    status('status', error.message || '导入启动失败', 'error');
    setBusy(false);
  }
});

$('clearCache').addEventListener('click', async () => {
  if (busy) return;
  operationId = crypto.randomUUID();
  selectionVersion++;
  selected = null;
  try {
    await chrome.storage.local.remove(CACHE_KEY);
    status('status', '已清除上次导入包，请重新选择文件');
    void diag.info('cache.cleared');
  } catch (e) { await diag.error('cache.clear-failed', e); status('status', `清除缓存失败：${e.message || e}`, 'error'); }
});

$('collector').addEventListener('click', async () => {
  try {
    const result = await chrome.runtime.sendMessage({ action: 'open-collector' });
    if (!result?.ok) throw new Error(result?.message || '采集台打开失败，请重试');
    void diag.info('collector.opened');
  } catch (error) {
    await diag.error('collector.open-failed', error);
    status('status', error.message || '采集台打开失败，请重试', 'error');
  }
});
async function syncErrorReport() {
  try { $('errorReport').hidden = !(await getPendingReport()); }
  catch (error) { console.warn('[OpsLion] error-report state unavailable:', error); }
}
$('exportReport').addEventListener('click', async () => {
  $('exportReport').disabled = true;
  try {
    const { count } = await downloadPendingReport();
    status('status', `已下载本次错误报告（${count} 条日志）`, 'ok');
  } catch (error) {
    status('status', `日志导出失败：${error.message}`, 'error');
  } finally {
    $('exportReport').disabled = false;
    void syncErrorReport();
  }
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes[JOB_KEY]?.newValue) showJob(changes[JOB_KEY].newValue);
  if (area === 'local' && Object.keys(changes).some(key => key.startsWith('opslion-pending-error-'))) void syncErrorReport();
});
void syncErrorReport();
window.addEventListener('unhandledrejection', event => { void diag.error('popup.unhandled-rejection', event.reason); });
window.addEventListener('error', event => { void diag.error('popup.unhandled-error', event.error || new Error(event.message)); });
