/** Coordinate a tab-owned import. Only small status records live in session storage;
 * the task page owns the long-running scripting calls, independent of popup/SW lifetime. */
import { logger } from './diagnostics.js';
import { JOB_KEY, PAYLOAD_KEY } from './import-state.js';
const diag = logger('xiumi');
const taskUrl = () => chrome.runtime.getURL('import-task.html');
const active = job => job?.state === 'running';
let queue = Promise.resolve();
function serial(fn) {
  const result = queue.then(fn);
  queue = result.catch(() => {});
  return result;
}
const read = async () => (await chrome.storage.session.get(JOB_KEY))[JOB_KEY] || null;
const write = async job => {
  const next = { ...job, revision: (job.revision || 0) + 1 };
  await chrome.storage.session.set({ [JOB_KEY]: next });
  return next;
};
async function taskTab(job) {
  if (!job?.runnerTabId) return null;
  // Own extension URLs are not exposed by tabs.get without the broad tabs permission.
  const contexts = await chrome.runtime.getContexts({ contextTypes: ['TAB'], documentUrls: [`${taskUrl()}#${job.id}`] });
  return contexts.find(context => context.tabId === job.runnerTabId) || null;
}
async function cleanup(job) {
  // Cancelling this token also prevents a detached page-world upload from inserting later.
  await chrome.scripting.executeScript({ target: { tabId: job.tabId }, world: 'MAIN',
    func: id => {
      if (window.__opslionImportTarget_v1?.id === id) {
        delete window.__opslionImportTarget_v1;
        delete window.__opslionImportProgress_v1;
      }
      if (window.__opslionStagedNativeRequest_v1?.importJob === id) delete window.__opslionStagedNativeRequest_v1;
    }, args: [job.id] }).catch(() => {});
  if (typeof job.autoDiscardable === 'boolean')
    await chrome.tabs.update(job.tabId, { autoDiscardable: job.autoDiscardable }).catch(() => {});
  await chrome.storage.local.remove(PAYLOAD_KEY);
  if (await taskTab(job)) await chrome.tabs.remove(job.runnerTabId).catch(() => {});
  else if (job.runnerTabId) await chrome.tabs.update(job.runnerTabId, { autoDiscardable: true }).catch(() => {});
}
async function finish(job, state, message) {
  const done = await write({ ...job, state, message, updatedAt: Date.now(),
    ...(state === 'complete' ? { progress: { stage: message, percent: 100 } } : {}) });
  await cleanup(done);
  return done;
}
async function reconcile() {
  const job = await read();
  if (!active(job)) return job;
  if (!await taskTab(job)) {
    const runner = job.runnerTabId && await chrome.tabs.get(job.runnerTabId).catch(() => null);
    if (runner && !job.claimed && Date.now() - job.startedAt < 15000) return job;
    return finish(job, 'error', '导入任务已关闭，请检查秀米稿件后重试');
  }
  const target = await chrome.tabs.get(job.tabId).catch(() => null);
  if (!target) return finish(job, 'error', '秀米编辑页已关闭，请重新打开后导入');
  return job;
}
async function start(tabId, cacheId) {
  const previous = await reconcile();
  if (active(previous)) return previous;
  const tab = Number.isInteger(tabId) ? await chrome.tabs.get(tabId)
    : (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0];
  if (!tab?.id) throw new Error('请先打开秀米图文编辑页');
  tabId = tab.id;
  if (!/^https:\/\/xiumi\.us\/.*#\/paper\//.test(tab.url || '')) throw new Error('请先打开秀米图文编辑页');
  const selected = (await chrome.storage.local.get('lastImportPacket')).lastImportPacket;
  if (selected?.kind !== 'native' || !selected.packet) throw new Error('请先选择导入文件');
  if (!cacheId || selected.cacheId !== cacheId) throw new Error('导入文件已更新，请重新选择');
  let job = { id: crypto.randomUUID(), state: 'running', tabId, url: tab.url,
    autoDiscardable: tab.autoDiscardable, filename: selected.filename, cacheId,
    startedAt: Date.now(), updatedAt: Date.now(), progress: { stage: '正在连接秀米编辑器', percent: 1 } };
  await chrome.storage.local.set({ [PAYLOAD_KEY]: { id: job.id, selected } });
  job = await write(job);
  try {
    await chrome.tabs.update(tabId, { autoDiscardable: false });
    const runner = await chrome.tabs.create({ url: `${taskUrl()}#${job.id}`, active: false, windowId: tab.windowId });
    job.runnerTabId = runner.id;
    await chrome.tabs.update(runner.id, { autoDiscardable: false });
    return await write(job);
  } catch (error) {
    await finish(job, 'error', `导入启动失败：${error.message}`);
    throw error;
  }
}
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL(''))) return;
  const action = message?.action;
  if (!['native-import-start', 'native-import-status', 'native-import-ready', 'native-import-progress', 'native-import-finish'].includes(action)) return;
  const fromPopup = sender.url === chrome.runtime.getURL('popup.html');
  if (['native-import-start', 'native-import-status'].includes(action) && !fromPopup) return;
  void serial(async () => {
    if (action === 'native-import-start') return start(message.tabId, message.cacheId);
    if (action === 'native-import-status') return reconcile();
    const job = await read();
    if (!active(job) || job.id !== message.id || sender.tab?.id !== job.runnerTabId
        || sender.url !== `${taskUrl()}#${job.id}`) throw new Error('导入任务已结束');
    if (action === 'native-import-ready') {
      if (job.claimed) throw new Error('导入任务已经启动');
      return write({ ...job, claimed: true });
    }
    if (action === 'native-import-progress') {
      const p = message.progress;
      if (!p || typeof p.stage !== 'string' || !Number.isFinite(p.percent)) throw new Error('导入进度无效');
      return write({ ...job, updatedAt: Date.now(), progress: {
        stage: p.stage.slice(0, 200), percent: Math.max(job.progress.percent, Math.min(99, p.percent)),
        ...(Number.isFinite(p.imageIndex) && p.total > 0 ? { imageIndex: p.imageIndex, total: p.total } : {}),
      } });
    }
    if (!['complete', 'error'].includes(message.state)) throw new Error('导入结果无效');
    return finish(job, message.state, String(message.message || '导入结束').slice(0, 600));
  }).then(job => reply({ ok: true, job }), error => reply({ ok: false, message: error.message }));
  return true;
});
chrome.tabs.onRemoved.addListener(tabId => {
  void serial(async () => {
    const job = await read();
    if (!active(job) || ![job.tabId, job.runnerTabId].includes(tabId)) return;
    const message = tabId === job.tabId ? '秀米编辑页已关闭，请重新打开后导入' : '导入任务已关闭，请检查秀米稿件后重试';
    await diag.error('import.interrupted', new Error(message), { runId: job.id });
    await finish(job, 'error', message);
  }).catch(error => { void diag.error('import.cleanup-failed', error); });
});
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status !== 'loading') return;
  void serial(async () => {
    const job = await read();
    if (active(job) && job.claimed && job.runnerTabId === tabId)
      await finish(job, 'error', '导入任务页已刷新或跳转，请检查秀米稿件后重试');
  }).catch(error => { void diag.error('import.cleanup-failed', error); });
});
chrome.runtime.onStartup.addListener(() => {
  // Session state is intentionally not resumed across a browser restart.
  void serial(async () => { if (!active(await read())) await chrome.storage.local.remove(PAYLOAD_KEY); })
    .catch(error => { void diag.error('import.cleanup-failed', error); });
});
