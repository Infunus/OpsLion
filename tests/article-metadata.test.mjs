import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { articleMetadataForImport, writeArticleMetadataInPage } from '../plugin/article-metadata.js';

// Xiumi delays the author binding and finishes editing on blur. The input can
// already show the new name while a save still takes the previous name.
function authorEditor({ acceptAuthor = true } = {}) {
  class Input extends EventTarget {
    tagName = 'INPUT';
    get value() { return this.text ?? ''; }
    set value(value) { this.text = value; }
    getClientRects() { return [{}]; }
  }
  const field = new Input();
  field.value = '旧署名';
  const draft = { wx_author: field.value };
  const model = {
    $viewValue: field.value,
    $modelValue: field.value,
    $setViewValue(value) { this.$viewValue = value; },
    $commitViewValue() { this.$modelValue = this.$viewValue; }
  };
  field.addEventListener('input', () => model.$setViewValue(field.value));
  field.addEventListener('blur', () => {
    if (acceptAuthor) draft.wx_author = model.$modelValue;
  });
  const body = {}, comp = {}, href = 'https://xiumi.us/studio/v5#/paper/for/new/cube/0';
  const scope = { $root: {}, $apply: fn => fn() };
  const services = {
    tower: { require: () => ({ data: () => draft }) },
    tnScrolledPageManager: { getActivePage: () => ({ find: () => ({ compInst: () => ({ comp }) }) }) }
  };
  const angular = { element: el => el === body
    ? { injector: () => ({ get: name => services[name] }) }
    : { controller: () => model, scope: () => scope } };
  const context = {
    location: new URL(href), window: { angular, __opslionImportTarget_v1: { id: 'job', href, comp } },
    document: { body, querySelectorAll: selector => selector === 'input.author' ? [field] : [] },
    HTMLInputElement: Input, HTMLTextAreaElement: class {}, Event, FocusEvent: Event
  };
  const write = runInNewContext('(' + writeArticleMetadataInPage.toString() + ')', context);
  return { field, draft, model, write };
}

test('导入按包内姓名填写，返回时作者栏和供保存的稿件均已更新', () => {
  for (const author of ['大信科', '数学学院学生会']) {
    const { field, draft, model, write } = authorEditor();
    const result = write(articleMetadataForImport({ author }), 'job');
    assert.equal(result.ok, true, result.message);
    assert.equal(field.value, author);
    assert.equal(model.$modelValue, author);
    assert.equal(draft.wx_author, author);
  }
});

test('无署名的导入包跳过作者栏并保留目标稿件的作者', () => {
  for (const input of [undefined, null, {}, { author: '' }, { author: '  ' }, { author: null }]) {
    const { field, draft, write } = authorEditor();
    const metadata = articleMetadataForImport(input);
    assert.deepEqual(metadata, { sourceUrl: '' });
    const result = write(metadata, 'job');
    assert.equal(result.ok, true, result.message);
    assert.equal(result.filled.includes('author'), false);
    assert.equal(field.value, '旧署名');
    assert.equal(draft.wx_author, '旧署名');
  }
});

test('无署名时照常填写包内其他信息，并校验作者的类型', () => {
  const fields = { title: '活动丨联合辅导', summary: '报名已开放', sourceUrl: 'https://example.org/article' };
  assert.deepEqual(articleMetadataForImport({ ...fields, author: null }), fields);
  assert.throws(() => articleMetadataForImport({ author: 123 }), /author 必须是文字/);
});

test('秀米仍保留旧署名时不报告填写成功', () => {
  const { field, draft, write } = authorEditor({ acceptAuthor: false });
  const result = write({ author: '大信科' }, 'job');
  assert.equal(field.value, '大信科');
  assert.equal(draft.wx_author, '旧署名');
  assert.equal(result.ok, false);
  assert.match(result.message, /作者/);
});
