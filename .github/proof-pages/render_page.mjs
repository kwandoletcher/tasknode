// Renders the wallet's own proof page in a browser, reading a running postfiat-node, and prints its text.
// usage: node render_page.mjs TASKNODE_DIR RPC_PORT COIN.json [PICTURE.png]
import { mkdtempSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const [dir, port, coinFile, picture] = process.argv.slice(2);
const load = path => import(pathToFileURL(`${dir}/${path}`).href);
const { createServer } = await import(pathToFileURL(createRequire(`${dir}/package.json`).resolve('vite')).href);
const { createProfileHandler } = await load('server/l1/navcoin-profile.js');
const { createProfileRpc } = await load('server/l1/profile/rpc.js');
const coin = { slug: 'rehearsal', name: 'NAV', valuation_decimals: 6, asset_id: JSON.parse(readFileSync(coinFile, 'utf8')).asset_id };
const handler = createProfileHandler({ rpc: createProfileRpc({ L1_PROFILE_RPC_URL: `tcp://127.0.0.1:${port}` }), coins: async () => [coin], ethereum: async () => null, ethereumHistory: async () => [] });
const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const page = `<!doctype html><html><body style="margin:0;background:#fff"><div id="root"></div><script type="module">
import React from 'react'; import { createRoot } from 'react-dom/client'; import '/src/styles.css'; import Profile from '/src/features/wallet/l1/profile/index.jsx';
createRoot(document.getElementById('root')).render(React.createElement(Profile, { slug: 'rehearsal', epoch: '1' }));
</script></body></html>`;
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright');
process.chdir(dir);
const vite = await createServer({ root: dir, configFile: false, logLevel: 'error', cacheDir: mkdtempSync(join(tmpdir(), 'vite-')), server: { host: '127.0.0.1', port: 0 }, appType: 'custom', plugins: [{ name: 'proof-page', configureServer: server => { server.middlewares.use(async (req, res, next) => {
  const url = new URL(req.url, 'http://localhost');
  if (await handler({ req, res, url, json })) return;
  if (url.pathname !== '/page') return next();
  res.setHeader('Content-Type', 'text/html'); res.end(await server.transformIndexHtml(req.url, page));
}); } }] });
await vite.listen();
const browser = await chromium.launch(), tab = await browser.newPage({ viewport: { width: 1000, height: 1300 } });
tab.on('pageerror', error => { console.error('page error:', error.message); process.exitCode = 1; });
await tab.goto(`http://127.0.0.1:${vite.httpServer.address().port}/page`);
await tab.getByText(/Live data could not be read|Accepted submit and finalize receipts|Evidence incomplete/).first().waitFor({ timeout: 60000 });
const main = (await tab.locator('main').innerText()).split('\n').map(line => line.trim()).filter(Boolean), from = main.findIndex(line => /^Refresh$/i.test(line)) + 1;
const end = main.findIndex(line => line === 'Proof and attestation');
const skip = /^((Reading|Finalized) time|(Proven|Attested|Reported) value)$/; // each with the value after it
const shown = main.slice(from, end < 0 ? undefined : end).filter((line, i, all) => !skip.test(line) && !skip.test(all[i - 1] || '') && line.length < 121
  && !/^(Proven|Attested|Reported): |^Amounts show|^Literal on-chain receipt$/.test(line));
console.log(shown.join(' | ').replace(/\b([0-9a-f]{12})[0-9a-f]{84}\b/g, '$1…'));
if (picture) await tab.screenshot({ path: picture });
await browser.close(); await vite.close(); process.exit();
