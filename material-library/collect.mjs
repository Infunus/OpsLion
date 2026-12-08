// Node 20+, Playwright, and a Chromium browser with unpacked extensions enabled.
import { mkdtemp, mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
const [dest, ...tags] = process.argv.slice(2);
if (!dest) throw new Error('Usage: node collect.mjs SNAPSHOT_DIRECTORY');
const dir = resolve(dest);
await mkdir(dir, {recursive:true});
const browserModule = process.env.OPSLION_PLAYWRIGHT;
const {chromium} = await import(browserModule ? pathToFileURL(resolve(browserModule)).href : 'playwright');
const plugin = fileURLToPath(new URL('../plugin', import.meta.url));
const profile = await mkdtemp(join(tmpdir(), 'opslion-catalog-'));
const context = await chromium.launchPersistentContext(profile, {headless:true, channel:process.env.OPSLION_BROWSER || 'msedge',
  args:['--disable-extensions-except=' + plugin,'--load-extension=' + plugin]});
const atomic = async (name, value) => {
  await writeFile(name+'.tmp',value);
  await rename(name+'.tmp',name);
};
try {
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const ui = await context.newPage();
  await ui.goto(new URL('popup.html', worker.url()).href);
  const groups = await ui.evaluate(async () => (await import('./template-library.js')).materialCategories());
  const known = new Set(await readdir(dir));
  const limit = 50;
  const metadata = {schema:1, started:new Date().toISOString(), limit, groups};
  if (known.has('categories.json')) {
    const prior = JSON.parse(await readFile(join(dir,'categories.json'),'utf8'));
    if (prior.limit !== limit || JSON.stringify(prior.groups) !== JSON.stringify(groups)) throw new Error('分类或分页规格已变，请使用新目录重新采集');
    metadata.started = prior.started;
  }
  await atomic(join(dir,'categories.json'), JSON.stringify(metadata));
  async function fetchPage(id,page,size=limit,order='DESC') {
    for (let attempt=0;;attempt++) {
      try {
        const base64 = await ui.evaluate(async ([id,page,limit,order]) => {
          const {materialPage} = await import('./template-library.js');
          const data = await materialPage(id,page,limit,order);
          const zipped = await new Response(new Blob([JSON.stringify(data)]).stream().pipeThrough(new CompressionStream('gzip'))).blob();
          return new Promise((done, fail) => {
            const reader = new FileReader();
            reader.onerror = () => fail(reader.error);
            reader.onload = () => done(reader.result.split(',')[1]);
            reader.readAsDataURL(zipped);
          });
        }, [id,page,size,order]);
        return Buffer.from(base64,'base64');
      } catch (error) {
        if (attempt >= 3 || /HTTP (401|403)/.test(error.message)) throw error;
        await delay([3000,10000,30000][attempt]);
      }
    }
  }
  const rules = [];
  for (const file of ['selection.json','activity-selection.json','popular-selection.json']) {
    rules.push(...JSON.parse(await readFile(new URL(file, import.meta.url), 'utf8')));
  }
  const leaves = groups.flatMap(g => g.childTags);
  for (const tag of new Set(tags.length ? tags : rules.map(rule => rule[0]))) {
    const leaf = leaves.find(item => item.tag_name === tag);
    if (!leaf) throw new Error('秀米目录缺少所选标签 '+tag);
    for (const [suffix, size, order] of [['0',limit,'DESC'], ['classic',20,'ASC']]) {
      const name = 'pick-'+leaf.tag_id+'-'+suffix+'.json.gz';
      if (!known.has(name)) {
        await atomic(join(dir,name),await fetchPage(leaf.tag_id,0,size,order));
        await delay(300);
      }
    }
    console.log(tag);
  }
} finally { await context.close(); }
