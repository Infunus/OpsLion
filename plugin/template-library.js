// Read the public catalogue used by the editor's 图文模板 sidebar.
// Requires the extension's existing xiumi.us host permission.
const endpoint = 'https://xiumi.us/api/templates';
async function list(path, params) {
  const url = new URL(endpoint + path);
  for (const [key, values] of Object.entries(params)) {
    for (const value of [].concat(values)) url.searchParams.append(key, value);
  }
  const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.timeout(90000) });
  if (!response.ok) throw new Error('HTTP ' + response.status);
  const envelope = await response.json();
  if (envelope.code !== 0 || !envelope.data) throw new Error(envelope.message || '秀米目录不可用');
  return envelope.data;
}
export async function materialCategories() {
  const tree = await list('/tags_tree', { tag_category:'paper-cp', tag_level_from:2, tag_level_to:0, template:false });
  const categories = tree.find(group => group.tag_category_text === 'paper-cp')?.childTags;
  if (!categories?.length) throw new Error('图文模板分类为空');
  return categories;
}
export async function materialPage(group, page, limit, sort='DESC') {
  const {templates, count} = await list('', { tag_category:'paper-cp', tag_ids:group,
    template_category:['paper-cp','material-img'], match_level:'default', sort, limit, page });
  if (!Array.isArray(templates) || !Number.isSafeInteger(count) || count < 0) throw new Error('秀米分页结果无效');
  const items = [];
  const skipped = [];
  for (const row of templates) {
    if (!row.template_id) throw new Error('目录结果缺少模板 ID');
    if (row.accessibility_text !== 'Public' || row.visibility_text !== 'All' || row.feature_requires !== 0 || row.level > 1) {
      skipped.push([row.template_id,'restricted']);
      continue;
    }
    if (!row.matrix || typeof row.matrix !== 'object') {
      skipped.push([row.template_id,'missing-matrix']);
      continue;
    }
    items.push({ id:row.template_id, atom:row.atom_tpl_id, name:row.display_name, category:row.category_text,
      version:row.version, updated:row.updated_at, tags:(row.tags || []).map(t => [t.tag_id,t.tag_name]),
      matrix:row.matrix, preview:row.renderer_accelerate || '', thumb:row.thumb_uri || '' });
  }
  return {count, rows:templates.length, items, skipped};
}
