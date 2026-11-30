/**
 * OpsLion error-report journal. The normal UI is silent; actual failures create
 * a pending report marker. Logs persist locally in the extension's IndexedDB.
 * The two report sources are 'xiumi' (including background) and 'collector'.
 */
const DATABASE = 'opslion-diagnostics';
const STORE = 'events';
const MAX_EVENTS = 600;
const MAX_DAYS = 14;
const REPORT_TIMEOUT = 48 * 60 * 60 * 1000;
const PENDING_PREFIX = 'opslion-pending-error-';
let dbPromise;

function database() {
  if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE))
        request.result.createObjectStore(STORE, { keyPath: 'id', autoIncrement: true });
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); dbPromise = null; };
      resolve(db);
    };
    request.onerror = () => reject(request.error || new Error('诊断数据库打开失败'));
    request.onblocked = () => reject(new Error('诊断数据库被其他页面阻塞'));
  }).catch(error => { dbPromise = null; throw error; });
  return dbPromise;
}

export function redact(value, limit = 350) {
  return String(value ?? '')
    .replace(/data:[a-z\d+.-]+\/[a-z\d+.-]+[;,][^\s"'<>]*/gi, '[内嵌数据]')
    .replace(/(?:https?:\/\/|chrome-extension:\/\/|file:\/\/)[^\s"'<>)]*/gi, '[链接]')
    .replace(/\b(?:bearer|authorization|cookie|set-cookie|token|password|passwd|secret|session|sid|key|credential)\s*[:=]\s*[^\s,;]+/gi, '[敏感字段]')
    .replace(/[A-Za-z0-9+/=_-]{90,}/g, '[长数据]')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, ' ')
    .slice(0, limit);
}

const STRING_KEYS = new Set(['stage','kind','format','code','operation','state','reason','tabType','jobId','runId']);
const NUMBER_KEYS = new Set(['sizeBytes','durationMs','components','images','total','completed','count','attempt']);
function cleanDetails(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return {};
  const clean = {};
  for (const [key, value] of Object.entries(data)) {
    if (NUMBER_KEYS.has(key) && typeof value === 'number' && Number.isFinite(value)) clean[key] = Math.round(value);
    else if (STRING_KEYS.has(key) && typeof value === 'string') clean[key] = redact(value, 90);
  }
  return clean;
}
function errorInfo(error) {
  if (!error) return undefined;
  return {
    name: redact(error.name || 'Error', 60),
    message: redact(error.message || String(error), 400),
    code: error.code == null ? undefined : redact(error.code, 90),
    stack: error.stack ? redact(error.stack, 1200) : undefined,
  };
}
function sourceForArea(area) { return area === 'collector' || area === 'collector-ui' ? 'collector' : 'xiumi'; }
function pendingKey(source) { return PENDING_PREFIX + source; }

/** A failed journal write must never cause the real operation to fail. */
export async function logEvent(area, action, level = 'info', detail = {}, error) {
  try {
    const db = await database();
    const event = {
      time: new Date().toISOString(),
      area: redact(area, 40), action: redact(action, 80),
      level: ['info','warn','error'].includes(level) ? level : 'info',
      detail: cleanDetails(detail),
      ...(error ? { error: errorInfo(error) } : {}),
    };
    await new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      const store = tx.objectStore(STORE);
      store.add(event);
      const count = store.count();
      count.onsuccess = () => {
        let overflow = Math.max(0, count.result - MAX_EVENTS);
        const cutoff = Date.now() - MAX_DAYS * 86400000;
        const cursorRequest = store.openCursor();
        cursorRequest.onsuccess = () => {
          const cursor = cursorRequest.result;
          if (!cursor) return;
          if (overflow > 0 || Date.parse(cursor.value.time) < cutoff) {
            cursor.delete(); if (overflow > 0) overflow--;
          }
          cursor.continue();
        };
      };
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error || new Error('写入诊断日志失败'));
      tx.onabort = () => reject(tx.error || new Error('诊断日志事务已取消'));
    });
    // Report marker is metadata-only: it never includes article content or error text.
    if (event.level === 'error') {
      const source = sourceForArea(event.area);
      const pending = {
        id: crypto.randomUUID(), source, area: event.area, action: event.action,
        time: event.time, runId: event.detail.runId || null, jobId: event.detail.jobId || null,
      };
      await chrome.storage.local.set({ [pendingKey(source)]: pending });
    }
    return true;
  } catch (failure) {
    console.warn('[OpsLion diagnostics] logging unavailable:', failure?.message || failure);
    return false;
  }
}

/** Context makes the entire capture/import share a run ID, without threading it through every call. */
export function logger(area, context = () => ({})) {
  const details = value => ({ ...(typeof context === 'function' ? context() : {}), ...(value || {}) });
  return {
    info: (action, detail) => logEvent(area, action, 'info', details(detail)),
    warn: (action, detail, error) => logEvent(area, action, 'warn', details(detail), error),
    error: (action, error, detail) => logEvent(area, action, 'error', details(detail), error),
  };
}

export async function readEvents() {
  const db = await database();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readonly');
    const result = [];
    const request = tx.objectStore(STORE).openCursor(null, 'prev');
    request.onsuccess = () => {
      const cursor = request.result;
      if (cursor && result.length < MAX_EVENTS) { result.push(cursor.value); cursor.continue(); }
      else resolve(result);
    };
    request.onerror = () => reject(request.error || new Error('读取日志失败'));
    tx.onabort = () => reject(tx.error || new Error('读取日志中断'));
  });
}

export async function clearEvents() {
  const db = await database();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).clear();
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error || new Error('清理日志失败'));
  });
  await chrome.storage.local.remove([pendingKey('xiumi'), pendingKey('collector')]);
}

export async function getPendingReport(source) {
  const keys = source ? [pendingKey(source)] : [pendingKey('xiumi'), pendingKey('collector')];
  const saved = await chrome.storage.local.get(keys);
  const pending = keys.map(key => saved[key])
    .filter(item => item && Number.isFinite(Date.parse(item.time)) && Date.now() - Date.parse(item.time) < REPORT_TIMEOUT)
    .sort((a,b) => Date.parse(b.time) - Date.parse(a.time));
  return pending[0] || null;
}

export function reportEvents(events, marker) {
  const errorAt = Date.parse(marker.time);
  if (marker.runId) return events.filter(e => e.detail?.runId === marker.runId);
  if (marker.jobId) return events.filter(e => e.detail?.jobId === marker.jobId);
  // For errors before a task ID exists, provide the preceding five minutes of
  // the same subsystem, not the complete history from unrelated jobs.
  return events.filter(e => sourceForArea(e.area) === marker.source &&
    Date.parse(e.time) >= errorAt - 5 * 60000 && Date.parse(e.time) <= errorAt + 60000);
}
function downloadJson(data, filename) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type:'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.style.display = 'none';
  document.body.append(a);
  try { a.click(); } finally { a.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000); }
}

/** A single click downloads the current failed operation, not all prior logs. */
export async function downloadPendingReport(source) {
  const marker = await getPendingReport(source);
  if (!marker) throw new Error('没有需要导出的本次错误记录，可在扩展程序选项中导出历史日志');
  const events = reportEvents(await readEvents(), marker).reverse();
  if (!events.length) throw new Error('本次错误日志尚未写入本地，请稍后重试');
  const report = {
    schema: 'opslion-error-report/v2', generatedAt: new Date().toISOString(),
    extensionVersion: chrome.runtime.getManifest().version,
    error: { source: marker.source, action: marker.action, time: marker.time },
    eventCount: events.length, events,
  };
  const filename = `OpsLion-error-${marker.source}-${marker.time.replace(/[:.]/g, '-')}.json`;
  downloadJson(report, filename);
  // Do not delete newer failures that were recorded while preparing the download.
  const key = pendingKey(marker.source);
  const current = (await chrome.storage.local.get(key))[key];
  if (current?.id === marker.id) await chrome.storage.local.remove(key);
  return { filename, count: events.length };
}

/** Historical recovery is available via the extension details > Options page. */
export async function downloadHistory() {
  const events = (await readEvents()).reverse();
  const filename = `OpsLion-history-${new Date().toISOString().slice(0,10)}.json`;
  downloadJson({ schema:'opslion-error-history/v2', generatedAt:new Date().toISOString(),
    extensionVersion:chrome.runtime.getManifest().version, eventCount:events.length, events }, filename);
  return { filename, count:events.length };
}
