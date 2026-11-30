// Only exposed through Chrome / Edge extension details > Extension options.
import { readEvents, downloadHistory, clearEvents } from './diagnostics.js';
const $ = id => document.getElementById(id);
async function update() {
  try {
    const events = await readEvents();
    const errors = events.filter(e => e.level === 'error').length;
    $('summary').textContent = `共 ${events.length} 条日志，错误 ${errors} 条`;
  } catch (error) { $('summary').textContent = `无法读取本地记录：${error.message}`; }
}
$('export').addEventListener('click', async () => {
  $('export').disabled = true;
  try { const report = await downloadHistory(); $('message').textContent = `已下载 ${report.count} 条历史记录`; }
  catch (error) { $('message').textContent = `导出失败：${error.message}`; }
  finally { $('export').disabled = false; }
});
$('clear').addEventListener('click', async () => {
  if (!confirm('确定删除本机保存的全部日志吗？')) return;
  try { await clearEvents(); await update(); $('message').textContent = '历史日志已清空'; }
  catch (error) { $('message').textContent = `清理失败：${error.message}`; }
});
void update();
