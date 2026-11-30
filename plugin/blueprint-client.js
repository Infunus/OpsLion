import { nativeBlueprintInPage } from "./blueprint-runtime.js";
import { runWithPageProgress } from "./import-progress.js";
// Chunk size is a TRANSPORT threshold, not a content-size limit.
const CHUNK = 768 * 1024;
export async function callBlueprint(tabId, request, action, onProgress, documentId) {
  const serialized = JSON.stringify(request);
  const target = { tabId, ...(documentId ? { documentIds: [documentId] } : {}) };
  let argument = serialized;
  if (serialized.length > CHUNK) {
    const token = crypto.randomUUID();
    const parts = Math.ceil(serialized.length / CHUNK);
    // Stage large payloads in the MAIN world in manageable chunks.
    // Each call is awaited so the page cannot process a partial buffer.
    try {
      for (let index = 0; index < parts; index++) {
        const fragment = serialized.slice(index * CHUNK, (index + 1) * CHUNK);
        const [row] = await chrome.scripting.executeScript({ target, world: "MAIN",
          func: (key, i, n, value, importJob) => {
            const field = "__opslionStagedNativeRequest_v1";
            if (i === 0) window[field] = { token: key, total: n, parts: new Array(n), href: location.href, importJob };
            const stage = window[field];
            if (!stage || stage.token !== key || stage.total !== n || stage.href !== location.href
                || i < 0 || i >= n || typeof stage.parts[i] !== "undefined") return false;
            stage.parts[i] = value;
            return true;
          }, args: [token, index, parts, fragment, request.importJob || null] });
        if (row?.result !== true) throw new Error(`大文件分片传输失败（${index + 1}/${parts}）`);
        onProgress?.({ stage: '正在传输排版文件（分片）', completed: index + 1, total: parts, percent: 3 + 9 * (index + 1) / parts });
      }
      argument = { __opslionStagedToken: token };
    } catch (error) {
      await chrome.scripting.executeScript({ target, world: "MAIN", func: (key) => {
        if (window.__opslionStagedNativeRequest_v1?.token === key) delete window.__opslionStagedNativeRequest_v1;
      }, args: [token] }).catch(() => {});
      throw error;
    }
  }
  onProgress?.({ stage: '正在检查模板和目标稿件', percent: 13 });
  const [result] = await runWithPageProgress(tabId, nativeBlueprintInPage, [argument, action], onProgress, target);
  if (!result?.result) throw new Error("无法连接秀米的原生组件模型，请检查编辑页是否加载完成");
  let response = result.result;
  if (response.largeResponse) {
    const chunks = [];
    try {
      for (let i = 0; i < response.total; i++) {
        const [row] = await chrome.scripting.executeScript({ target, world: "MAIN",
          func: (token, index, size) => {
            const stage = window.__opslionNativeCapture_v1;
            if (!stage || stage.token !== token || stage.href !== location.href) return null;
            const piece = stage.payload.slice(index * size, (index + 1) * size);
            if (index === Math.ceil(stage.payload.length / size) - 1) delete window.__opslionNativeCapture_v1;
            return piece;
          }, args: [response.token, i, CHUNK] });
        if (typeof row?.result !== "string") throw new Error(`大模板分片接收失败（${i + 1}/${response.total}）`);
        chunks.push(row.result);
      }
      response = JSON.parse(chunks.join(""));
    } catch (error) {
      await chrome.scripting.executeScript({ target, world: "MAIN", func: (key) => {
        if (window.__opslionNativeCapture_v1?.token === key) delete window.__opslionNativeCapture_v1;
      }, args: [response.token] }).catch(() => {});
      throw error;
    }
  }
  if (!response.ok) throw new Error(response.message || "原生模板操作失败");
  return response;
}
export function exportJson(value, filename) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: "application/json;charset=utf-8" }));
  const a = document.createElement("a"); a.href = url; a.download = filename; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
