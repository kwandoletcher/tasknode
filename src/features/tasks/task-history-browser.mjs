// The task page of a made-up member with 2,171 paid tasks, in a real browser on a real Postgres database.
// Needs DATABASE_URL (a migrated test database) and CHROME_BIN, like the repo's other browser checks.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "vite";
import { browserFixture } from "../../../scripts/browser-fixture-driver.mjs";
import { closePool, query } from "../../../server/db/pool.js";
import { handleTaskReadRoute } from "../../../server/task-routes.js";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
process.env.TASKNODE_DATABASE_ENABLED = "true";
const artifacts = join(process.cwd(), "artifacts", "task-history");
await mkdir(artifacts, { recursive: true });
const profile = await mkdtemp(join(artifacts, "profile-"));
const run = Date.now().toString(36);
const members = ["big", "small"].map((label) => ({ accountId: `acct_page_${label}_${run}`, wallet: `rPage${label}${run}` }));
const insert = (member, tag, status, count, from) => query(
  `INSERT INTO task_projections (task_id, account_id, subject_wallet, status, title, task_kind, reward_offer_pft, reward_actual_pft, source, updated_at, last_event_at)
   SELECT 'page_' || $1 || '_' || $4 || '_' || n, $2, $3, $5, 'Made-up ' || $4 || ' task ' || n, 'personal', 1, 1, 'direct_write', $7::timestamptz + n * interval '1 second', $7::timestamptz + n * interval '1 second'
   FROM generate_series(1, $6::int) n`,
  [run, member.accountId, member.wallet, tag, status, count, from]
);
const json = (res, status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
let server, chrome, browser;
try {
  const [big, small] = members;
  await insert(big, "paid", "rewarded", 2171, "2026-01-02T00:00:00Z");
  await insert(big, "open", "accepted", 1, "2026-01-01T00:00:00Z");
  await insert(small, "few", "rewarded", 3, "2026-01-02T00:00:00Z");

  const { output } = await build({ configFile: false, logLevel: "warn", build: { write: false, rolldownOptions: { input: "src/features/tasks/task-history-fixture.jsx" } } });
  const entry = output.find((asset) => asset.isEntry).fileName;
  const styles = output.filter((asset) => asset.fileName.endsWith(".css")).map((asset) => `<link rel="stylesheet" href="/${asset.fileName}">`).join("");
  let signedIn = big;
  server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/fixture") {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">${styles}<body class="app-shell"><div id="root"></div><script type="module" src="/${entry}"></script>`);
      return;
    }
    if (url.pathname === "/api/tasks") {
      signedIn = members.find((member) => member.accountId === req.headers["x-member"]) || signedIn;
      await handleTaskReadRoute({ getTaskWallets: async () => ({ active: signedIn.wallet, legacy: "" }), json, req, res, session: { accountId: signedIn.accountId }, url })
        .catch((error) => json(res, error.status || 500, { ok: false }));
      return;
    }
    const asset = output.find((item) => `/${item.fileName}` === url.pathname);
    if (!asset) { json(res, 404, {}); return; }
    res.setHeader("content-type", asset.type === "chunk" ? "text/javascript" : "text/css");
    res.end(asset.code ?? asset.source);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  chrome = spawn(process.env.CHROME_BIN || "google-chrome", ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
    "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
  let port = 0;
  for (let attempt = 0; !port && attempt < 100; attempt += 1) {
    port = Number((await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0]);
    if (!port) await delay(100);
  }
  if (!port) throw new Error("Chrome did not start");
  browser = await browserFixture({ port });
  const page = await browser.page({ url: `http://127.0.0.1:${server.address().port}/fixture` });
  await page.command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await page.until("window.ready === true");
  const show = (member) => page.evaluate(`window.show(${JSON.stringify(member)})`);
  const settle = () => page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
  const summary = () => page.evaluate("document.querySelector('.tasks-copy-header p').innerText.replace(/\\s+/g, ' ')");
  const tabs = () => page.evaluate("[...document.querySelectorAll('.tasks-copy-tabs button')].map(b => b.innerText.replace(/\\s+/g, ' ')).join(', ')");
  const rows = () => page.evaluate("document.querySelectorAll('.task-row').length");
  const openTab = (label) => page.evaluate(`[...document.querySelectorAll('.tasks-copy-tabs button')].find(b => b.innerText.startsWith('${label}')).click()`);
  const button = "[...document.querySelectorAll('button')].find(b => b.textContent === 'Show older tasks')";
  const shot = async (name) => writeFile(join(artifacts, `${name}.png`), Buffer.from((await page.command("Page.captureScreenshot")).data, "base64"));

  await show(big); await openTab("Outstanding"); await settle();
  // With nothing open the page moves on to Rewarded by itself, so only the open task's own title counts here.
  const openListed = await page.evaluate("[...document.querySelectorAll('.task-row .task-title')].filter(t => t.innerText.includes('open')).length");
  console.log(`Page of the member with 2,171 paid tasks and one older open task\n  header: ${await summary()}\n  tabs: ${await tabs()}\n  open tasks listed: ${openListed}`);
  await openTab("Refused"); await settle();
  const emptyTab = await page.evaluate("document.body.innerText.includes('No refused tasks')");
  console.log(`  the empty Refused tab says so: ${emptyTab}`);
  await openTab("Rewarded"); await page.until("document.querySelectorAll('.task-row').length > 1");
  const firstPage = await rows();
  console.log(`  paid tasks on the first page: ${firstPage}`);
  await page.evaluate("document.querySelector('.tasks-older')?.scrollIntoView()");
  await shot("rewarded-first-page");
  let presses = 0;
  while (presses < 60 && await page.evaluate(`Boolean(${button})`)) {
    const before = await rows();
    await page.evaluate(`${button}.click()`);
    await page.until(`document.querySelectorAll('.task-row').length > ${before}`);
    presses += 1;
    if (presses === 1) {
      // New tasks arrive and the page refreshes while an older page is open.
      const listed = "[...document.querySelectorAll('.task-row .task-title')].map(t => t.innerText)";
      const seen = await page.evaluate(listed);
      await insert(big, "fresh", "rewarded", 3, "2026-06-01T00:00:00Z");
      await page.evaluate("window.refresh()"); await settle();
      const now = new Set(await page.evaluate(listed));
      const lost = seen.filter((title) => !now.has(title));
      console.log(`  after a refresh with 3 new tasks: ${now.size} rows, ${lost.length} of the ${seen.length} earlier rows gone`);
      assert.equal(lost.length, 0, "a refresh must not take rows away");
      await query("DELETE FROM task_projections WHERE task_id LIKE $1", [`page_${run}_fresh_%`]);
      await page.evaluate("window.refresh()"); await settle();
    }
  }
  const all = await page.evaluate("new Set([...document.querySelectorAll('.task-row .task-title')].map(t => t.innerText).filter(t => t.includes('paid'))).size");
  console.log(`  paid tasks after pressing "Show older tasks" ${presses} times: ${all}`);
  await page.evaluate("window.scrollTo(0, document.body.scrollHeight)");
  await shot("rewarded-all");
  await show(small); await settle();
  const leaked = await page.evaluate("document.body.innerText.includes('Made-up paid task')");
  console.log(`  another member signs in: ${await rows()} rows, the first member's tasks visible: ${leaked}`);

  assert.equal(openListed, 1, "the older open task must be listed");
  assert.equal(emptyTab, true, "an empty tab must say so");
  assert.equal(all, 2171, "every paid task must be reachable");
  assert.equal(leaked, false);
  console.log("task page ok");
} finally {
  browser?.close().catch(() => {});
  if (chrome) { chrome.kill(); await once(chrome, "exit"); }
  server?.close();
  await query("DELETE FROM task_projections WHERE task_id LIKE $1", [`page_${run}_%`]).catch(() => {});
  await closePool();
  await delay(300);
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
