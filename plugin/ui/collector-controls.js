// Cached login/verification state is advisory. The collector checks the actual
// session when starting; a stale label must not permanently disable collection.
export function collectorControls(snapshot, submitting = false) {
  const active = ['running','cancelling'].includes(snapshot?.job?.state);
  const busy = submitting || active || !snapshot;
  const enabled = (snapshot?.accounts || []).some(account => account.enabled !== false);
  return {
    busy,
    collectDisabled: busy || !enabled,
    exportDisabled: busy || !enabled || !snapshot?.has_index,
    newTaskDisabled: busy,
    hint: busy ? (active ? '任务正在进行，请先停止任务并等待结束' : '正在准备，请稍候')
      : !enabled ? '请先添加并勾选要抓取的公众号'
      : snapshot?.session?.state !== 'ready' ? '点击抓取时会重新检查登录；需要扫码或验证时将提示你处理' : '',
  };
}
