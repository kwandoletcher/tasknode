// Use the evidence form of one checkout the way a contributor would, and photograph it.
//   node capture.mjs ROOT OUT_DIR     PLAYWRIGHT_MODULE may point at playwright
// Links are read live: the form's request is answered by that checkout's own server code.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const [root, out] = process.argv.slice(2, 4).map(p => resolve(p));
mkdirSync(out, { recursive: true }); process.chdir(root);
const load = file => import(pathToFileURL(join(root, file)));
const { createServer } = await load('node_modules/vite/dist/node/index.js');
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const checker = existsSync('server/task-evidence-link-check.js') ? (await load('server/task-evidence-link-check.js')).checkEvidenceLinks : null;
const html = `<html><body style="margin:0;background:#fff"><div id="root"></div><script type="module">
import React from 'react'; import { createRoot } from 'react-dom/client'; import '/src/styles.css'; import '/src/features/tasks/task-detail.css';
import { TaskSubmitPanel } from '/src/features/tasks/TaskDetailPanels.jsx';
const e = React.createElement, task = { taskId: 'task_example', status: 'Accepted', statusKey: 'accepted', title: 'Example' };
createRoot(document.getElementById('root')).render(e('div', { className: 'task-modal', style: { position: 'static', padding: 28, width: 'auto', maxWidth: 'none', height: 'auto', maxHeight: 'none', transform: 'none', boxShadow: 'none', opacity: 1, animation: 'none', transition: 'none' } },
  e(TaskSubmitPanel, { accountId: 'acct_example', directOffchain: true, linkedWalletAddress: 'rExample', loading: false, task,
    detail: { task, actions: { canSubmitInitialEvidence: true, browserSubmissionEnabled: true } }, verification: { body: 'Submit the pull request and proof that its tests pass.' } })));
</script></body></html>`;
const server = await createServer({ configFile: false, root, logLevel: 'error', cacheDir: join(out, '.vite'), server: { host: '127.0.0.1', port: 0 }, appType: 'custom', optimizeDeps: { include: ['react', 'react-dom/client', 'lucide-react'] }, plugins: [{ name: 'capture', configureServer(s) { s.middlewares.use(async (q, r, next) => {
  if (q.url === '/api/tasks/evidence-check') { let body = ''; for await (const c of q) body += c;
    r.setHeader('Content-Type', 'application/json');
    return r.end(JSON.stringify({ ok: true, items: await checker(JSON.parse(body)) })); }
  if (q.url.startsWith('/api/')) { r.setHeader('Content-Type', 'application/json'); return r.end('{}'); }
  if (q.url !== '/capture') return next();
  r.setHeader('Content-Type', 'text/html'); r.end(await s.transformIndexHtml(q.url, html)); }); } }] });
await server.listen(); const browser = await chromium.launch(), lines = [];
const tab = await browser.newPage({ viewport: { width: 860, height: 980 } }); tab.on('pageerror', e => { console.error('page error:', e.message); process.exitCode = 1; });
await tab.goto(`http://127.0.0.1:${server.httpServer.address().port}/capture`);
const card = n => tab.locator('.task-evidence-list > .task-evidence-card').nth(n);
await card(0).waitFor({ timeout: 60000 });
await card(0).getByRole('tab', { name: 'Commit' }).click(); await card(0).locator('input').fill('https://github.com/postfiatorg/tasknode/pull/589');
await tab.getByRole('button', { name: 'Add another evidence item' }).click();
await card(1).getByRole('tab', { name: 'URL' }).click(); await card(1).locator('input').fill('https://github.com/postfiatorg/tasknode/pull/999999');
await tab.locator('.task-submit-confirm input').check();
const shot = async name => { const said = await tab.locator('.task-link-check-result p').allInnerTexts(), button = await tab.getByRole('button', { name: 'Check links' }).count();
  lines.push(`${name}: check button ${button ? 'yes' : 'no'} | ${said.length ? said.join(' | ') : 'nothing said about either link'} | submit button ${await tab.getByRole('button', { name: /Submit evidence|Unlock wallet|Open wallet/ }).isEnabled() ? 'ready' : 'waiting'}`); const photo = await tab.screenshot({ path: join(out, `${name}.png`), fullPage: true });
  if (photo.length < 20000) throw new Error(`${name}.png is nearly blank`); };
await shot('1-filled');
if (checker) {
  const check = async () => { const answered = tab.waitForResponse('**/api/tasks/evidence-check'); await tab.getByRole('button', { name: 'Check links' }).click(); await answered; await tab.getByRole('button', { name: 'Check links' }).waitFor(); await tab.waitForTimeout(200); };
  await check(); await shot('2-checked');
  await tab.getByRole('button', { name: 'Send as URL' }).click(); await card(1).locator('input').fill('https://raw.githubusercontent.com/postfiatorg/tasknode/main/README.md');
  await check(); await tab.locator('.task-submit-confirm input').check(); await shot('3-fixed');
}
await browser.close(); await server.close(); writeFileSync(join(out, 'text.txt'), lines.join('\n') + '\n'); console.log(lines.join('\n'));
