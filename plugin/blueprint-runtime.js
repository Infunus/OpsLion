/**
 * Xiumi v5 native blueprint engine, executed in the selected editor's MAIN world.
 * Uses the live Xiumi v5 editor model; the import task invokes Xiumi's save handler after import.
 * Capture: serialize real components, including nested groups, native styles, text, images and metadata.
 * Generate: insert copies into an EMPTY draft (including unsaved #/paper/for/new).
 * No arbitrary HTML->component reconstruction; unknown native structures remain intact.
 */
export async function nativeBlueprintInPage(request = {}, action = "capture", progressToken) {
  const LOCK = "__opslionNativeBlueprintBusy_v1";
  let ownsLock = false;
  const progress = (stage, percent, completed, total, imageIndex) => {
    if (ownsLock && progressToken) window.__opslionImportProgress_v1 = { token: progressToken, stage, percent, completed, total, imageIndex };
  };
  try {
    // Avoid Chrome extension's object-argument serialization changing the native
    // model on its way to the page. The extension sends a JSON string instead.
    if (typeof request === "string") request = JSON.parse(request);
    const fail = (s) => { throw new Error(s); };
    if (request?.__opslionStagedToken) {
      const data = window.__opslionStagedNativeRequest_v1;
      if (!data || data.token !== request.__opslionStagedToken || data.href !== location.href
          || data.parts.length !== data.total || data.parts.some((part) => typeof part !== "string"))
        fail("大文件传输不完整，请重新点击导入");
      delete window.__opslionStagedNativeRequest_v1;
      request = JSON.parse(data.parts.join(""));
    }
    if (location.hostname !== "xiumi.us" || !location.hash.startsWith("#/paper/")) fail("请打开秀米 v5 图文编辑页");
    if (window[LOCK]) fail("另一次导入尚未完成");
    if (action === "apply") { window[LOCK] = true; ownsLock = true; }
    progress('正在检查模板和目标稿件', 15);
    const $ = window.jQuery || window.$, angular = window.angular;
    const injector = angular?.element(document.body).injector() || angular?.element(document.documentElement).injector();
    if (!injector || typeof $ !== "function") fail("秀米编辑器尚未初始化");
    const manager = injector.get("tower").require("editingManager");
    const pages = injector.get("tnScrolledPageManager");
    const active = pages.getActivePage();
    const pageEl = active?.find(".tn-page-inst");
    const pageInst = pageEl?.compInst();
    const rootGroup = pageEl?.find(".tn-comp-slot").cellInst();
    const model = rootGroup?.cellArray;
    const pageStyle = pageInst?.comp?._comp?.style;
    if (!Array.isArray(model) || !pageStyle || !rootGroup?.cellPath || !pageInst?.compPath
        || manager?.config("showType") !== "paper"
        || !["beginBatch", "endBatch", "update", "insert", "remove"].every((k) => typeof manager[k] === "function"))
      fail("没有找到兼容的秀米 v5 原生编辑接口，未修改稿件");
    const paperId = () => {
      const id = location.hash.match(/\/paper\/for\/(\d+)/)?.[1] || "";
      return /^[1-9]\d*$/.test(id) ? id : "";
    };
    const initialPaper = paperId();
    const matchesImportJob = () => !request.importJob || (
      window.__opslionImportTarget_v1?.id === request.importJob
      && window.__opslionImportTarget_v1.href === location.href
      && window.__opslionImportTarget_v1.comp === pageInst.comp);
    if (!matchesImportJob()) fail('目标稿件已切换，请重新导入');
    const dialog = () => [...document.querySelectorAll('.modal,[role="dialog"]')].some((e) => e.getBoundingClientRect().width > 0 && getComputedStyle(e).visibility !== "hidden");
    if (dialog() || document.activeElement?.isContentEditable) fail("请先结束文字输入并关闭秀米对话框");
    const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    const forbidden = (k) => ["__proto__", "prototype", "constructor"].includes(k);
    const stable = (v) => {
      if (Array.isArray(v)) return v.map(stable);
      if (v && typeof v === "object") return Object.fromEntries(Object.keys(v).filter((k) => k !== "$$hashKey").sort().map((k) => [k, stable(v[k])]));
      return v;
    };
    const clone = (v) => JSON.parse(JSON.stringify(v));
    // 只保留结构化 JSON 抓取，不计算或要求任何哈希值。
    const parse = (html) => { const t = document.createElement("template"); t.innerHTML = html; return t; };
    const textRuns = (html) => {
      const holder = parse(html);
      const root = holder.content;
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      const out = []; while (walker.nextNode()) out.push(walker.currentNode);
      return { holder, root, out };
    };
    const safeValue = (s) => typeof s === "string" && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s);
    const imageSource = (v) => typeof v === "string" && v.trim().length > 0;
    const scan = (mods) => {
      const slots = []; let nodes = 0;
      function walk(obj, path, depth) {
        if (!obj || typeof obj !== "object") return;
        if (++nodes > 100000 || depth > 60) fail("组件嵌套层数或节点数超过安全限制");
        if (!Array.isArray(obj) && obj.type === "text" && typeof obj.text === "string") {
          const { out } = textRuns(obj.text);
          if (out.length === 0) slots.push({ id: `t:${JSON.stringify(path)}:0`, kind: "text", module: path[0], path, run: 0, original: "", empty: true });
          else out.forEach((n, index) => {
            if (n.nodeValue && n.nodeValue.trim()) slots.push({ id: `t:${JSON.stringify(path)}:${index}`, kind: "text", module: path[0], path, run: index, original: n.nodeValue });
          });
        }
        if (!Array.isArray(obj) && obj.type === "image") {
          // Images use different native cell shapes. Prefer the cell's direct src field;
          // never guess an unrelated metadata URL inside a complicated component.
          for (const field of ["src", "url", "uri", "imageUrl", "imageURL"]) {
            if (typeof obj[field] === "string" && imageSource(obj[field])) {
              slots.push({ id: `i:${JSON.stringify([...path, field])}`, kind: "image", module: path[0], path, field, original: obj[field] });
              break;
            }
          }
        }
        for (const [k, v] of Object.entries(obj)) {
          if (forbidden(k)) fail("原生组件存在不安全的属性");
          if (k === "$$hashKey") continue;
          if (v && typeof v === "object") walk(v, [...path, Array.isArray(obj) ? Number(k) : k], depth + 1);
        }
      }
      mods.forEach((m, i) => walk(m, [i], 0));
      if (slots.length > 15000) fail("文本和图片编辑位置过多，请缩小模板范围");
      return slots;
    };
    const isBlankDraft = () => model.length <= 3 && model.every((m) => {
      let empty = true;
      const walk = (o) => {
        if (!o || typeof o !== "object" || !empty) return;
        if (o.type === "text" && typeof o.text === "string" && parse(o.text).content.textContent?.trim()) empty = false;
        if (o.type === "image" && (o.src || o.url || o.uri)) empty = false;
        if (["video", "audio", "music"].includes(o.type)) empty = false;
        for (const [k, v] of Object.entries(o)) if (k !== "$$hashKey" && k !== "_comp" && v && typeof v === "object") walk(v);
      };
      walk(m); return empty;
    });

    // A brand-new unsaved editor already has a usable component model.
    // Import into that model directly; persist the finished article once after writing.
    if (!initialPaper && action === "capture") fail("请先将原模板保存在秀米，再抓取原生排版");
    if (action === "capture") {
      // Match the exact JSON representation downloaded by the extension.
      const before = { modules: stable(model), pageStyle: stable(pageStyle) };
      const slots = scan(before.modules);
      if (paperId() !== initialPaper) fail("抓取过程中切换了稿件，请重新点击抓取");
      const blueprint = {
        schema: "opslion-native-blueprint/v1", adapter: "xiumi-v5-model/0.6.0",
        capturedAt: new Date().toISOString(), source: { paperId: initialPaper, url: location.href },
        modules: before.modules, pageStyle: before.pageStyle, slots,
      };
      const response = { ok: true, blueprint, message: `完整抓取 ${blueprint.modules.length} 个原生组件、${slots.filter((s) => s.kind === "text").length} 个文字片段、${slots.filter((s) => s.kind === "image").length} 张可更换图片` };
      const payload = JSON.stringify(response);
      // Large captures travel back to the extension in bounded segments rather
      // than in one oversized Chrome executeScript result.
      if (payload.length > 768 * 1024) {
        const token = crypto.randomUUID();
        window.__opslionNativeCapture_v1 = { token, href: location.href, payload };
        return { ok: true, largeResponse: true, token, total: Math.ceil(payload.length / (768 * 1024)) };
      }
      return response;
    }
    if (action !== "apply") fail("未知的原生模板指令");
    const plan = request.plan;
    if (plan?.schema !== "opslion-native-layout-plan/v1") fail("需要原生布局生成方案");
    const b = plan.blueprint;
    if (b?.schema !== "opslion-native-blueprint/v1" || !b.source || !/^\d+$/.test(b.source.paperId || "")
        || b.source.paperId === initialPaper || !Array.isArray(b.modules) || !b.modules.length || b.modules.length > 500
        || !b.pageStyle || typeof b.pageStyle !== "object" || Array.isArray(b.pageStyle)
        || !Array.isArray(b.slots) || b.slots.length > 15000)
      fail("来源模板格式有误，或当前打开的是原模板。请在新建的空白草稿中生成");
    // Import package size is not a safety signal; embedded images retain their original bytes.
    if (!Array.isArray(plan.sequence) || !plan.sequence.length || plan.sequence.length > 1000) fail("方案模块数必须在 1–1000 之间");
    const inspect = (v, d = 0, counter = { n: 0 }) => {
      if (++counter.n > 100000 || d > 60) fail("导入模型嵌套过深或数据过大");
      if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
        if (forbidden(k)) fail("模板包含非法属性名称");
        if (typeof x === "string" && /^\s*(javascript|vbscript):/i.test(x)) fail("模板包含不安全的链接");
        if (k === "text" && typeof x === "string" && /<\s*\/?\s*(?:script|iframe|object|embed|form)\b|\bon[a-z]+\s*=/i.test(x)) fail("模板中有不支持的可执行 HTML");
        inspect(x, d + 1, counter);
      }
    };
    inspect({ modules: b.modules, pageStyle: b.pageStyle });
    const slots = new Map();
    for (const s of b.slots) {
      if (!s || typeof s.id !== "string" || slots.has(s.id) || !["text", "image"].includes(s.kind)
          || !Number.isInteger(s.module) || s.module < 0 || s.module >= b.modules.length
          || !Array.isArray(s.path) || s.path[0] !== s.module) fail("模板的编辑位置有误");
      slots.set(s.id, s);
    }
    if (!isBlankDraft()) fail("目标草稿含有正文或现有组件，请打开一份空白图文再导入");
    const sourcePath = (obj, path) => {
      let v = obj;
      for (const k of path) { if (forbidden(String(k)) || !v || typeof v !== "object" || !own(v, k)) fail("原生片段路径失效"); v = v[k]; }
      return v;
    };
    const staged = [];
    const changed = { text: 0, image: 0 };
    // 保留原始图片字节，统一上传图库后回填持久化地址。
    const safeSrc = (raw) => {
      if (typeof raw !== "string" || !raw.trim()) fail("新图片地址为空");
      if (/^data:image\/(png|jpeg|gif|webp|avif);base64,[a-z\d+/=\s]+$/i.test(raw)) {
        return raw;
      }
      let u; try { u = new URL(raw, "https://xiumi.us"); } catch { fail("图片地址需要完整的 HTTP(S) 地址"); }
      if (!["https:", "http:"].includes(u.protocol) || u.username || u.password || /^(localhost|.*\.local|.*\.localhost|0\.0\.0\.0|\[|127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(u.hostname)) fail("不能加载非公开或内网图片");
      return u.href;
    };
    const uuid = () => {
      const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
      const arr = crypto.getRandomValues(new Uint8Array(16));
      return "comp-" + [...arr].map((v) => chars[v % chars.length]).join("");
    };
    const rekey = (root) => {
      function walk(o) {
        if (!o || typeof o !== "object") return;
        // 组件可能在深层组合中嵌套；逐个重设 UUID，避免复制模块共用身份。
        if (typeof o._$uuid === "string") o._$uuid = uuid();
        for (const [k, v] of Object.entries(o)) if (k !== "$$hashKey") walk(v);
      }
      walk(root);
    };
    progress('正在准备原生模块', 16, 0, plan.sequence.length);
    for (const entry of plan.sequence) {
      if (!entry || !Number.isInteger(entry.source) || entry.source < 0 || entry.source >= b.modules.length
          || !entry.edits || typeof entry.edits !== "object") fail("布局模块引用无效");
      const item = clone(b.modules[entry.source]);
      if (!item || typeof item !== "object" || !item._comp) fail("模板中存在不完整的顶层原生组件");
      const textStages = new Map();
      for (const [id, value] of Object.entries(entry.edits)) {
        const slot = slots.get(id);
        if (!slot || slot.module !== entry.source || !safeValue(value)) fail("文字或图片修改与模块不匹配");
        const cell = sourcePath(item, slot.path.slice(1));
        if (slot.kind === "text") {
          if (typeof cell.text !== "string" || !Number.isInteger(slot.run) || slot.run < 0) fail("不是原生文本框");
          const key = JSON.stringify(slot.path);
          if (!textStages.has(key)) textStages.set(key, { cell, edits: [] });
          textStages.get(key).edits.push({ slot, value });
        } else {
          if (typeof cell[slot.field] !== "string" || cell[slot.field] !== slot.original) fail("图片资源与原模板不符");
          const url = safeSrc(value); cell[slot.field] = url;
          // 暂存原始图片地址；已有 URL 不重复上传。
          changed.image++;
        }
      }
      for (const { cell, edits } of textStages.values()) {
        const { holder, root, out } = textRuns(cell.text);
        for (const { slot, value } of edits.sort((a, b) => b.slot.run - a.slot.run)) {
          if (slot.empty && !out.length && slot.run === 0) {
            const target = root.querySelector("p,span,section,div") || root;
            target.querySelector("br")?.remove(); target.append(document.createTextNode(value));
          } else {
            const node = out[slot.run];
            if (!node || node.nodeValue !== slot.original) fail("文字片段发生变化，无法保留行内样式");
            const split = value.replace(/\r\n?/g, "\n").split("\n");
            const frag = document.createDocumentFragment();
            split.forEach((s, i) => { if (i) frag.append(document.createElement("br")); frag.append(document.createTextNode(s)); });
            node.replaceWith(frag);
          }
          changed.text++;
        }
        cell.text = holder.innerHTML;
      }
      rekey(item); staged.push(item);
      progress('正在准备原生模块', 16 + 14 * staged.length / plan.sequence.length, staged.length, plan.sequence.length);
      if (progressToken && staged.length % 10 === 0) await new Promise(resolve => setTimeout(resolve, 0));
    }
    // Persist every embedded image in Xiumi storage before inserting native components.
    // Existing URLs remain untouched. Keep required uploads before article mutation.
    if (typeof manager.facility?.beforeInsertingComps !== "function") fail("当前秀米没有组件初始化接口，不能安全生成原生组件");
    const embeddedCells = new Map();
    const walkEmbedded = (obj) => {
      if (!obj || typeof obj !== "object") return;
      if (!Array.isArray(obj) && obj.type === "image") {
        for (const field of ["src", "url", "uri", "imageUrl", "imageURL"]) {
          const src = obj[field];
          if (typeof src !== "string" || !/^data:/i.test(src)) continue;
          safeSrc(src);
          if (!embeddedCells.has(src)) embeddedCells.set(src, []);
          embeddedCells.get(src).push({ obj, field });
        }
      }
      for (const [key, val] of Object.entries(obj)) if (key !== "$$hashKey" && val && typeof val === "object") walkEmbedded(val);
    };
    staged.forEach(walkEmbedded);
    const stillTarget = () => matchesImportJob() && paperId() === initialPaper && !dialog()
      && pages.getActivePage()?.find(".tn-page-inst").compInst()?.comp === pageInst.comp && isBlankDraft();
    // Upload each distinct source once, then replace every occurrence.
    const uploadQueue = [...embeddedCells].map(([src, cells]) => ({ src, cells }));
    if (uploadQueue.length) {
      const transfer = injector.get("wxArticleTransfer");
      const imageHandler = injector.get("ossImageHandler");
      if (typeof transfer?.fetchBase64ImgsToStorage !== "function") fail("图片上传接口不可用，请刷新秀米后重试");
      let index = 0;
      for (const { src, cells } of uploadQueue) {
        if (!stillTarget()) fail("目标草稿发生变化，请打开空白稿件后重试");
        index++;
        progress('正在上传图片', 32 + 43 * (index - 1) / uploadQueue.length, index - 1, uploadQueue.length, index);
        let timer;
        try {
          const result = await Promise.race([
            Promise.resolve().then(() => transfer.fetchBase64ImgsToStorage([src])),
            new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("秀米图片接口响应超时")), 120000); })
          ]);
          const value = result?.[src];
          const raw = typeof value === "string" ? value : value?.url || value?.uri || value?.target_uri || value?.src;
          if (typeof raw !== "string" || !raw) throw new Error("秀米未返回图片地址");
          let converted = raw;
          if (typeof imageHandler?.runtimeImageURI === "function") converted = imageHandler.runtimeImageURI(raw) || raw;
          if (!/^(https?:)?\/\//i.test(converted)) throw new Error("秀米未返回可持久化的 HTTP(S) 图片地址");
          const url = safeSrc(converted);
          for (const {obj, field} of cells) obj[field] = url;
          progress('图片已上传', 32 + 43 * index / uploadQueue.length, index, uploadQueue.length);
        } catch (error) {
          // Never log raw embedded image data or credential-bearing URLs.
          const detail = String(error?.message || "未知异常").replace(/data:image\/[^\s,]+;base64,[a-z\d+/=\s]+/gi, "[内嵌图片]").replace(/https?:\/\/\S+/gi, "[图片地址]").slice(0, 200);
          fail(`内嵌图片 ${index}/${uploadQueue.length} 图库上传失败：${detail}`);
        } finally { clearTimeout(timer); }
      }
    }
    progress('正在写入正文模块', 78, 0, staged.length);
    if (progressToken) await new Promise(resolve => setTimeout(resolve, 0));
    if (!stillTarget()) fail("目标草稿发生变化，请打开空白稿件后重试");
    if (paperId() !== initialPaper || dialog() || pages.getActivePage()?.find(".tn-page-inst").compInst()?.comp !== pageInst.comp)
      fail("请打开目标草稿并关闭对话框后重试");
    // 秀米可能在初始化原生组件时自动补充元信息，不额外设置内容一致性阻断。
    manager.facility.beforeInsertingComps(staged, "static", rootGroup.hostCompInst);
    if (paperId() !== initialPaper) fail("目标稿件已切换，请重新导入");
    const previous = [...model], previousStyle = clone(pageStyle);
    const styleNext = clone(b.pageStyle);
    for (const key of Object.keys(pageStyle)) if (!own(styleNext, key)) styleNext[key] = undefined;
    const rootScope = injector.get("$rootScope");
    const perform = () => {
      manager.beginBatch();
      let stage = 0;
      try {
        if (model.length) manager.remove(rootGroup.cellPath, model, 0, model.length);
        stage = 1;
        manager.insert(rootGroup.cellPath, model, staged); stage = 2;
        if (model.length !== staged.length) fail("秀米组件插入数量不符");
        manager.update(pageInst.compPath, pageStyle, styleNext); stage = 3;
      } catch (err) {
        try {
          if (stage >= 1) {
            if (model.length) manager.remove(rootGroup.cellPath, model, 0, model.length);
            if (previous.length) manager.insert(rootGroup.cellPath, model, previous);
          }
          manager.update(pageInst.compPath, pageStyle, previousStyle);
        } catch { throw new Error(`${err.message}。回滚未通过：请勿保存，刷新以恢复原来的空白草稿`); }
        throw new Error(`${err.message}。已恢复原草稿`);
      } finally { manager.endBatch(); }
    };
    await new Promise((resolve, reject) => {
      const run = () => { try { perform(); resolve(); } catch (e) { reject(e); } };
      if (rootScope.$$phase) rootScope.$evalAsync(run); else rootScope.$apply(run);
    });
    progress('正文模块已写入', 86, staged.length, staged.length);
    return { ok: true, uploadedImages: uploadQueue.length,
      message: '导入完成，请保存' };
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : "原生模板操作失败" };
  } finally { if (ownsLock) delete window[LOCK]; }
}
