const KEY = 'uiTheme';
const THEMES = [
  { id: 'lion', name: '小狮子', colors: ['#f1cf49', '#805331', '#b84432'] },
  { id: 'forest', name: '苔绿', colors: ['#345b43', '#97b399', '#eaf1e7'] },
  { id: 'ocean', name: '海蓝', colors: ['#2c619b', '#91b3d5', '#e5effa'] },
  { id: 'lavender', name: '雾紫', colors: ['#745193', '#b59bcd', '#eee6f6'] },
  { id: 'rose', name: '蔷薇', colors: ['#a34d65', '#d69aab', '#f8e6eb'] },
  { id: 'amber', name: '麦金', colors: ['#88611e', '#c3a566', '#f3e9d1'] },
  { id: 'night', name: '夜幕', colors: ['#0d1117', '#4493f8', '#1e4f91'] },
];
let current = 'lion', revision = 0, pickerCount = 0;
const pickers = new Set();
let transitionTimer;
const normalize = id => THEMES.some(t => t.id === id) ? id : 'lion';
function apply(id, animate = false) {
  const next = normalize(id);
  const root = document.documentElement;
  if (animate && root.dataset.theme && next !== current && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    root.classList.add('theme-transition');
    clearTimeout(transitionTimer);
    transitionTimer = setTimeout(() => root.classList.remove('theme-transition'), 440);
  }
  current = next;
  document.documentElement.dataset.theme = current;
  for (const picker of pickers) {
    for (const radio of picker.querySelectorAll('input')) radio.checked = radio.value === current;
    const button = picker.querySelector('button');
    const name = THEMES.find(t => t.id === current).name;
    button.setAttribute('aria-label', `切换主题，当前：${name}`);
    button.title = `切换主题 · ${name}`;
  }
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !Object.hasOwn(changes, KEY)) return;
  revision++;
  apply(changes[KEY].newValue, true);
});
const readRevision = revision;
chrome.storage.local.get(KEY).then(saved => {
  if (revision === readRevision) apply(saved[KEY]);
}).catch(() => { if (revision === readRevision) apply('lion'); });

export function mountThemePicker(host) {
  if (!host || host.dataset.themeMounted) return;
  host.dataset.themeMounted = 'true';
  host.classList.add('theme-picker');
  const id = `theme-panel-${++pickerCount}`;
  host.innerHTML = `<button class="theme-toggle" type="button" aria-label="切换主题" aria-expanded="false" aria-controls="${id}">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m8 3-5 3-2 5 4 2 2-3v11h10V10l2 3 4-2-2-5-5-3c0 2-2 3-4 3S8 5 8 3Z"/></svg>
    </button><div class="theme-panel" id="${id}" hidden><fieldset><legend>界面主题</legend><div class="theme-options"></div></fieldset><p class="theme-note" role="status" hidden></p></div>`;
  const button = host.querySelector('button'), panel = host.querySelector('.theme-panel'), note = host.querySelector('.theme-note');
  const group = host.querySelector('.theme-options');
  for (const theme of THEMES) {
    const label = document.createElement('label');label.className = 'theme-option';
    label.dataset.themeOption = theme.id;
    const input = document.createElement('input');input.type = 'radio';input.name = id;input.value = theme.id;
    const name = document.createElement('span');name.textContent = theme.name;
    const swatches = document.createElement('span');swatches.className = 'theme-swatches';swatches.setAttribute('aria-hidden', 'true');
    for (const color of theme.colors) { const dot = document.createElement('i');dot.style.backgroundColor = color;swatches.append(dot); }
    label.append(input, name, swatches);group.append(label);
    input.addEventListener('change', async () => {
      if (!input.checked) return;
      const version = ++revision;
      apply(theme.id, true);
      note.classList.remove('theme-error');note.textContent = '';note.hidden = true;
      try { await chrome.storage.local.set({ [KEY]: theme.id }); }
      catch { if (revision === version) { note.textContent = '当前已切换，但未能保存主题，请重试';note.classList.add('theme-error');note.hidden = false; } }
    });
  }
  function close() { panel.hidden = true;button.setAttribute('aria-expanded', 'false'); }
  button.addEventListener('click', () => {
    const opening = panel.hidden;panel.hidden = !opening;button.setAttribute('aria-expanded', String(opening));
  });
  host.addEventListener('keydown', e => {
    if (e.key === 'Escape' && !panel.hidden) { e.preventDefault();close();button.focus(); }
  });
  document.addEventListener('pointerdown', e => { if (!host.contains(e.target)) close(); });
  document.addEventListener('focusin', e => { if (!host.contains(e.target)) close(); });
  pickers.add(host);apply(current);
}
for (const host of document.querySelectorAll('[data-theme-control]')) mountThemePicker(host);
