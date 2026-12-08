/** Optional article header metadata for xiumi-bridge/v4 (no change to the native component schema). */
/** Fix commonly confused vertical separators without altering ordinary title words. */
export function normalizePublicationTitle(input) {
  const value = String(input || '').trim();
  const match = /^([^丨｜|┃│∣¦︱]+?)\s*[丨｜|┃│∣¦︱]\s*(.+)$/u.exec(value);
  return match && match[1].trim() && match[2].trim()
    ? `${match[1].trim()}丨${match[2].trim()}` : value;
}
export function normalizeArticleMetadata(input) {
  if (input === undefined || input === null) return null;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('图文基本信息 article 必须是对象');
  const fields = ['title', 'summary', 'author', 'sourceUrl'];
  if (Object.keys(input).some(key => !fields.includes(key))) throw new Error('图文基本信息包含未知字段');
  const result = {};
  for (const field of fields) {
    if (!Object.hasOwn(input, field)) continue;
    const value = input[field];
    if (field === 'author' && value === null) continue;
    if (typeof value !== 'string') throw new Error(`图文基本信息 ${field} 必须是文字`);
    const cleaned = value.trim();
    if (!cleaned && field !== 'sourceUrl') continue;  // Explicit sourceUrl:'' clears the link.
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(cleaned)) throw new Error(`${field} 含非法控制字符`);
    if (field === 'sourceUrl' && cleaned) {
      let url;
      try { url = new URL(cleaned); } catch { throw new Error('原文链接不是有效地址'); }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password)
        throw new Error('原文链接必须是公开 HTTP(S) 地址');
    }
    result[field] = field === 'title' ? normalizePublicationTitle(cleaned) : cleaned;
  }
  return Object.keys(result).length ? result : null;
}

export function articleMetadataForImport(input) {
  return { sourceUrl: '', ...normalizeArticleMetadata(input) };
}

/** Executed in Xiumi MAIN world by chrome.scripting.executeScript. Must be self-contained. */
export function readArticleMetadataInPage() {
  try {
    if (location.hostname !== 'xiumi.us' || !/^#\/paper\//.test(location.hash)) return { ok: false, message: '当前不是秀米图文编辑器' };
    const fields = {title:'input.title',summary:'textarea.desc',author:'input.author',sourceUrl:'input.link'};
    const article = {};
    for (const [key, selector] of Object.entries(fields)) {
      const element = document.querySelector(selector);
      if (element && typeof element.value === 'string' && element.value.trim()) article[key] = element.value.trim();
    }
    return { ok: true, article };
  } catch (error) { return { ok:false, message: error instanceof Error ? error.message : String(error) }; }
}

/** Set the four editor fields *after* native body insertion and *before* auto-save.
 * Uses the browser's native value setter and real input/change events, matching
 * Angular's ngModel listeners; never invents internal save endpoints.
 */
export function writeArticleMetadataInPage(article, importJob) {
  // executeScript serializes this function without its module scope.
  function normalizePublicationTitle(input) {
    const value = String(input || '').trim();
    const match = /^([^丨｜|┃│∣¦︱]+?)\s*[丨｜|┃│∣¦︱]\s*(.+)$/u.exec(value);
    return match && match[1].trim() && match[2].trim()
      ? `${match[1].trim()}丨${match[2].trim()}` : value;
  }
  try {
    if (location.hostname !== 'xiumi.us' || !/^#\/paper\//.test(location.hash))
      throw new Error('请先打开秀米图文编辑器');
    const ng = window.angular;
    const injector = ng?.element(document.body).injector() || ng?.element(document.documentElement).injector();
    if (importJob) {
      const target = window.__opslionImportTarget_v1;
      const comp = injector?.get('tnScrolledPageManager').getActivePage()?.find('.tn-page-inst').compInst()?.comp;
      if (target?.id !== importJob || target.href !== location.href || target.comp !== comp)
        throw new Error('目标稿件已切换，请检查稿件后重试');
    }
    if (!article || typeof article !== 'object' || Array.isArray(article))
      throw new Error('图文基本信息缺失');
    const selectors = {title:'input.title',summary:'textarea.desc',author:'input.author',sourceUrl:'input.link'};
    if (Object.keys(article).some(key => !Object.hasOwn(selectors,key))) throw new Error('图文基本信息有不支持的字段');
    const pending = [];
    // Check all targets before writing any field to avoid a partial fill from a missing control.
    for (const [key, selector] of Object.entries(selectors)) {
      if (!Object.hasOwn(article,key)) continue;
      const value = article[key];
      if (typeof value !== 'string') throw new Error(`${key} 不是文字`);
      if (!value.trim() && key !== 'sourceUrl') continue;
      if (key === 'sourceUrl' && value.trim()) {
        let u;
        try { u = new URL(value); } catch { throw new Error('原文链接地址无效'); }
        if (!['https:','http:'].includes(u.protocol) || u.username || u.password) throw new Error('原文链接必须使用 HTTP(S)');
      }
      const nodes = [...document.querySelectorAll(selector)];
      const el = nodes.find(node => node.getClientRects().length) || nodes[0];
      if (!el && key === 'sourceUrl' && !value.trim()) continue;
      if (!el || (key === 'summary' ? el.tagName !== 'TEXTAREA' : el.tagName !== 'INPUT'))
        throw new Error(`找不到秀米的${{title:'标题',summary:'摘要',author:'作者',sourceUrl:'原文链接'}[key]}输入框（${selector}）`);
      if (el.disabled || el.readOnly) throw new Error(`秀米的 ${key} 输入框目前不可编辑`);
      pending.push({key,el,value:key === 'title' ? normalizePublicationTitle(value) : value});
    }
    const filled = [];
    for (const {key, el, value} of pending) {
      const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto,'value')?.set;
      if (setter) setter.call(el,value);
      else el.value = value;
      el.dispatchEvent(new Event('input',{bubbles:true}));
      el.dispatchEvent(new Event('change',{bubbles:true}));
      try {
        const wrapped = ng?.element?.(el);
        const ngModel = wrapped?.controller?.('ngModel');
        if (ngModel && (ngModel.$viewValue !== value || key === 'author')) {
          const commit = () => {
            if (ngModel.$viewValue !== value) ngModel.$setViewValue(value);
            // The author input debounces its model by 150 ms, even after change.
            if (key === 'author') ngModel.$commitViewValue();
          };
          const scope = wrapped.scope?.() || wrapped.isolateScope?.();
          if (scope && !scope.$root?.$$phase) scope.$apply(commit);
          else commit();
        }
        if (key === 'author') el.dispatchEvent(new FocusEvent('blur'));
      } catch (error) { throw new Error(`${key} 数据模型更新失败：${error.message || error}`); }
      if (el.value !== value) throw new Error(`秀米未接受 ${key} 的新值`);
      filled.push(key);
    }
    if (filled.includes('author')) {
      const draft = injector?.get('tower').require('showDataManager').data();
      if (draft?.wx_author !== article.author) throw new Error('秀米稿件中的作者与导入值不一致，请检查作者栏');
    }
    return {ok:true,filled};
  } catch (error) {return {ok:false,message:error instanceof Error ? error.message : String(error)};}
}
