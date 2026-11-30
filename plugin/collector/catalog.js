import { inDateRange } from './range.js';

export function validatePage(page, bookId) {
  if (!Array.isArray(page?.items) || !Number.isSafeInteger(page.reviews) || page.reviews < 0
      || (page.reviews === 0 && page.items.length) || (page.reviews > 0 && !page.items.length)) {
    throw new Error('目录分页格式无效，无法确认采集完整性');
  }
  for (const item of page.items) {
    if (!item.rid?.startsWith(bookId + '_') || !/^MP_WXS_\d+_[A-Za-z\d_~-]+$/.test(item.rid)
        || !Number.isFinite(item.t) || item.t <= 0 || !item.title?.trim()) {
      throw new Error('目录含无效文章标识、标题或日期');
    }
    if (item.url) {
      const u = new URL(item.url);
      if (u.origin !== 'https://mp.weixin.qq.com' || u.username || u.password || !/^\/s(?:\/[-\w]+)?\/?$/.test(u.pathname)) {
        throw new Error('目录含无效原文链接');
      }
    }
  }
  return page;
}

export const headSignature = page => JSON.stringify([page.reviews, page.items.map(({rid,t,title}) => [rid,t,title])]);

// A single old/pinned item is not a range boundary. Finish the mixed page and
// keep going until an entire page predates the requested range, or EOF.
export function pageEndsRange(page, input) {
  return page.reviews === 0 || (!input.all_history && page.items.length > 0
    && page.items.every(item => item.t < Date.parse(input.start_date + 'T00:00:00+08:00') / 1000));
}

export async function scanSource(source, input, { fetchPage, checkpoint, now = () => new Date().toISOString() }) {
  // Preserve known metadata and bodies if the provider temporarily regresses.
  // Only records observed in THIS traversal count towards pagination/coverage.
  const known = new Map((source.items || []).map(item => [item.rid, item]));
  for (let attempt = 1; attempt <= 2; attempt++) {
    source.offset = 0; source.ended = false; source.covered = false;
    source.scan = { version: 2, state: 'scanning', started_at: now(), start_date: input.start_date,
      end_date: input.end_date, all_history: !!input.all_history, attempt, pages: [] };
    await checkpoint(source);
    const seen = new Set(); let first, page;
    do {
      const offset = source.offset;
      page = validatePage(await fetchPage(offset), source.bookId);
      if (!first) first = page;
      if (page.reviews && page.items.every(item => seen.has(item.rid))) {
        throw new Error('目录分页重复，已保留资料，请稍后重新采集');
      }
      for (const item of page.items) {
        seen.add(item.rid);
        const previous = known.get(item.rid);
        known.set(item.rid, { ...previous, ...item, ...(!item.url && previous?.url ? {url: previous.url, linkStatus: previous.linkStatus} : {}) });
      }
      source.items = [...known.values()];
      source.offset += page.reviews; source.ended = page.reviews === 0;
      source.scan.pages.push({ offset, groups: page.reviews, articles: page.items.length, fetched_at: now(),
        newest: page.items.length ? Math.max(...page.items.map(i => i.t)) : null,
        oldest: page.items.length ? Math.min(...page.items.map(i => i.t)) : null });
      await checkpoint(source);
    } while (!pageEndsRange(page, input));
    const check = validatePage(await fetchPage(0), source.bookId);
    const missing = [...known.values()].filter(i => inDateRange(i, input.start_date, input.end_date) && !seen.has(i.rid));
    const stable = headSignature(first) === headSignature(check);
    Object.assign(source.scan, { boundary_reached: true, head_signature: headSignature(first),
      head_checked_at: now(), head_matches: stable, missing_known_count: missing.length,
      missing_known_ids: missing.map(i => i.rid), observed_count: seen.size,
      state: stable && !missing.length ? 'verified' : 'unconfirmed' });
    source.covered = source.scan.state === 'verified';
    // Include newly observed head entries even when the second pass cannot settle.
    for (const item of check.items) if (!known.has(item.rid)) known.set(item.rid, item);
    source.items = [...known.values()];
    await checkpoint(source);
    if (source.covered) return source;
  }
  return source;
}

export async function verifyHead(source, fetchPage, now = () => new Date().toISOString()) {
  const page = validatePage(await fetchPage(0), source.bookId);
  const stable = !!source.scan?.head_signature && headSignature(page) === source.scan.head_signature;
  if (source.scan) {
    source.scan.head_checked_at = now(); source.scan.head_matches = stable;
    if (!stable) { source.scan.state = 'unconfirmed'; source.covered = false; }
  }
  return stable;
}

export function sourceReport(source, input, { cachedExport = false } = {}) {
  const latest = [...source.items].sort((a,b) => b.t - a.t)[0];
  const warnings = [];
  if (cachedExport) warnings.push('本次仅打包已有资料，没有重新核验最新目录；需要更新请点击抓取按钮');
  if (source.scan?.state !== 'verified') warnings.push('目录尚未通过本次完整扫描与首页复查');
  if (source.scan?.missing_known_count) warnings.push(`接口目录缺少此前已取得的 ${source.scan.missing_known_count} 篇文章，已保留已有资料，请核对`);
  const end = Date.parse(input.end_date + 'T23:59:59+08:00') / 1000;
  if (!latest || end - latest.t >= 3 * 86400) {
    const date = latest ? new Date(latest.t * 1000).toLocaleDateString('sv-SE', {timeZone:'Asia/Shanghai'}) : '无文章';
    warnings.push(`目录最新日期：${date}，与所选结束日期存在空档；可能未发文或微信读书尚未更新，请对照公众号确认`);
  }
  return { name: source.name, bookId: source.bookId,
    count: source.items.filter(i => inDateRange(i,input.start_date,input.end_date)).length,
    latest_article: latest ? {title:latest.title,rid:latest.rid,published_at:new Date(latest.t*1000).toISOString()} : null,
    catalog_check: source.scan || null, warnings };
}
