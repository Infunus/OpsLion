import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { svgCatalog, applySvgChanges } from '../skills/xiumi-native-layout/scripts/svg/native-svg.mjs';
import { validateLayoutPlan } from '../plugin/blueprint-core.js';

const original = 'https://img.xiumi.us/cover.png';
const replacement = 'https://img.xiumi.us/revised.png';
const imgSlot = 'i:[0,"img","src"]';
const textSlot = 't:[0,"caption"]:0';
const layer = ['group', 'svgAnim', 0];
const duration = [...layer, 'animationItems', 0, 'dur'];
const picture = ['img', 'src'];
function plan() {
  return {
    schema: 'opslion-native-layout-plan/v1',
    blueprint: {
      schema: 'opslion-native-blueprint/v1', source: { paperId: '1' }, pageStyle: {},
      modules: [
        { group: { type: 'svg-layout', svgAnim: [{
          begin: 'click', image: original, background: { backgroundImage: 'url("' + original + '")' },
          triggerAreas: [{ pos: { left: 2, top: '5%' }, size: { width: '20%', height: 18 } }],
          elems: [{ pose: { top: '-5%', width: '115%' } }],
          animationItems: [{ type: 'Fade', dur: 0.5, delay: 0, repeat: false, appendix: { preserved: 5 } }],
        }] }, img: { type: 'image', src: original }, caption: { type: 'text', text: 'A' } },
        { group: { type: 'group', items: [{ _comp: { constraint: { inCarouselLayout: { animatedArgs: {
          stayDuration: 2, transitionOrientation: 'ToLeft' } } } } }], constraint: { carouselAnimatedArgs: { transitionCategory: 'StackedSwitching',
          duration: 2, repeat: true, stayDuration: 2, SPECIALIZED: { stackedSwitching: { orientation: 'ToRight', offsetVal: 0.2 } } } } } },
        { img: { type: 'image', src: original } },
      ],
      slots: [
        { id: imgSlot, kind: 'image', module: 0, path: [0, 'img'], field: 'src', original },
        { id: textSlot, kind: 'text', module: 0, path: [0, 'caption'], run: 0, original: 'A' },
      ],
    },
    sequence: [{ id: 'a', source: 0, edits: {} }, { id: 'b', source: 0, edits: { [textSlot]: 'B' } },
      { id: 'g', source: 1, edits: {} }, { id: 'p', source: 2, edits: {} }],
  };
}
const edit = (path, value, entry = 'b') => ({ entry, path, value });
test('catalog recognizes galleries with no svgAnim and skips ordinary image modules', () => {
  const entries = svgCatalog(plan());
  assert.deepEqual(entries.map(e => e.id), ['a', 'b', 'g']);
  const gallery = entries[2];
  assert.deepEqual(gallery.kinds, ['SVG 图集']);
  assert.deepEqual(gallery.fields.map(f => f.path.at(-1)), ['stayDuration', 'transitionOrientation', 'duration', 'repeat', 'orientation', 'offsetVal']);
  const orientation = gallery.fields.find(f => f.path.at(-1) === 'orientation');
  assert.deepEqual(orientation.options, ['ToLeft', 'ToRight', 'ToUp', 'ToDown']);
  const updated = svgCatalog(applySvgChanges(plan(), [edit(orientation.path, 'ToUp', 'g')]))[2];
  assert.equal(updated.fields.find(f => f.path.at(-1) === 'orientation').value, 'ToUp');
});
test('shared source detaches in either edit order and carries text and image overrides', () => {
  for (const changes of [[edit(duration, 1.25), edit(picture, replacement)], [edit(picture, replacement), edit(duration, 1.25)]]) {
    const before = plan();
    const after = applySvgChanges(before, changes);
    validateLayoutPlan(after);
    const target = after.sequence[1];
    assert.equal(after.blueprint.modules.length, 4);
    assert.equal(target.source, 3);
    assert.deepEqual(target.edits, { 'i:[3,"img","src"]': replacement, 't:[3,"caption"]:0': 'B' });
    assert.deepEqual(after.blueprint.modules[3].group.svgAnim[0].animationItems[0],
      { type: 'Fade', dur: 1.25, delay: 0, repeat: false, appendix: { preserved: 5 } });
    assert.deepEqual(after.blueprint.modules.slice(0, 3), before.blueprint.modules);
    assert.deepEqual(before, plan());
  }
});
test('ordinary image overrides and unmodified values avoid needless copies', () => {
  const result = applySvgChanges(plan(), [edit(picture, replacement), edit(duration, 0.5)]);
  assert.equal(result.blueprint.modules.length, 3);
  assert.equal(result.sequence[1].edits[imgSlot], replacement);
  assert.equal(svgCatalog(result)[1].fields.find(f => f.slot === imgSlot).value, replacement);
});
test('legacy layer images, CSS backgrounds, hot zones and element percentages retain their native shape', () => {
  const result = applySvgChanges(plan(), [
    edit([...layer, 'image'], replacement), edit([...layer, 'background', 'backgroundImage'], replacement),
    edit([...layer, 'triggerAreas', 0, 'pos', 'left'], 17),
    edit([...layer, 'triggerAreas', 0, 'pos', 'top'], 32.5),
    edit([...layer, 'elems', 0, 'pose', 'width'], 150), edit([...layer, 'elems', 0, 'pose', 'top'], -11),
  ]);
  const l = result.blueprint.modules[result.sequence[1].source].group.svgAnim[0];
  assert.equal(l.image, replacement);
  assert.equal(l.background.backgroundImage, 'url("' + replacement + '")');
  assert.deepEqual(l.triggerAreas[0].pos, { left: 17, top: '32.5%' });
  assert.deepEqual(l.elems[0].pose, { top: '-11%', width: '150%' });
});
test('invalid typed inputs, stale values and repeated edits are rejected atomically', () => {
  const before = plan();
  for (const invalid of [edit(duration, -1), edit(duration, '2'), edit(duration, null),
    edit([...layer, 'begin'], 'foo'), edit(picture, 'javascript:foo'),
    edit(['invented'], 1), edit([...layer, 'elems', 0, 'pose', 'width'], -1),
    edit([...layer, 'triggerAreas', 0, 'pos', 'left'], 101),
    { ...edit(duration, 1.5), expected: 2 }, edit([...layer, 'image'], replacement)]) {
    assert.throws(() => applySvgChanges(before, [edit([...layer, 'image'], replacement), invalid]));
  }
  assert.deepEqual(before, plan());
});
test('the skill and extension use the same layout validation', async () => {
  const read = async path => (await readFile(new URL(path, import.meta.url), 'utf8')).replaceAll('\r\n', '\n');
  assert.equal(await read('../plugin/blueprint-core.js'), await read('../skills/xiumi-native-layout/scripts/svg/blueprint-core.mjs'));
});
test('the skill can insert a new native reveal between two ordinary modules', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'opslion-reveal-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const p = plan();
  p.blueprint.modules = [p.blueprint.modules[2]];
  p.blueprint.slots = [];
  p.sequence = ['first','last'].map(id => ({ id, source: 0, edits: {} }));
  const packet = { schema: 'xiumi-bridge/v4', mode: 'native-layout', title: '原稿', article: { summary: '摘要' }, nativeLayout: p };
  const spec = { cover: original, panels: [replacement, original], size: [640, 360], after: 'first', fade: 1.25 };
  const args = [fileURLToPath(new URL('../skills/xiumi-native-layout/scripts/svg/svg.mjs', import.meta.url)),
    'reveal', join(dir,'in.json'), join(dir,'spec.json'), join(dir,'out.json')];
  await writeFile(args[2], JSON.stringify(packet));
  await writeFile(args[3], JSON.stringify(spec));
  execFileSync(process.execPath, args);
  const saved = JSON.parse(await readFile(args[4], 'utf8'));
  validateLayoutPlan(saved.nativeLayout);
  const [entry] = svgCatalog(saved.nativeLayout);
  assert.equal(entry.index, 1);
  assert.deepEqual(saved.nativeLayout.sequence.filter(e => e.id !== entry.id), p.sequence);
  const added = saved.nativeLayout.blueprint.modules[entry.source];
  assert.deepEqual(added.col1.constraint.flowCanvasAspectRatio, { x: 640, y: 360 });
  assert.deepEqual(added.col1.items[1].col1.svgAnim[0].animationItems.map(a => [a.type, a.dur]), [['Fade',1.25],['Expand',4]]);
  assert.deepEqual(saved.nativeLayout.blueprint.slots.map(s => s.original), spec.panels);
  assert.deepEqual(saved.article, packet.article);
  assert.equal(saved.title, packet.title);
  assert.deepEqual(JSON.parse(await readFile(args[2], 'utf8')), packet);
});
