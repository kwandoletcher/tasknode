// Render the three B24 pages of one checkout from a saved chain answer: a photo and the text of each.
//   node capture.mjs ROOT ANSWERS_DIR OUT_DIR HEIGHT     PLAYWRIGHT_MODULE may point at playwright
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const [root, answers, out] = process.argv.slice(2, 5).map(p => resolve(p)), height = Number(process.argv[5]);
mkdirSync(out, { recursive: true }); process.chdir(root);
const { createServer } = await import(pathToFileURL(join(root, 'node_modules/vite/dist/node/index.js')));
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
const answer = slug => { const d = JSON.parse(readFileSync(join(answers, `${slug}.json`), 'utf8')); d.proof.current_height = height; return d; };
const page = view => `<html><body style="margin:0;background:#faf9f6"><div id="root"></div><script type="module">
import React from 'react'; import { createRoot } from 'react-dom/client'; import '/src/styles.css'; import '/src/features/wallet/l1/l1-wallet.css';
import Profile from '/src/features/wallet/l1/profile/index.jsx'; import Gallery from '/src/features/wallet/l1/gallery/index.jsx'; import { readCoin } from '/src/features/wallet/l1/gallery/model.js';
const view = ${JSON.stringify(view)}, root = createRoot(document.getElementById('root'));
if (view === 'profile') root.render(React.createElement(Profile));
else { const coins = await Promise.all(['b24', 'bmnrc'].map(async slug => { const d = await (await fetch('/api/l1/navcoin/profiles/' + slug)).json(); return readCoin(null, { ...d.coin, chain: { proof: d.proof, asset: { asset: d.asset }, book: null, pool: null } }); }));
  root.render(React.createElement('div', { className: 'l1w', style: { padding: 24 } }, React.createElement(Gallery, { gallery: { coins, loading: false, readAt: 0, refresh() {} }, selectedCoin: view === 'coin' ? 'b24' : null, onSelectCoin() {}, onNavigate() {} }))); }
</script></body></html>`;
const server = await createServer({ configFile: false, root, logLevel: 'error', cacheDir: join(out, '.vite'), server: { host: '127.0.0.1', port: 0 }, appType: 'custom', optimizeDeps: { include: ['react', 'react-dom/client', 'lucide-react'] }, plugins: [{ name: 'capture', configureServer(s) { s.middlewares.use(async (q, r, next) => {
  const url = new URL(q.url, 'http://x'), slug = /^\/api\/l1\/navcoin\/profiles\/(\w+)$/.exec(url.pathname)?.[1];
  if (slug) { r.setHeader('Content-Type', 'application/json'); return r.end(JSON.stringify(answer(slug))); }
  if (url.pathname !== '/capture') return next();
  r.setHeader('Content-Type', 'text/html'); r.end(await s.transformIndexHtml(q.url, page(url.searchParams.get('view')))); }); } }] });
await server.listen(); const browser = await chromium.launch(); const lines = [];
for (const [view, ready, box, size] of [['list', 'article[aria-label="B24 NAVCoin"]', 'article[aria-label="B24 NAVCoin"] [data-label="Latest reading"]', 520], ['coin', '.l1-coin-price', '.l1-coin-price', 700], ['profile', '.profile-summary', '.profile-summary > :first-child', 900]]) {
  const tab = await browser.newPage({ viewport: { width: 1180, height: size } }); tab.on('pageerror', e => { console.error('page error:', e.message); process.exitCode = 1; });
  await tab.goto(`http://127.0.0.1:${server.httpServer.address().port}/capture?view=${view}`); await tab.locator(ready).first().waitFor({ timeout: 60000 });
  let text = (await tab.locator(box).first().innerText()).split('\n').map(l => l.trim()).filter(Boolean);
  if (view === 'profile') text = text.slice(0, 1).concat(text.flatMap((l, i) => /^(Reading age|Price usable)/.test(l) ? [`${l}: ${text[i + 1]}`] : /^Stale/.test(l) ? [l] : []));
  if (view === 'coin') text = text.filter(l => /NAV per|^\$|blocks old|STALE|USABLE|Usable|Within|stale|took this price|older than/.test(l));
  lines.push(`${view}: ${text.join(' | ')}`); await tab.screenshot({ path: join(out, `${view}.png`) }); await tab.close(); }
await browser.close(); await server.close(); writeFileSync(join(out, 'text.txt'), lines.join('\n') + '\n'); console.log(lines.join('\n'));
