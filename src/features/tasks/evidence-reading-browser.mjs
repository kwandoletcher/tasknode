// The list of how evidence was read, beside the reviewer's question and beside the result, in the real task window, in a
// real browser, on a real Postgres database. Needs DATABASE_URL (a migrated test database) and CHROME_BIN.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, get } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "vite";
import { acceptedTask, askQuestion, decideReward, LINKS, removeAll } from "../../../scripts/evidence-reading-fixture.mjs";
import { closePool } from "../../../server/db/pool.js";
import { handleTaskReadRoute } from "../../../server/task-routes.js";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
process.env.TASKNODE_DATABASE_ENABLED = "true";
const artifacts = join(process.cwd(), "artifacts", "evidence-reading");
await mkdir(artifacts, { recursive: true });
const profile = await mkdtemp(join(artifacts, "profile-"));
const failures = [];
const check = (name, actual, wanted) => {
  try { assert.deepEqual(actual, wanted); } catch { failures.push(`${name}: ${JSON.stringify(actual)}, should be ${JSON.stringify(wanted)}`); }
};
const json = (res, status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };

// The review runs first. Its stand-ins replace this process's fetch, so the browser is driven without it.
const links = ["long page", "server error the second time"];
const asked = await acceptedTask("page_question");
await askQuestion(asked, links);
const paid = await acceptedTask("page_result");
await askQuestion(paid, links);
await decideReward(paid, links);
const before = await acceptedTask("page_failed");
await askQuestion(before, ["missing link", "address inside Task Node's network"]);
globalThis.fetch = (url) => new Promise((resolve, reject) => {
  get(url, (response) => { let text = ""; response.on("data", (chunk) => { text += chunk; }); response.on("end", () => resolve(new Response(text))); }).on("error", reject);
});
const { browserFixture } = await import("../../../scripts/browser-fixture-driver.mjs");

let server, chrome, browser;
try {
  const { output } = await build({ configFile: false, logLevel: "warn", build: { write: false, rolldownOptions: { input: "src/features/tasks/evidence-reading-page.jsx" } } });
  const entry = output.find((asset) => asset.isEntry).fileName;
  const styles = output.filter((asset) => asset.fileName.endsWith(".css")).map((asset) => `<link rel="stylesheet" href="/${asset.fileName}">`).join("");
  server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (url.pathname === "/task") {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">${styles}<body class="app-shell" data-task="${url.searchParams.get("id")}" data-account="${asked.accountId}" data-wallet="${asked.walletAddress}"><div id="root"></div><script type="module" src="/${entry}"></script>`);
      return;
    }
    if (url.pathname === "/api/tasks/detail") {
      await handleTaskReadRoute({ getTaskWallets: async () => ({ active: asked.walletAddress, legacy: "" }), json, req, res, session: { accountId: asked.accountId }, url }).catch((error) => json(res, 500, { ok: false, error: error.message }));
      return;
    }
    const asset = output.find((item) => `/${item.fileName}` === url.pathname);
    if (!asset) { json(res, 404, { ok: false }); return; }
    res.setHeader("content-type", asset.type === "chunk" ? "text/javascript" : "text/css");
    res.end(asset.code ?? asset.source);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  chrome = spawn(process.env.CHROME_BIN || "google-chrome", ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--lang=en-US",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
  let port = 0;
  for (let attempt = 0; !port && attempt < 100; attempt += 1) {
    port = Number((await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0]);
    if (!port) await delay(100);
  }
  if (!port) throw new Error("Chrome did not start");
  browser = await browserFixture({ port });
  const show = async (task, name, ready) => {
    const page = await browser.page({ url: "about:blank" });
    await page.command("Emulation.setDeviceMetricsOverride", { width: 1100, height: 1250, deviceScaleFactor: 1, mobile: false });
    await page.command("Page.navigate", { url: `http://127.0.0.1:${server.address().port}/task?id=${task.taskId}` });
    await page.until(`document.body.innerText.toLowerCase().includes(${JSON.stringify(ready.toLowerCase())})`);
    await page.until("document.querySelectorAll('.evidence-reading li').length > 0").catch(() => {});
    const rows = await page.evaluate("[...document.querySelectorAll('.evidence-reading li')].map(row => row.innerText.split('\\n').map(line => line.trim()).filter(Boolean).join(' | '))");
    await page.evaluate("document.querySelector('.evidence-reading')?.scrollIntoView({ block: 'center' })");
    await delay(200);
    await writeFile(join(artifacts, `${name}.png`), Buffer.from((await page.command("Page.captureScreenshot")).data, "base64"));
    console.log(`\n${name}: ${rows.length} rows${rows.map((row) => `\n  ${row}`).join("")}`);
    return rows;
  };
  const own = "Claim | Submission, item 1 | Your own text. It counts as a claim, because there is no public link to open.";
  const long = `Opened, cut | Submission, item 2 | 6,000 of 41,000 characters | ${LINKS["long page"].url} | The reviewer got 6,000 of 41,000 characters.`;
  const flaky = `Opened | Submission, item 3 | ${LINKS["server error the second time"].url} | The reviewer got all of it.`;
  check("Beside the question", await show(asked, "with-the-question", "Verification requested"), [own, long, flaky]);
  check("Beside the result", await show(paid, "with-the-result", "Reward outcome"), [own, long,
    `${flaky} For the reward the address answered with a server error (503), so the first reading was used.`,
    "Claim | Answer, item 1 | Your own text. It counts as a claim, because there is no public link to open."]);
  check("Links that did not open", await show(before, "links-that-failed", "Verification requested"), [own,
    `Not opened | Submission, item 2 | ${LINKS["missing link"].url} | The address answered 404. It may be private or gone.`,
    `Not opened | Submission, item 3 | ${LINKS["address inside Task Node's network"].url} | Task Node did not open this address. It is not a public web address, or it was not found.`]);

  console.log(`\n${failures.length ? `${failures.length} wrong:\n- ${failures.join("\n- ").slice(0, 9000)}` : "evidence list ok: the member sees how each link was read"}`);
  assert.equal(failures.length, 0, "the member must see how each link was read");
} finally {
  browser?.close().catch(() => {});
  if (chrome) { chrome.kill(); await once(chrome, "exit"); }
  server?.close();
  server?.closeAllConnections();
  await removeAll();
  await closePool();
  await delay(300);
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
