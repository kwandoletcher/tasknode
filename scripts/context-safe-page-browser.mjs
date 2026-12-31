// The Context page in a real browser, against two real server processes on one Postgres, as fly.toml runs the site.
// Needs a built site (npm run build), DATABASE_URL (a migrated test database) and CHROME_BIN. Made-up accounts.
// A small forwarder decides which server answers and can hold an answer back. Every chosen order and every added
// delay is printed. Lines that start with "=>" hold the stored texts before and after. Only the lines that start with
// "run:" differ from run to run.
// CONTEXT_OLD_PAGE: the built site (dist) of an earlier commit, to show what a page left open from before does.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, request } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { closePool, query } from "../server/db/pool.js";
import { createDevSession } from "../server/repositories/auth-sessions.js";
import { browserFixture } from "./browser-fixture-driver.mjs";

const SERVER_COPY_MS = 30_000; // APP_STATE_CACHE_TTL_MS in fly.toml
const RELOAD_WAIT_S = 40;
const AGENT_WAIT_S = 35;
const HELD_SAVE_MS = 1_500;
const LOST_ANSWER_MS = 11_000; // the page gives up after 10 seconds
const wrong = [];
const check = (name, actual, wanted) => {
  try {
    assert.deepEqual(actual, wanted);
  } catch {
    wrong.push(`${name}: ${JSON.stringify(actual)}, should be ${JSON.stringify(wanted)}`);
  }
};
const say = (text) => console.log(text);
const result = (...parts) => console.log(`=> ${parts.join(" | ")}`);
const artifacts = join(process.cwd(), "artifacts", "context-safe-page");
await mkdir(artifacts, { recursive: true });
const work = await mkdtemp(join(artifacts, "work-"));

// Two servers, one forwarder
const children = [];
async function startServer(name) {
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const { port } = probe.address();
  probe.close();
  await once(probe, "close");
  const child = spawn(process.execPath, ["server/index.js"], {
    env: { ...process.env, PORT: String(port), TASKNODE_PROCESS_ROLE: "web", APP_STATE_CACHE_TTL_MS: String(SERVER_COPY_MS), TASKNODE_STORE_PATH: join(work, `${name}.json`), TASKNODE_MIGRATIONS: "release" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  let log = "";
  child.stderr.on("data", (text) => { log = (log + text).slice(-3000); });
  children.push(child);
  for (let attempt = 0; attempt < 300; attempt += 1) {
    const health = await fetch(`http://127.0.0.1:${port}/health`).then((response) => response.json()).catch(() => null);
    if (health?.database === "ready") return { name, port, pid: child.pid };
    if (child.exitCode !== null) break;
    await delay(200);
  }
  throw new Error(`server ${name} did not start\n${log}`);
}

let pick = () => "A";
let gate = () => null;
let hold = () => 0;
let fail = () => false;
let site = "";
const calls = [];
let machines = {};
const forwarder = createServer((incoming, outgoing) => {
  const chunks = [];
  incoming.on("data", (chunk) => chunks.push(chunk));
  incoming.on("end", async () => {
    const sent = Buffer.concat(chunks);
    const path = incoming.url.split("?")[0];
    const machine = pick(incoming.url, incoming.method);
    const call = { method: incoming.method, path, machine };
    if (/^\/api\/(context|terminal)/.test(path) && incoming.method === "POST" && sent.length) call.version = JSON.parse(sent).revision ?? null;
    calls.push(call);
    await gate(call);
    if (site && !path.startsWith("/api/") && !path.startsWith("/runtime-config")) {
      const file = path === "/" ? "/index.html" : path;
      const type = { css: "text/css", html: "text/html", js: "text/javascript", svg: "image/svg+xml" }[file.split(".").at(-1)] || "application/octet-stream";
      const content = await readFile(join(site, file)).catch(() => null);
      call.done = true;
      outgoing.writeHead(content ? 200 : 404, { "content-type": type });
      outgoing.end(content || "");
      return;
    }
    if (fail(incoming.url)) {
      call.done = true;
      outgoing.writeHead(500, { "content-type": "application/json" });
      outgoing.end("{}");
      return;
    }
    const forwarded = request({ host: "127.0.0.1", port: machines[machine].port, path: incoming.url, method: incoming.method, headers: incoming.headers }, (answer) => {
      const parts = [];
      const streamed = /event-stream/.test(answer.headers["content-type"] || "");
      if (streamed) {
        call.done = true;
        outgoing.writeHead(answer.statusCode, answer.headers);
        answer.pipe(outgoing);
        return;
      }
      answer.on("data", (part) => parts.push(part));
      answer.on("end", async () => {
        const body = Buffer.concat(parts);
        call.status = answer.statusCode;
        if (path === "/api/context/edit/save") call.answer = JSON.parse(body);
        if (path === "/api/app-state") call.copy = JSON.parse(body).context?.document?.revision;
        const wait = hold(call);
        if (wait) await delay(wait);
        call.done = true;
        if (outgoing.destroyed) return;
        outgoing.writeHead(answer.statusCode, answer.headers);
        outgoing.end(body);
      });
    });
    forwarded.on("error", () => {
      call.done = true;
      outgoing.destroy();
    });
    forwarded.end(sent);
  });
}).listen(0, "127.0.0.1");

const EDITOR = `document.querySelector('[aria-label="Context document body"]')`;
const PANEL = `document.querySelector('[aria-label="Two texts to choose from"]')`;
let base = "", browser = null;

async function member(email) {
  const { sessionId, session } = await createDevSession({ email });
  const { accountId } = session;
  const token = `tns_made_up_${accountId}`;
  await query(
    `INSERT INTO terminal_sessions (token_hash, session_id, account_id, provider, provider_username, scopes_json, session_json, created_at, last_used_at)
     VALUES ($1, $2, $3, 'github', '', '["tasknode:read","tasknode:tasks:write"]'::jsonb, '{}'::jsonb, now(), now()) ON CONFLICT DO NOTHING`,
    [createHash("sha256").update(token).digest("hex"), `tnsess_${accountId}`, accountId]
  );
  const now = new Date().toISOString();
  const account = { id: accountId, status: "active", displayName: email.split("@")[0], linkedProviders: [{ id: "github", providerUserId: accountId, username: email.split("@")[0], status: "verified" }], createdAt: now, updatedAt: now };
  await query("INSERT INTO app_accounts (account_id, account_json, status, created_at, updated_at) VALUES ($1, $2::jsonb, 'active', $3, $3) ON CONFLICT (account_id) DO UPDATE SET account_json = EXCLUDED.account_json", [accountId, JSON.stringify(account), now]);
  const web = { cookie: `tasknode_session=${sessionId}`, "content-type": "application/json" };
  const agent = { authorization: `Bearer ${token}`, "content-type": "application/json" };
  const call = async (machine, path, headers, body) => {
    const origin = `http://127.0.0.1:${machines[machine].port}`;
    const response = await fetch(origin + path, { headers: { ...headers, origin }, ...(body && { method: "POST", body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  return {
    accountId,
    sessionId,
    // A save by hand, without a version, through one server.
    write: async (body, machine = "A") => {
      const { status } = await call(machine, "/api/context/edit/save", web, { title: "My context", body });
      assert.equal(status, 200);
    },
    copyOf: async (machine) => (await call(machine, "/api/app-state", web)).body.context.document,
    agentSavesFrom: (revision, body) => call("A", "/api/terminal/tasknode/context", agent, { title: "My context", body, revision }),
    agentSaves: async (add, machine = "A") => {
      const { body } = await call(machine, "/api/terminal/tasknode/context", agent);
      const { context } = body;
      if (!context) throw new Error(`the agent cannot read: ${JSON.stringify(body)}`);
      return { read: context.revision, ...(await call(machine, "/api/terminal/tasknode/context", agent, { title: context.title, body: context.body + add, revision: context.revision })) };
    },
    stored: async () => {
      const { rows } = await query("SELECT d.revision, r.body FROM context_documents d JOIN context_revisions r ON r.id = d.current_revision_id WHERE d.account_id = $1", [accountId]);
      return rows[0];
    },
  };
}
async function openTab(account) {
  const page = await browser.page({ url: "about:blank" });
  await page.command("Network.enable");
  await page.command("Emulation.setDeviceMetricsOverride", { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false });
  const until = (expression) => page.until(expression);
  const signIn = ({ sessionId }) => page.command("Network.setCookie", { name: "tasknode_session", value: sessionId, url: base });
  const click = async (label) => {
    const place = await page.evaluate(`(() => { const found = [...document.querySelectorAll('button,a')].find((node) => (node.innerText.trim() === ${JSON.stringify(label)} || node.getAttribute('aria-label') === ${JSON.stringify(label)}) && node.getBoundingClientRect().width > 0); if (!found) return null; found.scrollIntoView({ block: "nearest" }); const box = found.getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
    if (!place) throw new Error(`no button "${label}"`);
    for (const type of ["mousePressed", "mouseReleased"]) await page.command("Input.dispatchMouseEvent", { type, ...place, button: "left", clickCount: 1 });
  };
  const ready = () => until(`!!${EDITOR} && ${EDITOR}.innerText.length > 3`);
  const tab = {
    page,
    until,
    signIn,
    click,
    load: async () => {
      await page.command("Page.navigate", { url: "about:blank" });
      await page.command("Page.navigate", { url: `${base}/#context` });
      await ready();
      await idle();
      if (await page.evaluate("!!document.querySelector('[role=dialog]')")) await click("Close").catch(() => null);
    },
    goTo: async (label) => {
      await click(label);
      if (label === "Context") {
        await ready();
        await idle();
      } else await until(`!${EDITOR}`);
    },
    text: () => page.evaluate(`${EDITOR}?.innerText.replace(/\\n+/g, ' / ').trim()`),
    panel: () => page.evaluate(`${PANEL} ? [...${PANEL}.querySelectorAll('.ctx-conflict-text')].map((node) => [...node.children].map((line) => line.textContent.trim()).filter(Boolean).join(' / ')) : null`),
    status: () => page.evaluate(`document.querySelector('.ctx-status')?.innerText.trim()`),
    type: async (text) => {
      await page.evaluate(`(() => { const node = ${EDITOR}; node.focus(); const range = document.createRange(); range.selectNodeContents(node.lastElementChild); range.collapse(false); const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); })()`);
      await page.command("Input.insertText", { text });
    },
    // Types, and waits for the page's save of it.
    save: async (text) => {
      const from = calls.length;
      await tab.type(text);
      await written(from);
    },
    shot: async (name) => writeFile(join(artifacts, `${name}.png`), Buffer.from((await page.command("Page.captureScreenshot", { format: "png" })).data, "base64")),
  };
  await signIn(account);
  return tab;
}

const saves = (from = 0) => calls.slice(from).filter((call) => call.path === "/api/context/edit/save" && call.method === "POST");
// Until no save is on its way and none has started for a second and a half: longer than the page's own 0.9 s.
async function settled() {
  for (let quiet = 0, seen = -1; quiet < 15;) {
    await delay(100);
    const now = saves();
    quiet = now.length === seen && now.every((call) => call.done) ? quiet + 1 : 0;
    seen = now.length;
  }
}
// The saves started since `from`, once there are `count` of them and all is quiet again.
async function written(from, count = 1) {
  for (let attempt = 0; saves(from).length < count && attempt < 300; attempt += 1) await delay(100);
  await settled();
}
// Until every question of the page is answered and none was asked for 600 ms, so the text on the page is final.
async function idle() {
  for (let quiet = 0, seen = -1; quiet < 6;) {
    await delay(100);
    quiet = calls.length === seen && calls.every((call) => call.done) ? quiet + 1 : 0;
    seen = calls.length;
  }
}
const show = ({ revision, body }) => `version ${revision} ${body}`;
const has = (row, word) => (row.body.includes(word) ? "yes" : "NO");
const refusal = (call) => `${call.status} ${call.answer.error || call.answer.message}, version sent ${call.version ?? "none"}, version stored ${call.answer.document?.revision}`;
const START = "<h2>Goals</h2><p>Base text</p>";

const scenes = {
  async oneTabAndAgent() {
    say(`1. The order of the servers is chosen: a visit through B, the edit through A, the reload through B at least ${RELOAD_WAIT_S} s later.`);
    const one = await member("one-tab@made-up.local"), two = await member("agent@made-up.local");
    await one.write(START, "A");
    await two.write(START, "A");
    pick = () => "B";
    const tab = await openTab(one);
    await tab.load();
    pick = () => "A";
    await tab.load();
    await tab.save(" NOTE: call the auditor");
    const before = await one.stored();
    const savedAt = Date.now();

    // The agent case runs while the first one waits, with an account and a tab of its own.
    await two.copyOf("A");
    const agent = await two.agentSaves("<p>AGENT NOTE</p>");
    const agentBefore = await two.stored();
    await delay(AGENT_WAIT_S * 1000);
    const agentTab = await openTab(two);
    const from = calls.length;
    await agentTab.load();
    const { copy } = calls.slice(from).find((call) => call.path === "/api/app-state");
    const seen = await agentTab.text();
    await agentTab.save("!");
    const agentAfter = await two.stored();

    await delay(Math.max(0, savedAt + RELOAD_WAIT_S * 1000 - Date.now()));
    await tab.signIn(one);
    pick = () => "B";
    const reloadedAt = Date.now();
    await tab.load();
    const reloaded = await tab.text();
    say(`run: saved ${new Date(savedAt).toISOString()}, reloaded ${new Date(reloadedAt).toISOString()}`);
    await tab.save("!");
    const after = await one.stored();
    result("1. One tab, two servers", `saved: ${show(before)}`, `the reload shows: ${reloaded}`, `"!" typed, the page says "${await tab.status()}", stored: ${show(after)}`, `NOTE in the database: ${has(after, "NOTE")}`);
    check("one tab: the reload shows the note", reloaded, "Goals / Base text NOTE: call the auditor");
    check("one tab: the note is still stored", after.body, "<h2>Goals</h2><p>Base text NOTE: call the auditor!</p>");

    result("2. After an agent's save, one server", `the agent read version ${agent.read} and saved (${agent.status}): ${show(agentBefore)}`, `the page is opened ${AGENT_WAIT_S} s later, the server's own copy is version ${copy}`, `the page shows: ${seen}`, `"!" typed, stored: ${show(agentAfter)}`, `AGENT NOTE in the database: ${has(agentAfter, "AGENT NOTE")}`);
    check("agent: the page shows its note", seen, "Goals / Base text / AGENT NOTE");
    check("agent: its note is still stored", agentAfter.body, "<h2>Goals</h2><p>Base text</p><p>AGENT NOTE!</p>");
  },

  async secondTab() {
    const account = await member("two-tabs@made-up.local");
    await account.write(START);
    const laptop = await openTab(account), phone = await openTab(account);
    await laptop.load();
    await phone.load();
    await phone.save(" PHONE NOTE");
    const before = await account.stored();
    const from = calls.length;
    await laptop.save("!");
    const after = await account.stored();
    const [answer] = saves(from);
    check("second tab: the newer text is still stored", after, before);
    const panel = await laptop.panel();
    result("3. A second tab, open since before", `saved in the first: ${show(before)}`, `"!" typed in the old one: ${refusal(answer)}`, `stored: ${show(after)}`, `PHONE NOTE in the database: ${has(after, "PHONE NOTE")}`, `both texts shown: ${panel ? "yes" : "no"}`);
    check("second tab: both texts are shown", panel, ["Goals / Base text!", "Goals / Base text PHONE NOTE"]);
    if (!panel) return;
    check("second tab: the version sent and the version stored", [answer.version, answer.answer.document.revision, answer.answer.document.body], [1, 2, before.body]);
    await laptop.page.command("Page.bringToFront");
    await laptop.shot("both-texts");
    await laptop.page.command("Emulation.setDeviceMetricsOverride", { width: 390, height: 800, deviceScaleFactor: 1, mobile: true });
    await delay(1200);
    await laptop.shot("both-texts-phone");
    await laptop.page.command("Emulation.setDeviceMetricsOverride", { width: 1300, height: 900, deviceScaleFactor: 1, mobile: false });

    const waiting = calls.length;
    await laptop.type(" more");
    await laptop.click("Publish to PFT");
    await delay(3000);
    check("open choice: text stays, nothing is sent", [await laptop.text(), saves(waiting).length, calls.slice(waiting).filter((call) => /manifest/.test(call.path)).length, await laptop.status()], ["Goals / Base text! more", 0, 0, "Not saved. Choose which text to keep."]);
    say(`   more is typed and Publish is pressed while the choice is open. Saves sent in 3 s: ${saves(waiting).length}. The editor still shows: ${await laptop.text()}`);

    await phone.save(" THIRD");
    await laptop.click("Keep the text on this page");
    await settled();
    const third = await laptop.panel();
    say(`   a third save came in between. "Keep the text on this page" is refused again and now shows: ${third?.[1]}`);
    check("keep mine: refused again after a third save", [third?.[1], (await account.stored()).body], ["Goals / Base text PHONE NOTE THIRD", "<h2>Goals</h2><p>Base text PHONE NOTE THIRD</p>"]);
    await laptop.click("Keep the text on this page");
    await settled();
    say(`   pressed once more, stored: ${show(await account.stored())}`);
    check("keep mine: stored after the second choice", [(await account.stored()).body, await laptop.panel()], ["<h2>Goals</h2><p>Base text! more</p>", null]);

    await phone.save(" X");
    await phone.click("Use the stored text");
    await settled();
    check("use the stored text", [await phone.text(), await phone.panel(), (await account.stored()).body], ["Goals / Base text! more", null, "<h2>Goals</h2><p>Base text! more</p>"]);
  },

  async leaving() {
    say(`4. The answer to the save is held for ${HELD_SAVE_MS} ms.`);
    const account = await member("leaving@made-up.local");
    await account.write(START);
    const tab = await openTab(account);
    await tab.load();
    hold = (call) => (call.path === "/api/context/edit/save" ? HELD_SAVE_MS : 0);
    let from = calls.length;
    await tab.type(" FIRST PART");
    while (!saves(from).length) await delay(20);
    await tab.type(" SECOND PART");
    await tab.goTo("Tasks");
    await settled();
    const after = await account.stored();
    result("4. Another page opened during a save", "typed: FIRST PART, during its save SECOND PART, then Tasks opened", `stored: ${show(after)}`, `SECOND PART in the database: ${has(after, "SECOND PART")}`);
    check("leaving: the rest is saved", after.body, "<h2>Goals</h2><p>Base text FIRST PART SECOND PART</p>");
    hold = () => 0;
    await tab.goTo("Context");
    check("leaving: the text is there on return", await tab.text(), "Goals / Base text FIRST PART SECOND PART");

    await account.agentSaves("<p>AGENT NOTE</p>");
    from = calls.length;
    await tab.type(" UNSAVED");
    await tab.goTo("Tasks");
    await written(from);
    const kept = await account.stored();
    await tab.goTo("Context");
    const panel = await tab.panel();
    say(`   the same with a refused save: an agent saved in between. Stored: ${show(kept)}`);
    say(`   back on the page: ${await tab.text()}. Both texts shown: ${panel ? "yes" : "no"}`);
    check("leaving with a refused save: nothing is overwritten", kept.body, "<h2>Goals</h2><p>Base text FIRST PART SECOND PART</p><p>AGENT NOTE</p>");
    check("leaving with a refused save: shown again", [await tab.text(), panel?.[1]], ["Goals / Base text FIRST PART SECOND PART UNSAVED", "Goals / Base text FIRST PART SECOND PART / AGENT NOTE"]);
    if (!panel) return;

    // The same, but the member is back before the answer: the save is let through once the page is open again.
    await tab.click("Use the stored text");
    await account.agentSaves("<p>SECOND NOTE</p>");
    let letThrough = null;
    const back = new Promise((resolve) => { letThrough = resolve; });
    gate = (call) => (call.path === "/api/context/edit/save" ? back : null);
    from = calls.length;
    await tab.type(" QUICK");
    await tab.click("Tasks");
    await tab.until(`!${EDITOR}`);
    await tab.click("Context");
    await tab.until(`${EDITOR}?.innerText.includes("QUICK")`);
    letThrough();
    gate = () => null;
    await written(from);
    await tab.type(" WORDS");
    const late = await tab.panel();
    say(`   the same, back on the page before the refusal arrives. The page says "${await tab.status()}" Both texts shown: ${late ? "yes" : "no"}`);
    check("a refusal that arrives after the return is shown", [await tab.text(), late?.[1], saves(from).length], ["Goals / Base text FIRST PART SECOND PART / AGENT NOTE QUICK WORDS", "Goals / Base text FIRST PART SECOND PART / AGENT NOTE / SECOND NOTE", 1]);
    await tab.click("Keep the text on this page");
    await settled();

    // Staying on the page: words typed during a save go with the next one.
    hold = (call) => (call.path === "/api/context/edit/save" ? HELD_SAVE_MS : 0);
    from = calls.length;
    await tab.type(" STAYED");
    while (!saves(from).length) await delay(20);
    await tab.type(" LATER");
    await written(from, 2);
    hold = () => 0;
    check("words typed during a save are saved by the next one", (await account.stored()).body, "<h2>Goals</h2><p>Base text FIRST PART SECOND PART</p><p>AGENT NOTE QUICK WORDS STAYED LATER</p>");
  },

  async guarantees() {
    say("What else must hold");
    const account = await member("guarantees@made-up.local");
    await account.write(START);
    const tab = await openTab(account);
    await tab.load();

    // A newer document reaches the page while words are typed. After its save the page asks for the app state. That
    // question is held until an agent has saved and more is typed, so the answer holds the agent's document.
    let open = null;
    const opened = new Promise((resolve) => { open = resolve; });
    let asked = false;
    gate = (call) => {
      if (call.path !== "/api/app-state") return null;
      asked = true;
      return opened;
    };
    let from = calls.length;
    await tab.type(" ONE");
    while (!asked) await delay(20);
    const agent = await account.agentSaves("<p>AGENT NOTE</p>");
    await tab.type(" TWO");
    open();
    gate = () => null;
    await written(from, 2);
    const typed = await account.stored();
    const sent = saves(from).at(-1);
    say(`   version ${agent.body.context.revision} arrives while words are typed into version ${agent.read}. The save names version ${sent.version}: ${sent.status} ${sent.answer.error || sent.answer.message}. AGENT NOTE in the database: ${has(typed, "AGENT NOTE")}`);
    check("a newer document arrives while typing: the version stays with the text", [sent.version, sent.status, typed.body], [2, 409, "<h2>Goals</h2><p>Base text ONE</p><p>AGENT NOTE</p>"]);
    await tab.click("Use the stored text");
    await settled();

    // The refusal carries the text of the database, although the other server still hands out an old copy.
    await account.copyOf("B");
    await account.write("<h2>Goals</h2><p>Newest</p>", "A");
    pick = (url) => (url.startsWith("/api/app-state") ? "B" : "A");
    await tab.save("?");
    const copy = await account.copyOf("B");
    check("refusal: the database's text, not a server's old copy", [(await tab.panel())?.[1], copy.body.includes("Newest")], ["Goals / Newest", false]);
    say(`   a refusal shows the database's text (${(await tab.panel())?.[1]}), while the other server still holds version ${copy.revision}`);
    await tab.click("Use the stored text");
    pick = () => "A";
    await settled();

    // A save whose answer never came, although it arrived.
    await account.write(START);
    await tab.load();
    let held = false;
    hold = (call) => {
      if (call.path !== "/api/context/edit/save" || held) return 0;
      held = true;
      return LOST_ANSWER_MS;
    };
    from = calls.length;
    await tab.type(" SLOW");
    while (!saves(from).length) await delay(20);
    await tab.type(" AND MORE");
    await written(from, 2);
    hold = () => 0;
    const slow = await account.stored();
    say(`   the answer to a save is held for ${LOST_ANSWER_MS} ms, longer than the page waits, and more is typed. Stored: ${show(slow)}. Both texts shown: ${(await tab.panel()) ? "yes" : "no"}`);
    check("lost answer: no conflict with the member's own text", [slow.body, await tab.panel()], ["<h2>Goals</h2><p>Base text SLOW AND MORE</p>", null]);

    // The read on opening fails: the copy is shown, and the version protects the newer text.
    await account.copyOf("A");
    await account.agentSaves("<p>AGENT NOTE</p>");
    fail = (url) => url.startsWith("/api/context/document");
    await tab.load();
    await tab.save("!");
    fail = () => false;
    check("the read on opening fails: the old copy cannot overwrite", [has(await account.stored(), "AGENT NOTE"), Boolean(await tab.panel())], ["yes", true]);
    say(`   the read on opening fails and the page shows its old copy. One character is typed. AGENT NOTE in the database: ${has(await account.stored(), "AGENT NOTE")}`);
    await tab.click("Use the stored text");
    await settled();

    // Publish from an old page without edits: only the check, there is no wallet here.
    await account.write("<h2>Goals</h2><p>Newer than the page</p>");
    from = calls.length;
    await tab.click("Publish to PFT");
    await delay(1200);
    const questions = calls.slice(from).filter((call) => call.path.startsWith("/api/context")).map((call) => `${call.method} ${call.path} ${call.status}`);
    say(`   Publish is pressed on an older page without edits: ${questions.join(", ") || "no question to the server"}. Both texts shown: ${(await tab.panel()) ? "yes" : "no"}`);
    check("publish: the version is checked first, nothing stored, nothing uploaded", [questions, Boolean(await tab.panel()), (await account.stored()).body], [["GET /api/context/document 409"], true, "<h2>Goals</h2><p>Newer than the page</p>"]);

    // An agent that sends an older version is refused under the name it knows.
    const late = await account.agentSavesFrom(1, "<p>Old text of an agent</p>");
    check("an agent's older version is refused", [late.status, late.body.error, late.body.context.body], [409, "terminal_context_revision_conflict", "<h2>Goals</h2><p>Newer than the page</p>"]);
    say(`   an agent that sends version 1: ${late.status} ${late.body.error}`);

    // Opening the page and pressing Publish store nothing, whatever form the text has. A second press while the first
    // is still being checked (its answer is held for 400 ms) does not publish a second time.
    for (const body of ["<p>a\u00a0 b &amp; c</p>", "# Goals\n- one\n- two"]) {
      await account.write(body);
      const before = await account.stored();
      from = calls.length;
      await tab.load();
      const pressed = calls.length;
      hold = (call) => (call.path === "/api/context/document" ? 400 : 0);
      await tab.click("Publish to PFT");
      await tab.click("Publish to PFT");
      await settled();
      hold = () => 0;
      const checks = calls.slice(pressed).filter((call) => call.path === "/api/context/document").length;
      check("a text stays as it is until it is edited, and two presses are one", [await account.stored(), saves(from).length, checks], [before, 0, 1]);
    }

    // Signing out with an open choice, then another account in the same tab.
    const other = await member("other@made-up.local");
    await other.write("<p>Text of the other account</p>");
    await account.agentSaves("\nAGENT NOTE");
    await tab.save(" PRIVATE WORDS");
    const refusedText = await tab.text();
    from = calls.length;
    await tab.page.evaluate("window.beforeSignOut = true; document.querySelector('.profile-button').click()");
    await tab.until("[...document.querySelectorAll('button')].some((node) => node.innerText.trim() === 'Log out this account')");
    await tab.click("Log out this account");
    await delay(300);
    await tab.click("Log out this account");
    await tab.until("window.beforeSignOut === undefined && document.body.innerText.includes('Sign in to save context')");
    await delay(500);
    const signedOut = await tab.text();
    await tab.signIn(other);
    await tab.load();
    say(`   signed out with unsaved words and an open choice (${refusedText}): the page is loaded anew, saves sent: ${saves(from).length}. The next account sees: ${await tab.text()}`);
    check("sign-out drops unsaved text, and the next account sees only its own", [/PRIVATE/.test(refusedText), /PRIVATE/.test(signedOut), saves(from).length, await tab.text(), await tab.panel()], [true, false, 0, "Text of the other account", null]);

    // Signing out while a save is running: what was typed since is not sent, because the account is changing.
    const third = await createDevSession({ email: "guarantees@made-up.local" });
    await tab.signIn(third);
    await tab.load();
    hold = (call) => (call.path === "/api/context/edit/save" ? 1000 : call.path === "/api/auth/logout" ? 3000 : 0);
    from = calls.length;
    await tab.type(" SENT");
    while (!saves(from).length) await delay(20);
    await tab.type(" TYPED SINCE");
    await tab.page.evaluate("document.querySelector('.profile-button').click()");
    await tab.until("[...document.querySelectorAll('button')].some((node) => node.innerText.trim() === 'Log out this account')");
    await tab.click("Log out this account");
    await delay(200);
    await tab.click("Log out this account");
    await delay(2500);
    hold = () => 0;
    // The app then opens the other account this browser knows, in the same tab.
    await tab.until(`${EDITOR}?.innerText.includes('Text of the other account')`);
    await settled();
    const next = [saves(from).length, await tab.text(), await tab.panel(), (await other.stored()).body];
    say(`   signed out while a save is running (its answer held for 1000 ms, the sign-out's for 3000 ms) and more is typed: saves sent ${next[0]}. The app opens the other account in the same tab and shows: ${next[1]}`);
    check("nothing is sent while the account changes, and nothing is carried over", next, [1, "Text of the other account", null, "<p>Text of the other account</p>"]);

    // Another account chosen in another tab of the same browser, while this one still shows the first account's text.
    // Both documents have the same version number, so the version alone would let the save through.
    const { revision: number } = await account.stored();
    for (let { revision } = await other.stored(); revision < number; revision += 1) await other.write(revision === number - 1 ? "<p>Text of the other account</p>" : `<p>${revision}</p>`);
    const again = await createDevSession({ email: "guarantees@made-up.local" });
    await tab.signIn(again);
    await tab.load();
    await tab.signIn(other);
    from = calls.length;
    await tab.save(" PRIVATE WORDS");
    const said = await tab.status();
    await tab.goTo("Tasks");
    await settled();
    const foreign = await other.stored();
    say(`   the browser is switched to another account in another tab, then words are typed here: ${saves(from).map((call) => `${call.status} ${call.answer.error || call.answer.message}`).join(", ")}. The page says "${said}" The other account's text: ${foreign.body}`);
    check("text of one account never reaches another", [foreign, saves(from).map((call) => call.answer.error)], [{ revision: number, body: "<p>Text of the other account</p>" }, ["context_account_changed"]]);
  },

  async oldPage() {
    if (!process.env.CONTEXT_OLD_PAGE) return;
    say("A page left open from before the update, on the new servers");
    site = process.env.CONTEXT_OLD_PAGE;
    const account = await member("old-page@made-up.local");
    await account.write(START);
    const tab = await openTab(account);
    await tab.load();
    const from = calls.length;
    await tab.save(" ONE");
    const [first] = saves(from);
    check("old page: saves as before", [first.version, first.status, (await account.stored()).body], [null, 200, "<h2>Goals</h2><p>Base text ONE</p>"]);
    await account.agentSaves("<p>AGENT NOTE</p>");
    await tab.save("!");
    const after = await account.stored();
    say(`   it saves without a version: ${first.status} ${first.answer.message} After an agent's note, one more character is typed. AGENT NOTE in the database: ${has(after, "AGENT NOTE")}. This page is not protected until it is reloaded`);
    check("old page: not protected, as said", after.body, "<h2>Goals</h2><p>Base text ONE!</p>");
    site = "";
  },
};

let chrome = null;
try {
  machines = { A: await startServer("A"), B: await startServer("B") };
  base = `http://127.0.0.1:${forwarder.address().port}`;
  say(`Two servers of the same commit on one Postgres, each keeping its own copy for ${SERVER_COPY_MS} ms`);
  say(`run: server A is process ${machines.A.pid}, server B is process ${machines.B.pid}`);
  const profile = join(work, "profile");
  chrome = spawn(process.env.CHROME_BIN || "google-chrome", ["--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--lang=en-US", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"], { stdio: "ignore" });
  let port = 0;
  for (let attempt = 0; !port && attempt < 150; attempt += 1) {
    port = Number((await readFile(join(profile, "DevToolsActivePort"), "utf8").catch(() => "")).split("\n")[0]);
    if (!port) await delay(100);
  }
  if (!port) throw new Error("Chrome did not start");
  const only = process.argv.slice(2);
  for (const [name, scene] of Object.entries(scenes)) {
    if (only.length && !only.includes(name)) continue;
    pick = () => "A";
    gate = () => null;
    hold = () => 0;
    fail = () => false;
    // Cookies of its own, because the app remembers the accounts a browser was signed in to.
    browser = await browserFixture({ port });
    try {
      await scene();
    } catch (error) {
      wrong.push(`${name} stopped: ${error.message.split("\n")[0].slice(0, 300)}`);
    }
    await browser.close();
    browser = null;
  }
} finally {
  await browser?.close().catch(() => null);
  chrome?.kill();
  for (const child of children) child.kill();
  forwarder.close();
  forwarder.closeAllConnections();
  await closePool();
  await delay(500);
  await rm(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => null);
}
if (wrong.length) {
  console.log(`${wrong.length} wrong:\n- ${wrong.join("\n- ")}`);
  assert.fail("the Context page must never replace newer text with older text");
}
console.log("context safe page ok: newer text stays, unsaved text stays, the member chooses");
