import { readFile, writeFile, rename, rm } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { validateLayoutPlan } from './blueprint-core.mjs';
import { applySvgChanges, imageSource, svgCatalog } from './native-svg.mjs';

const usage = 'node svg.mjs inspect INPUT [ENTRY]\nnode svg.mjs apply INPUT CHANGES.json OUTPUT\nnode svg.mjs reveal INPUT REVEAL.json OUTPUT';
const readJson = async path => JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/, ''));
function check(condition, message) { if (!condition) throw new Error(message); }

async function asset(value, folder) {
  check(typeof value === 'string' && value.trim(), '需要图片文件或 URL');
  if (/^(?:(?:https?:)?\/\/|data:)/i.test(value)) return imageSource(value);
  const bytes = await readFile(resolve(folder, value));
  const header = bytes.toString('ascii', 0, 16);
  let type;
  if (bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) type = 'png';
  else if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) type = 'jpeg';
  else if (/^GIF8[79]a/.test(header)) type = 'gif';
  else if (header.startsWith('RIFF') && header.slice(8, 12) === 'WEBP') type = 'webp';
  else if (header.slice(4, 8) === 'ftyp' && /avi[fs]/.test(bytes.toString('ascii', 8, 40))) type = 'avif';
  check(type, '无法识别图片格式：' + value);
  return 'data:image/' + type + ';base64,' + bytes.toString('base64');
}

async function edit(plan, spec, folder) {
  check(Array.isArray(spec.changes), '修改清单需要 changes 数组');
  const entries = new Map(svgCatalog(plan).map(e => [e.id, e]));
  const changes = [];
  for (const change of spec.changes) {
    check(change && Object.hasOwn(change, 'file') !== Object.hasOwn(change, 'value'), '每项修改需要 value 或 file');
    if (!Object.hasOwn(change, 'file')) { changes.push(change); continue; }
    const field = entries.get(change.entry)?.fields.find(f => JSON.stringify(f.path) === JSON.stringify(change.path));
    check(field?.kind === 'image', 'file 只能用于图片参数');
    changes.push({ ...change, value: await asset(change.file, folder) });
  }
  return applySvgChanges(plan, changes);
}

async function reveal(plan, spec, folder) {
  const { blueprint, sequence } = plan;
  const source = blueprint.modules.length;
  check(Array.isArray(spec.panels) && spec.panels.length > 0, 'panels 需要至少一张展开图片');
  check(source < 500 && sequence.length < 1000 && blueprint.slots.length + spec.panels.length <= 15000, '增加模块后超过原生排版包上限');
  check(Array.isArray(spec.size) && spec.size.length === 2 && spec.size.every(n => Number.isFinite(n) && n > 0), 'size 需要封面设计宽度和高度');
  const position = spec.after === undefined ? sequence.length : sequence.findIndex(e => e.id === spec.after) + 1;
  check(position > 0 || spec.after === undefined, '找不到 after 对应的正文模块');
  const [width, height] = spec.size;
  const module = await readJson(new URL('../../assets/reveal-module.json', import.meta.url));
  const [body, overlay] = module.col1.items;
  module.col1.constraint.flowCanvasAspectRatio = { x: width, y: height };
  const layer = overlay.col1.svgAnim[0];
  layer.heightWidthRatio = { auto: true, width, height };
  layer.image = await asset(spec.cover, folder);
  for (const [i, time] of [spec.fade ?? 0.5, spec.expand ?? 4].entries()) {
    check(Number.isFinite(time) && time >= 0 && time <= 1000, '动画时长应在 0 至 1000 秒之间');
    layer.animationItems[i].dur = time;
  }
  const [seed] = body.col1.items;
  body.col1.items = [];
  for (const [i, panel] of spec.panels.entries()) {
    const comp = structuredClone(seed);
    const src = await asset(panel, folder);
    comp.img1.src = src;
    body.col1.items.push(comp);
    const path = [source, 'col1', 'items', 0, 'col1', 'items', i, 'img1'];
    blueprint.slots.push({ kind: 'image', module: source, path, field: 'src', original: src, id: 'i:' + JSON.stringify([...path, 'src']) });
  }
  for (const comp of [module, body, ...body.col1.items, overlay]) comp._comp._$uuid = 'comp-' + randomUUID().replaceAll('-', '').slice(0, 16);
  blueprint.modules.push(module);
  sequence.splice(position, 0, { id: 'svg-' + randomUUID(), source, edits: {} });
  return plan;
}

async function main([command, input, argument, output]) {
  if (command === '--help' || command === '-h') { console.log(usage); return; }
  check(input && ['inspect', 'apply', 'reveal'].includes(command), usage);
  const packet = await readJson(input);
  check(packet?.schema === 'xiumi-bridge/v4' && packet.mode === 'native-layout', '需要插件抓取的原生 .xiumi.json');
  validateLayoutPlan(packet.nativeLayout);
  if (command === 'inspect') {
    const entries = svgCatalog(packet.nativeLayout);
    if (argument === undefined) {
      console.log(JSON.stringify(entries.map(({ id, index, kinds, fields }) => ({ entry: id, position: index + 1, kinds, fields: fields.length })), null, 2));
    } else {
      const entry = entries.find(e => e.id === argument);
      check(entry, '稿件中没有这个 SVG 模块：' + argument);
      console.log(JSON.stringify(entry, (_k, v) => typeof v === 'string' && v.startsWith('data:image/') ? '(内嵌图片)' : v, 2));
    }
    return;
  }
  check(argument && output, usage);
  const normalized = p => process.platform === 'win32' ? resolve(p).toLowerCase() : resolve(p);
  check(![input, argument].some(p => normalized(p) === normalized(output)), '输出请使用另一个文件名');
  const spec = await readJson(argument);
  const build = command === 'apply' ? edit : reveal;
  packet.nativeLayout = await build(packet.nativeLayout, spec, dirname(resolve(argument)));
  validateLayoutPlan(packet.nativeLayout);
  const temp = join(dirname(resolve(output)), '.opslion-' + randomUUID() + '.tmp');
  try {
    await writeFile(temp, JSON.stringify(packet, null, 2) + '\n', { flag: 'wx' });
    await rename(temp, output);
  } finally { await rm(temp, { force: true }); }
  console.log(resolve(output));
}
main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; });
