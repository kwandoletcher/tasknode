// Hive's boards page and chat page in a real browser, on a real Postgres database with made-up history.
// Needs DATABASE_URL (a migrated test database) and CHROME_BIN, like the repo's other browser checks.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { build } from "vite";
import { WebSocketServer } from "ws";
import { browserFixture } from "../../../scripts/browser-fixture-driver.mjs";
import { insertMessages, LATE_POST, message, removeAll, ROOM_SIZE, seedBoards, seedRooms, several, signUp } from "../../../scripts/hive-history-fixture.mjs";
import { closePool, query } from "../../../server/db/pool.js";
import { handleHiveGroupRoute } from "../../../server/hive-group-routes.js";
import { getHiveGroupChannel, hiveBotPrivateKey } from "../../../server/repositories/hive-group.js";
import { handleHiveRoute } from "../../../server/hive-routes.js";
import { createHiveGroupEvent } from "../../../shared/hive-group.js";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
process.env.TASKNODE_DATABASE_ENABLED = "true";
const artifacts = join(process.cwd(), "artifacts", "hive-history");
await mkdir(artifacts, { recursive: true });
const profile = await mkdtemp(join(artifacts, "profile-"));
const accountId = await signUp("page");
const channels = await seedRooms();
await seedBoards();

const failures = [];
const check = (name, actual, wanted) => {
  try { assert.deepEqual(actual, wanted); } catch { failures.push(`${name}: ${JSON.stringify(actual)}, should be ${JSON.stringify(wanted)}`); }
};
const json = (res, status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const readJson = async (req) => { let text = ""; for await (const chunk of req) text += chunk; return JSON.parse(text); };
let server, chrome, browser, holdOlder = null, failOlder = false;
// A relay on this machine, so a message can reach the open page live, before the page asks the site again.
const relay = new WebSocketServer({ port: 0, host: "127.0.0.1" }), listeners = new Set();
relay.on("connection", (socket) => socket.on("message", (data) => {
  const [type, id] = JSON.parse(data);
  if (type === "REQ") { listeners.add((event) => socket.send(JSON.stringify(["EVENT", id, event]))); socket.send(JSON.stringify(["EOSE", id])); }
}));
try {
  await once(relay, "listening");
  await query("UPDATE hive_group_channels SET relays=$2::jsonb WHERE id=$1", [channels.main, JSON.stringify([`ws://127.0.0.1:${relay.address().port}`])]);
  const { output } = await build({ configFile: false, logLevel: "warn", build: { write: false, rolldownOptions: { input: "src/features/hive/hive-history-page.jsx" } } });
  const entry = output.find((asset) => asset.isEntry).fileName;
  const styles = output.filter((asset) => asset.fileName.endsWith(".css")).map((asset) => `<link rel="stylesheet" href="/${asset.fileName}">`).join("");
  server = createServer(async (req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    if (["/chat", "/boards"].includes(url.pathname)) {
      res.setHeader("content-type", "text/html; charset=utf-8");
      res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1">${styles}<style>html,body,#root{height:100%;margin:0}</style><body class="app-shell" data-account="${accountId}"><div id="root"></div><script type="module" src="/${entry}"></script>`);
      return;
    }
    const older = url.searchParams.has("before");
    if (older && holdOlder) await holdOlder;
    if (older && failOlder) { json(res, 500, { ok: false }); return; }
    const call = { getLinkedWallet: async () => null, json, readJson, req, res, session: { accountId }, url };
    if (url.pathname.startsWith("/api/") && (await handleHiveGroupRoute(call) || (url.pathname === "/api/hive/projects" && await handleHiveRoute(call)))) return;
    const asset = output.find((item) => `/${item.fileName}` === url.pathname);
    if (!asset) { json(res, 404, { ok: false }); return; }
    res.setHeader("content-type", asset.type === "chunk" ? "text/javascript" : "text/css");
    res.end(asset.code ?? asset.source);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  chrome = spawn(process.env.CHROME_BIN || "google-chrome", ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--lang=en-US",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
  let port = 0;
  for (let attempt = 0; !port && attempt < 100; attempt += 1) {
    port = Number((await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0]);
    if (!port) await delay(100);
  }
  if (!port) throw new Error("Chrome did not start");
  browser = await browserFixture({ port });
  const open = async (path) => {
    const page = await browser.page({ url: "about:blank" });
    await page.command("Emulation.setDeviceMetricsOverride", { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
    await page.command("Emulation.setTimezoneOverride", { timezoneId: "UTC" });
    await page.command("Page.navigate", { url: origin + path });
    return page;
  };
  const shot = async (page, name) => writeFile(join(artifacts, `${name}.png`), Buffer.from((await page.command("Page.captureScreenshot")).data, "base64"));

  const boards = await open("/boards");
  await boards.until("Boolean(document.querySelector('.hive-archived-boards-toggle'))");
  await boards.evaluate("document.querySelector('.hive-archived-boards-toggle').click()");
  await boards.until("document.querySelectorAll('.hive-archived-board-row').length > 0");
  const shown = await boards.evaluate("Object.fromEntries([...document.querySelectorAll('.hive-archived-board-row')].map(row => [row.querySelector('strong').innerText, [...row.querySelectorAll('.hive-archived-board-metrics small')].map(cell => cell.innerText).join(', ')]))");
  console.log("Boards page, archived boards");
  const wantedBoards = { archived: "6 tasks, 4 operators, 390.5 PFT paid", locked: "2 tasks, 2 operators, 100 PFT paid", listedOnly: "0 tasks, 1 operator, 0 PFT paid" };
  for (const [name, wanted] of Object.entries(wantedBoards)) {
    console.log(`  ${name}: ${shown[`Made-up ${name} board`]}`);
    check(`Boards page, ${name}`, shown[`Made-up ${name} board`], wanted);
  }
  check("Boards page, the hidden board stays hidden", shown["Made-up hidden board"], undefined);
  await boards.evaluate("document.querySelector('.hive-archived-boards').scrollIntoView()");
  await shot(boards, "archived-boards");

  const chat = await open("/chat");
  const settle = () => chat.evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))");
  const texts = () => chat.evaluate("[...document.querySelectorAll('.hgc-message-text')].map(text => text.innerText)");
  const days = () => chat.evaluate("[...document.querySelectorAll('.hgc-day')].map(day => day.innerText)");
  const button = "[...document.querySelectorAll('.hgc-older button')].find(item => item.textContent === 'Load older messages')";
  const has = (selector) => chat.evaluate(`Boolean(${selector})`);
  const byDate = (rows) => [...rows].sort((a, b) => a.at - b.at || a.id.localeCompare(b.id));
  const heading = (row) => new Date(row.at * 1000).toLocaleDateString("en-US", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
  const inRoom = (rows) => ({ messages: byDate(rows).map((row) => row.event.content), days: [...new Set(byDate(rows).map(heading))] });
  const compare = async (name, rows) => {
    const wanted = inRoom(rows), seen = await texts();
    check(`${name}, every message once, by date`, [seen.length, seen.join() === wanted.messages.join()], [wanted.messages.length, true]);
    check(`${name}, one heading for each day`, await days(), wanted.days);
  };
  const room = several("main", 1, ROOM_SIZE);
  const marker = async () => Number((await query("SELECT last_sequence FROM hive_group_reads WHERE account_id=$1", [accountId])).rows[0]?.last_sequence || 0);

  await chat.until("document.querySelectorAll('.hgc-message').length > 0");
  await settle();
  console.log(`\nChat page, a room with ${ROOM_SIZE} messages on ${inRoom(room).days.length} days\n  on opening: ${(await texts()).length} messages, ${(await days()).length} date headings`);
  const atNewest = "(() => { const node = document.querySelector('.hgc-transcript'); return node.scrollHeight - node.scrollTop - node.clientHeight < 100; })()";
  await chat.until(atNewest).catch(() => {}); // the page glides down
  check("The page opens at the newest message", await chat.evaluate(atNewest), true);
  await shot(chat, "chat-newest");
  await delay(300);
  check("Opening the room marks it read", await marker(), room.at(-1).sequence);
  await query("UPDATE hive_group_reads SET last_sequence=1 WHERE account_id=$1", [accountId]);

  let presses = 0;
  if (await has(button)) {
    failOlder = true;
    await chat.evaluate(`${button}.click()`);
    await chat.until("Boolean(document.querySelector('.hgc-older [role=alert]'))");
    check("After a failed load the messages and the button stay", [(await texts()).length, await has(button)], [120, true]);
    failOlder = false;
  }
  while (presses < 20 && await has(button)) {
    const before = (await texts()).length;
    // The message in view must not move when older ones go in above it. The late post has an old date, so it stays on top.
    const top = `(() => { const box = document.querySelector('.hgc-transcript').getBoundingClientRect(); const row = [...document.querySelectorAll('.hgc-message')].find(item => item.getBoundingClientRect().bottom > box.top + 40 && !item.innerText.includes('message ${LATE_POST}')); return [row.id, Math.round(row.getBoundingClientRect().top)]; })()`;
    await chat.evaluate("document.querySelector('.hgc-transcript').scrollTo({ top: 0, behavior: 'instant' })");
    await settle();
    const [id, was] = await chat.evaluate(top);
    await chat.evaluate(`${button}.click()`);
    await chat.until(`document.querySelectorAll('.hgc-message').length > ${before}`);
    await settle();
    const now = await chat.evaluate(`Math.round(document.getElementById(${JSON.stringify(id)}).getBoundingClientRect().top)`);
    presses += 1;
    check(`Press ${presses}, the message in view stays where it was`, { moved: Math.abs(now - was) > 2 ? now - was : 0 }, { moved: 0 });
    if (presses === 1) await shot(chat, "chat-older");
  }
  console.log(`  after pressing "Load older messages" ${presses} times: ${(await texts()).length} messages, ${(await days()).length} date headings`);
  await compare("The whole room", room);
  check("The first message is marked as the start", await chat.evaluate("document.querySelector('.hgc-older')?.innerText"), "Start of this room");
  check("Loading older messages does not mark anything read", await marker(), 1);
  await chat.evaluate("document.querySelector('.hgc-transcript').scrollTo({ top: 0, behavior: 'instant' })");
  await shot(chat, "chat-start");

  // A message comes in live while the reader is back in the history. Nothing they loaded may go.
  const { root_event: root } = await getHiveGroupChannel();
  const event = createHiveGroupEvent({ privateKey: hiveBotPrivateKey(), rootId: root.id, content: "a live message", signingContext: { source: "server_bot", userInitiated: false } });
  const live = { ...message("main", ROOM_SIZE), id: event.id, at: event.created_at, sequence: room.at(-1).sequence + 1, event };
  for (const send of listeners) send(event);
  await chat.until("document.body.innerText.includes('a live message')");
  await settle();
  console.log(`  after 1 live message from a relay: ${(await texts()).length} messages`);
  await compare("After a live message", [...room, live]);
  await insertMessages(channels, [live]);

  // The page asks again every five seconds. Older messages must survive that, and a new one must join them.
  const next = message("main", ROOM_SIZE + 1);
  await insertMessages(channels, [next]);
  await chat.until(`document.body.innerText.includes(${JSON.stringify(next.event.content)})`);
  await settle();
  console.log(`  after the next refresh with 1 new message: ${(await texts()).length} messages`);
  await compare("After a refresh", [...room, live, next]);
  check("After a refresh the start is still marked", await chat.evaluate("document.querySelector('.hgc-older')?.innerText"), "Start of this room");

  // More than a page arrives between two looks: the page starts over instead of hiding a gap.
  const burst = several("main", ROOM_SIZE + 2, ROOM_SIZE + 151);
  await insertMessages(channels, burst);
  await chat.until(`document.body.innerText.includes(${JSON.stringify(burst.at(-1).event.content)})`);
  await settle();
  for (let press = 0; press < 20 && await has(button); press += 1) {
    const before = (await texts()).length;
    await chat.evaluate(`${button}.click()`);
    await chat.until(`document.querySelectorAll('.hgc-message').length > ${before}`);
    await settle();
  }
  console.log(`  after 150 more arrive at once: ${(await texts()).length} of ${ROOM_SIZE + 152} messages`);
  await compare("After 150 more at once", [...room, live, next, ...burst]);

  // Another room opens while an older page is still on its way.
  await chat.evaluate("location.reload()");
  await delay(500);
  await chat.until("document.querySelectorAll('.hgc-message').length > 0");
  let release;
  holdOlder = new Promise((resolve) => { release = resolve; });
  if (await has(button)) await chat.evaluate(`${button}.click()`);
  await chat.evaluate(`location.hash = "#hive-chat?channel=${channels.side}"`);
  await chat.until("document.body.innerText.includes('side message 5')");
  release();
  await delay(800);
  console.log(`  another room of 5 opens during a load: ${(await texts()).length} messages`);
  await compare("Another room", several("side", 1, 5));

  console.log(`\n${failures.length ? `${failures.length} wrong:\n- ${failures.join("\n- ").slice(0, 9000)}` : "hive pages ok: the whole history can be read"}`);
  assert.equal(failures.length, 0, "the Hive pages must show the whole history");
} finally {
  browser?.close().catch(() => {});
  if (chrome) { chrome.kill(); await once(chrome, "exit"); }
  server?.close();
  server?.closeAllConnections();
  for (const socket of relay.clients) socket.terminate();
  relay.close();
  await query("DELETE FROM hive_group_reads WHERE account_id=$1", [accountId]).catch(() => {});
  await query("DELETE FROM hive_group_channel_reads WHERE account_id=$1", [accountId]).catch(() => {});
  await removeAll(channels).catch((error) => console.error(error.message));
  await closePool();
  await delay(300);
  await rm(profile, { recursive: true, force: true }).catch(() => {});
}
