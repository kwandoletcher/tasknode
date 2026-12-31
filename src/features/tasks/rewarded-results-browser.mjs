// The Rewarded tab of a made-up member with 230 paid tasks: a small test page in a real browser, with the real task page,
// the real routes and a real Postgres database.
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
import { CASES, closePool, id, json, rewardedTask, seed, website } from "../../../scripts/rewarded-results-fixture.mjs";

const artifacts = join(process.cwd(), "artifacts", "rewarded-results");
await mkdir(artifacts, { recursive: true });
const profile = await mkdtemp(join(artifacts, "profile-"));
const failures = [];
const check = (name, actual, wanted) => {
  try { assert.deepEqual(actual, wanted); } catch { failures.push(`${name}: ${JSON.stringify(actual)}, should be ${JSON.stringify(wanted)}`); }
};
let server, chrome, browser;
try {
  const members = await seed();
  members.empty = { ...members.owner, wallet: "rMadeUpEmpty" };
  members.sameWallet = { ...members.other, wallet: members.owner.wallet };
  for (const [name, member] of Object.entries(members)) member.name = name;
  const { output } = await build({ configFile: false, logLevel: "warn", build: { write: false, rolldownOptions: { input: "src/features/tasks/rewarded-results-page.jsx" } } });
  const entry = output.find((asset) => asset.isEntry).fileName;
  const styles = output.filter((asset) => asset.fileName.endsWith(".css")).map((asset) => `<link rel="stylesheet" href="/${asset.fileName}">`).join("");
  let signedIn = members.owner, reads = 0, failing = false, open = 0;
  server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    open += 1;
    res.once("close", () => { open -= 1; });
    if (url.pathname === "/page") {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(`<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1">${styles}<body class="app-shell"><div id="root" style="grid-column:1/-1;min-width:0"></div><script type="module" src="/${entry}"></script>`);
    } else if (url.pathname === "/sign-in") {
      signedIn = members[url.search.slice(1)];
      json(res, 200, {});
    } else if (url.pathname.startsWith("/api/tasks")) {
      if (url.pathname === "/api/tasks/results") reads += 1;
      const { status, body } = failing && url.pathname === "/api/tasks/results" ? { status: 500, body: { ok: false } } : await website(signedIn, url.pathname);
      json(res, status, body);
    } else {
      const asset = output.find((item) => `/${item.fileName}` === url.pathname);
      if (!asset) { json(res, 404, {}); return; }
      res.setHeader("content-type", asset.type === "chunk" ? "text/javascript" : "text/css");
      res.end(asset.code ?? asset.source);
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  chrome = spawn(process.env.CHROME_BIN || "google-chrome", ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--lang=en-US",
    "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
  let port = 0;
  for (let attempt = 0; !port && attempt < 100; attempt += 1) {
    port = Number((await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0]);
    if (!port) await delay(100);
  }
  if (!port) throw new Error("Chrome did not start");
  browser = await browserFixture({ port });
  const page = await browser.page({ url: `http://127.0.0.1:${server.address().port}/page` });
  const size = (width, height) => page.command("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width < 600 });
  await size(1100, 1250);
  await page.until("window.ready === true");
  const show = (member) => page.evaluate(`window.show(${JSON.stringify(member)})`);
  // Until every answer is in and the page has been quiet for 400 ms. On main no results are asked for.
  const settle = async () => {
    for (let quiet = 0; quiet < 4; quiet = open ? 0 : quiet + 1) await delay(100);
    await page.until("!document.body.innerText.includes('Loading scores')");
    await page.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
  };
  const text = (selector) => page.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map(e => e.innerText.replace(/\\s+/g, ' ').trim())`);
  const press = (label) => page.evaluate(`(() => { const b = [...document.querySelectorAll('button')].find(b => b.innerText.startsWith('${label}')); b?.click(); return Boolean(b); })()`);
  const shot = async (name) => writeFile(join(artifacts, `${name}.png`), Buffer.from((await page.command("Page.captureScreenshot")).data, "base64"));
  // Title, amount and what the row says about the review.
  const rows = () => page.evaluate(`[...document.querySelectorAll('.task-row')].map(row => [row.querySelector('.task-title').innerText, row.querySelector('.task-reward strong').innerText,
    row.parentElement.querySelector(':scope > .task-result')?.innerText.replace(/\\s+/g, ' ').trim() || 'nothing'])`);
  const rowOf = async (title) => (await rows()).find(([name]) => name === title)?.slice(1).join(" PFT, ") || "not listed";

  await show(members.owner);
  await press("Rewarded");
  await settle();
  await shot("desktop");
  const listed = await rows();
  console.log("Rewarded tab, row by row: title, amount, review");
  for (const [title, amount, review] of listed.filter(([name]) => name in CASES || ["Reward pending", "From the old site"].includes(name))) console.log(`  ${title}: ${amount} PFT, ${review.length > 110 ? `${review.slice(0, 110)}...` : review}`);
  const summary = await text(".paid-summary tr"), notes = await text(".paid-summary p");
  console.log(`Summary:\n  ${[...summary, ...notes].join("\n  ") || "none"}`);
  check("Offer and pay", (await rowOf("Paid in part")).split(" What to fix: The reviewer could not open")[0], "4.5 PFT, 4.5 of 5 PFT · Evidence quality 82 · Completion 95");
  check("Closed without pay", await rowOf("Closed without pay"), "0 PFT, 0 of 5 PFT · Evidence quality 0 · Completion 40 What to fix: Send the file the task asks for.");
  check("No scores", [await rowOf("Paid without scores"), await rowOf("Paid without an event"), await rowOf("From the old site")], ["4 PFT, No scores recorded", "2 PFT, No scores recorded", "5 PFT, No scores recorded"]);
  check("Board", [await rowOf("Decided by a board"), await rowOf("Refused by a board")], ["20 PFT, 20 of 30 PFT · Decided by the board, not scored What to fix: Merge the second half too.", "0 PFT, 0 of 30 PFT · Decided by the board, not scored What to fix: The change was not merged."]);
  check("Badge limit", [(await rowOf("Up to the badge limit")).slice(0, 41), (await rowOf("Paid below the badge limit")).slice(0, 27), (await rowOf("Cut to the badge limit")).slice(0, 27)], ["20 PFT, 20 of 50 PFT (your badge limit) ·", "12 PFT, 12 of 50 PFT · Evid", "20 PFT, 20 of 50 PFT · Evid"]);
  check("What to fix from 84 down", [await rowOf("Evidence of 84"), await rowOf("Evidence of 85")], ["3 PFT, Evidence quality 84 · Completion 96 What to fix: Name the command.", "3 PFT, Evidence quality 85 · Completion 96"]);
  check("No offer", await rowOf("Paid without an offer"), "3 PFT, Evidence quality 93 · Completion 97");
  check("A pending reward stays as it was", await rowOf("Reward pending"), "2 PFT, nothing");
  check("Summary", summary, ["Last 7 days Last 30 days", "Paid tasks 90 150", "PFT paid 331.5 511.5", "Average evidence quality 90 90.4", "Average completion 94.6 94.6", "Paid below offer 5 5", "Closed without pay 2 2"]);
  check("Notes", notes, ["The last 30 days include 8 tasks on your other wallets or network, not listed below.", "3 paid tasks have no scores and are left out of the averages."]);
  check("The page says nothing of the airdrop", (await page.evaluate("document.body.innerText")).toLowerCase().includes("airdrop"), false);

  const pressed = () => text("[aria-label='Rows to show'] [aria-pressed=true]");
  check("All rows are listed first", [await pressed(), listed.length], [["All"], 201]);
  await press("Below offer or unpaid"); await settle();
  const below = (await rows()).map(([title]) => title);
  console.log(`Below offer or unpaid: ${below.length === listed.length ? "no such switch" : below.join(", ")}`);
  check("Below offer or unpaid", [await pressed(), below], [["Below offer or unpaid (7)"], ["Paid in part", "Closed without pay", "Decided by a board", "Refused by a board", "Up to the badge limit", "Paid below the badge limit", "Cut to the badge limit"]]);
  await shot("paid-below-offer");
  await press("Lowest evidence first"); await settle();
  const lowest = await rows();
  console.log(`Lowest evidence first: ${lowest.length && lowest[0][2] === "nothing" ? "no such switch" : lowest.slice(0, 4).map(([title]) => title).join(", ")}`);
  check("Lowest evidence first", [lowest.slice(0, 4).map(([title]) => title), lowest.length], [["Closed without pay", "Evidence of 0", "Paid in part", "Evidence of 84"], 201]);
  check("Rows without a score come last", lowest.slice(-5).map(([title]) => title), ["Paid without scores", "Paid without an event", "Decided by a board", "Refused by a board", "From the old site"]);
  await page.evaluate("document.querySelector('.task-entry-open').click()");
  check("A row opens its task", await page.evaluate("window.opened"), id("Closed without pay"));

  await press("All"); await size(390, 1250); await settle();
  await shot("phone");
  check("Nothing is wider than a phone", await page.evaluate("[...document.querySelectorAll('.paid-summary, .paid-views button, .task-result')].filter(e => e.getBoundingClientRect().right > 390).length"), 0);
  await size(1100, 1250);

  const before = reads;
  await page.evaluate("window.refresh()"); await settle();
  const afterRefresh = reads - before;
  await rewardedTask(members.owner, "task_results_new", { title: "Just paid", offer: 4, pay: 3, hoursAgo: 0.6, review: { decision: "partial_reward", completion: 88, evidence_quality: 87, user_feedback: "Say which run." } });
  await page.evaluate("window.refresh()"); await settle();
  console.log(`Reads of the results: ${before} on opening the tab, ${afterRefresh} on a refresh, ${reads - before - afterRefresh} after a new reward. The new row: ${await rowOf("Just paid")}`);
  check("Reads", [before, afterRefresh, reads - before - afterRefresh], [1, 0, 1]);
  check("The new row", await rowOf("Just paid"), "3 PFT, 3 of 4 PFT · Evidence quality 87 · Completion 88 What to fix: Say which run.");

  await show(members.other); await press("Rewarded"); await settle();
  const others = await rows();
  console.log(`Another member signs in: ${others.map((row) => row.join(", ")).join("; ")}. Paid tasks, 7 and 30 days: ${(await text(".paid-summary tr"))[1] || "none"}`);
  check("Another member sees only their own", [others, (await text(".paid-summary tr"))[1]], [[["Another member's task", "7", "Evidence quality 66 · Completion 77 What to fix: Made-up advice."]], "Paid tasks 1 1"]);

  await show({ ...members.owner, name: "empty" }); await press("Rewarded"); await settle();
  const empty = [(await rows()).length, (await text(".paid-summary tr"))[1], (await text(".paid-summary p"))[0]];
  await show(members.teammate); await press("Rewarded"); await settle();
  const none = [(await rows()).length, await text(".paid-summary, .paid-note")];
  console.log(`On a network without tasks: ${empty.join(", ")}. A member without paid tasks: ${none[0]} rows, ${none[1].length} summaries or notes`);
  check("On a network without tasks the totals still show", empty, [0, "Paid tasks 91 151", "The last 30 days include 153 tasks on your other wallets or network, not listed below."]);
  check("A member without paid tasks sees the page as before", none, [0, []]);

  await show(members.owner); await press("Rewarded"); await settle();
  failing = true;
  await rewardedTask(members.owner, "task_results_newer", { title: "Paid while the results fail", offer: 4, hoursAgo: 0.55, review: { decision: "reward", completion: 88, evidence_quality: 87, user_feedback: "" } });
  await page.evaluate("window.refresh()"); await settle();
  const old = [await text(".paid-note"), (await text(".paid-summary tr"))[1], await rowOf("Paid while the results fail")];
  console.log(`A later read fails: "${old[0].join()}", ${old[1] || "no totals"}, the new row: ${old[2]}`);
  check("If a later read fails, the page says that its scores may be old", old, [["The latest scores and totals could not be loaded. These may be out of date."], "Paid tasks 91 151", "4 PFT, nothing"]);
  await show(members.sameWallet); await settle();
  const taken = [(await rows()).length, await text(".paid-summary tr")];
  console.log(`Another account takes over the wallet and its read fails: ${taken[0]} rows, ${taken[1].length} lines of the first member's totals`);
  check("Another account on the same wallet sees nothing of the member before", taken, [0, []]);
  await show(members.owner); await press("Rewarded"); await settle();
  const plain = await rows();
  console.log(`When the results cannot be read: ${plain.length} rows as today, and "${(await text(".paid-note")).join()}"`);
  check("A failed read leaves today's list, and nothing of the member before", [plain.length, plain.every(([, , review]) => review === "nothing"), await text(".paid-note"), await text(".paid-summary tr")], [201, true, ["Scores and totals could not be loaded. Your tasks are listed as usual."], []]);

  console.log(failures.length ? `${failures.length} wrong:\n- ${failures.join("\n- ").slice(0, 6000)}` : "rewarded tab ok: every row, the totals and the switch are right in the browser");
  assert.equal(failures.length, 0, "the tab must show what each paid task was offered, paid and scored");
} finally {
  browser?.close().catch(() => {});
  if (chrome) { chrome.kill(); await once(chrome, "exit"); }
  server?.close();
  await closePool();
  await delay(300);
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
