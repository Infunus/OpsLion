/** Observe metadata-only progress from an injected function. No article data is stored. */
export async function runWithPageProgress(tabId, func, args, onProgress, target = { tabId }) {
  if (typeof onProgress !== 'function') {
    return chrome.scripting.executeScript({ target, world: 'MAIN', func, args });
  }
  const token = crypto.randomUUID();
  let active = true, timer, previous = '';
  const poll = async () => {
    try {
      const [row] = await chrome.scripting.executeScript({ target, world: 'MAIN',
        func: key => {
          const value = window.__opslionImportProgress_v1;
          return value?.token === key ? value : null;
        }, args: [token] });
      const p = row?.result;
      if (active && p && typeof p.stage === 'string' && Number.isFinite(p.percent)) {
        const value = { stage: p.stage.slice(0, 160), percent: Math.max(0, Math.min(99, p.percent)),
          completed: Number.isFinite(p.completed) ? p.completed : undefined,
          imageIndex: Number.isFinite(p.imageIndex) ? p.imageIndex : undefined,
          total: Number.isFinite(p.total) ? p.total : undefined };
        const key = JSON.stringify(value);
        if (key !== previous) { previous = key; onProgress(value); }
      }
    } catch { /* Progress observation must not interrupt the import itself. */ }
    if (active) timer = setTimeout(poll, 300);
  };
  timer = setTimeout(poll, 0);
  try {
    return await chrome.scripting.executeScript({ target, world: 'MAIN', func, args: [...args, token] });
  } finally {
    active = false;
    clearTimeout(timer);
    await chrome.scripting.executeScript({ target, world: 'MAIN',
      func: key => {
        if (window.__opslionImportProgress_v1?.token === key) delete window.__opslionImportProgress_v1;
      }, args: [token] }).catch(() => {});
  }
}
