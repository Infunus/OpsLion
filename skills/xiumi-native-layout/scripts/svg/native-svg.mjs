// Native SVG cells and galleries retain Xiumi's own rendering and editing model.
// Paths are relative to one source module. Only fields found in that module are editable.
const imageKeys = ['src', 'url', 'uri', 'imageUrl', 'imageURL'];
const seconds = { kind: 'number', min: 0, max: 1000 };
const toggle = { kind: 'boolean' };
const pick = (...options) => ({ kind: 'choice', options });
const directions = pick('ToLeft', 'ToRight', 'ToUp', 'ToDown');
const timing = [
  ['dur', '时长（秒）', seconds], ['delay', '延迟（秒）', seconds], ['repeat', '重复', toggle],
];

function scanModule(module) {
  const fields = [];
  const kinds = new Set();
  function add(obj, path, key, label, group, spec) {
    const value = obj?.[key];
    if (value == null) return;
    if (spec.kind === 'choice' && !spec.options.includes(value)) return;
    if (spec.kind === 'number' && !Number.isFinite(value)) return;
    if (spec.kind === 'boolean' && typeof value !== 'boolean') return;
    if (spec.kind === 'text' && (typeof value !== 'string' || /[<>]/.test(value))) return;
    if (spec.kind === 'image' && typeof value !== 'string') return;
    if (spec.kind === 'percent' && !(Number.isFinite(value) || (typeof value === 'string' && /^-?\d+(?:\.\d+)?%$/.test(value)))) return;
    fields.push({ path: [...path, key], group, label, value, ...spec });
  }
  function visit(obj, path, group) {
    if (!obj || typeof obj !== 'object') return;
    if (path.length > 60) throw new Error('原生组件嵌套超过 60 层');
    const parentKey = path.at(-2);
    const key = path.at(-1);
    if (parentKey === 'items' && obj._comp) group += ' / 子组件 ' + (key + 1);
    if (obj.type === 'svg-layout') kinds.add('SVG 布局');
    if (Array.isArray(obj.svgAnim) && obj.svgAnim.length) kinds.add('SVG 动画');
    if (parentKey === 'svgAnim' && !Array.isArray(obj)) {
      group += ' / 动画层 ' + (key + 1) + (typeof obj.name === 'string' && obj.name ? ' ' + obj.name : '');
      add(obj, path, 'begin', '触发', group, pick('click', 'auto'));
      add(obj, path, 'order', '播放次序', group, pick('sequence', 'free'));
      add(obj, path, 'touchThrough', '点击穿透', group, toggle);
      add(obj, path, 'image', '图层图片', group, { kind: 'image' });
      add(obj.text, [...path, 'text'], 'content', '图层文字', group, { kind: 'text' });
      const background = obj.background?.backgroundImage;
      const url = typeof background === 'string' && /^url\(\s*(["']?)(.*?)\1\s*\)$/i.exec(background);
      if (url) fields.push({ path: [...path, 'background', 'backgroundImage'], group, label: '图层背景图', kind: 'image', css: true, value: url[2] });
    }
    if (parentKey === 'animationItems' && typeof obj.type === 'string') {
      group += ' / 动作 ' + (key + 1) + ' ' + obj.type;
      for (const [k, label, spec] of timing) add(obj, path, k, label, group, spec);
      // These families share the same native argument shape. Other types require
      // dedicated data (e.g. pathInfo) and remain intact when their timing changes.
      for (const options of [['Fade', 'FadeIn'], ['Left', 'Right', 'Up', 'Down']]) {
        if (options.includes(obj.type)) add(obj, path, 'type', '动作类型', group, pick(...options));
      }
    }
    if (key === 'carouselAnimatedArgs') {
      kinds.add('SVG 图集');
      group += ' / 图集 ' + (obj.transitionCategory || '');
      add(obj, path, 'duration', '切换时长（秒）', group, seconds);
      add(obj, path, 'repeat', '循环', group, toggle);
      if (obj.transitionCategory !== 'StackedSwitching') {
        add(obj, path, 'trigger', '触发', group, pick('auto', 'click'));
        add(obj, path, 'stayDuration', '停留时长（秒）', group, seconds);
        add(obj, path, 'delay', '延迟（秒）', group, seconds);
      }
    }
    if (key === 'stackedSwitching' && parentKey === 'SPECIALIZED') {
      add(obj, path, 'orientation', '叠放方向', group, directions);
      add(obj, path, 'offsetVal', '卡片错开比例', group, { kind: 'number', min: 0, max: 1 });
    }
    if (key === 'animatedArgs' && parentKey === 'inCarouselLayout') {
      add(obj, path, 'stayDuration', '本张停留时长（秒）', group, seconds);
      add(obj, path, 'transitionOrientation', '本张切换方向', group, directions);
    }
    if (parentKey === 'triggerAreas' && !Array.isArray(obj)) {
      group += ' / ' + (path.at(-3) === 'revertExpand' ? '收起热区 ' : '热区 ') + (key + 1);
      for (const [parent, k, label] of [['pos','left','左'], ['pos','top','上'], ['size','width','宽'], ['size','height','高']]) {
        add(obj[parent], [...path, parent], k, label + '（%）', group, { kind: 'percent', min: 0, max: 100 });
      }
    }
    if (parentKey === 'elems' && !Array.isArray(obj)) {
      group += ' / 元素 ' + (key + 1);
      for (const [k, label] of [['left','左'], ['top','上'], ['width','宽'], ['height','高']]) {
        // Xiumi allows elements to straddle or extend beyond the canvas.
        if (typeof obj.pose?.[k] === 'string' && obj.pose[k].endsWith('%')) {
          add(obj.pose, [...path, 'pose'], k, label + '（%）', group, { kind: 'percent', ...(k === 'width' || k === 'height' ? { min: 0 } : {}) });
        }
      }
    }
    if (obj.type === 'image') {
      const k = imageKeys.find(k => typeof obj[k] === 'string' && obj[k]);
      if (k) add(obj, path, k, '图片', group, { kind: 'image' });
    }
    for (const [k, child] of Object.entries(obj)) {
      if (child && typeof child === 'object') visit(child, [...path, Array.isArray(obj) ? Number(k) : k], group);
    }
  }
  visit(module, [], '组件');
  return { kinds: [...kinds], fields: kinds.size ? fields : [] };
}

export function svgCatalog(plan) {
  const { blueprint, sequence } = plan;
  const slots = new Map();
  for (const slot of blueprint.slots) {
    if (slot.kind === 'image') slots.set(JSON.stringify([...slot.path, slot.field]), slot.id);
  }
  const bySource = new Map();
  const entries = [];
  for (const [index, entry] of sequence.entries()) {
    if (!bySource.has(entry.source)) bySource.set(entry.source, scanModule(blueprint.modules[entry.source]));
    const { kinds, fields } = bySource.get(entry.source);
    if (!kinds.length) continue;
    const controls = fields.map(field => {
      const slot = field.kind === 'image' && slots.get(JSON.stringify([entry.source, ...field.path]));
      return slot ? { ...field, slot, value: entry.edits[slot] ?? field.value } : field;
    });
    entries.push({ id: entry.id, index, source: entry.source, kinds, fields: controls });
  }
  return entries;
}

export function imageSource(value) {
  if (typeof value !== 'string') throw new Error('需要图片地址或内嵌图片');
  if (/^data:image\/(?:png|jpeg|webp|gif|avif);base64,[a-z\d+/]+={0,2}$/i.test(value)) return value;
  if (/^(?:https?:)?\/\//i.test(value) && !/["'\\\s\x00-\x1f]/.test(value)) {
    const url = new URL(value, 'https://xiumi.us');
    if (!url.username && !url.password && !/^(localhost|.*\.local|.*\.localhost|0\.0\.0\.0|\[|127\.|10\.|192\.168\.|169\.254\.|172\.(?:1[6-9]|2\d|3[01])\.)/i.test(url.hostname)) return url.href;
  }
  throw new Error('图片需要公开 HTTP(S) 地址，或内嵌 PNG、JPEG、GIF、WebP、AVIF');
}

function checkedValue(field, value) {
  if (field.kind === 'choice' && field.options.includes(value)) return value;
  if (field.kind === 'boolean' && typeof value === 'boolean') return value;
  if (field.kind === 'text' && typeof value === 'string' && !/[<>\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) return value;
  if (field.kind === 'number' || field.kind === 'percent') {
    if (Number.isFinite(value) && value >= (field.min ?? -Infinity) && value <= (field.max ?? Infinity)) {
      return field.kind === 'percent' && typeof field.value === 'string' ? value + '%' : value;
    }
  }
  if (field.kind === 'image') return imageSource(value);
  throw new Error(field.group + ' / ' + field.label + ' 的值无效');
}

// A module used by two sequence entries needs a separate component tree only
// when a native property changes. Existing text/image edits follow the copy.
function detachSource(plan, entry) {
  const b = plan.blueprint;
  const source = entry.source;
  if (!plan.sequence.some(other => other !== entry && other.source === source)) return;
  const index = b.modules.length;
  const oldSlots = b.slots.filter(slot => slot.module === source);
  if (index >= 500 || b.slots.length + oldSlots.length > 15000) throw new Error('复制 SVG 模块后将超过原生包的模块或槽位上限');
  b.modules.push(structuredClone(b.modules[source]));
  for (const slot of oldSlots) {
    const path = [index, ...slot.path.slice(1)];
    const id = slot.kind === 'image' ? 'i:' + JSON.stringify([...path, slot.field]) : 't:' + JSON.stringify(path) + ':' + slot.run;
    b.slots.push({ ...slot, module: index, path, id });
    if (Object.hasOwn(entry.edits, slot.id)) {
      entry.edits[id] = entry.edits[slot.id];
      delete entry.edits[slot.id];
    }
  }
  entry.source = index;
}

export function applySvgChanges(plan, changes) {
  if (!Array.isArray(changes) || !changes.length) throw new Error('请至少选择一个 SVG 参数');
  const catalog = new Map(svgCatalog(plan).map(e => [e.id, e]));
  const result = structuredClone(plan);
  const seen = new Set();
  for (const change of changes) {
    const entry = catalog.get(change?.entry);
    const pathKey = JSON.stringify(change?.path);
    const field = entry?.fields.find(f => JSON.stringify(f.path) === pathKey);
    if (!field) throw new Error('找不到可编辑的 SVG 参数：' + pathKey);
    const targetKey = JSON.stringify([entry.id, field.path]);
    if (seen.has(targetKey)) throw new Error('同一批修改中重复指定 SVG 参数');
    seen.add(targetKey);
    if (Object.hasOwn(change, 'expected') && change.expected !== field.value) throw new Error('SVG 参数原值已变化：' + field.label);
    const value = checkedValue(field, change.value);
    if (value === field.value) continue;
    const target = result.sequence[entry.index];
    if (field.slot) {
      const slotId = target.source === entry.source ? field.slot : 'i:' + JSON.stringify([target.source, ...field.path]);
      target.edits[slotId] = value;
    } else {
      detachSource(result, target);
      const parent = field.path.slice(0, -1).reduce((v, k) => v[k], result.blueprint.modules[target.source]);
      parent[field.path.at(-1)] = field.css ? 'url("' + value + '")' : value;
    }
  }
  return result;
}
