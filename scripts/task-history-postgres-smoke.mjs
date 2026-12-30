// The task list of members with more than 200 tasks, read the way members and their agents read it:
// GET /api/tasks and the tasknode_list_tasks tool, on a real Postgres database. Every member and task is made up.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { migrateDatabase } from "../server/db/migrate.js";
import { closePool, query } from "../server/db/pool.js";
import { getOrCreateProviderAccount } from "../server/repositories/accounts.js";
import { linkWalletToAccount } from "../server/repositories/account-wallets.js";
import { listTaskProjectionRewards } from "../server/repositories/tasks.js";
import { completeTerminalAuthRequest, consumeTerminalAuthRequestSession, createTerminalAuthRequest } from "../server/repositories/terminal-auth.js";
import { handleTaskNodeMcpRoute } from "../server/tasknode-mcp.js";
import { handleTaskReadRoute } from "../server/task-routes.js";
import { reconcileTaskVisibleState } from "../src/features/tasks/task-visible-state.js";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
process.env.TASKNODE_DATABASE_ENABLED = "true";
await migrateDatabase();

const run = randomUUID().slice(0, 8);
const START = Date.parse("2026-01-01T00:00:00Z");
const PAGE_LIMIT = 60; // stops a paging loop that never ends
const failures = [];
const check = (name, actual, wanted) => {
  try { assert.deepEqual(actual, wanted); } catch { failures.push(`${name}: ${JSON.stringify(actual)}, should be ${JSON.stringify(wanted)}`); }
};

async function member(label) {
  const username = `history_${label}_${run}`;
  const account = await getOrCreateProviderAccount({ provider: "github", providerUserId: `gh_${username}`, username, displayName: username });
  const accountId = account.id || account.accountId;
  const wallet = `rHistory${label}${run}`.replace(/[^A-Za-z0-9]/g, "").padEnd(34, "x").slice(0, 34);
  await linkWalletToAccount({ accountId, address: wallet });
  const request = await createTerminalAuthRequest({ provider: "github", origin: "https://tasknode.test" });
  await completeTerminalAuthRequest({ requestId: request.requestId, accountId, provider: "github" });
  const { terminalToken } = await consumeTerminalAuthRequestSession({ requestId: request.requestId, pollToken: request.pollToken });
  return { label, accountId, wallet, token: terminalToken };
}

// `at` is seconds after START, or a full timestamp when microseconds matter.
async function insert(who, rows) {
  await query(
    `INSERT INTO task_projections (task_id, account_id, subject_wallet, status, title, task_kind, reward_offer_pft, reward_actual_pft, source, updated_at, last_event_at)
     SELECT item->>'id', $2, $3, item->>'status', 'Made-up task ' || (item->>'id'), 'personal', 1, 1, 'direct_write', (item->>'at')::timestamptz, (item->>'at')::timestamptz
     FROM jsonb_array_elements($1::jsonb) item`,
    [JSON.stringify(rows.map((row) => ({ ...row, at: typeof row.at === "string" ? row.at : new Date(START + row.at * 1000).toISOString() }))), who.accountId, who.wallet]
  );
}
const many = (who, status, count, from = 1000, tag = status) =>
  Array.from({ length: count }, (_, index) => ({ id: `task_${run}_${who.label}_${tag}_${String(index).padStart(5, "0")}`, status, at: from + index }));

async function site(who, params = "") {
  let answer;
  await handleTaskReadRoute({
    getTaskWallets: async () => ({ active: who.wallet, legacy: "" }),
    json: (_res, status, body) => { answer = { status, body }; },
    req: { method: "GET" }, res: {}, session: { accountId: who.accountId }, url: new URL(`https://tasknode.test/api/tasks${params}`),
  }).catch((error) => { answer = { status: error.status || 500, body: { error: error.code || error.message } }; });
  return answer;
}

async function agent(who, args) {
  const request = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "tasknode_list_tasks", arguments: args } });
  let raw = "";
  await handleTaskNodeMcpRoute({
    req: {
      method: "POST", headers: { authorization: `Bearer ${who.token}`, "content-type": "application/json" }, socket: { remoteAddress: "127.0.0.1" },
      async *[Symbol.asyncIterator]() { yield Buffer.from(request); },
    },
    res: { writeHead() {}, setHeader() {}, end(chunk = "") { raw += chunk; } },
    url: new URL("https://tasknode.test/mcp"), origin: "https://tasknode.test", responseHeadersForAuthResult: () => ({}),
  });
  const answer = JSON.parse(raw);
  return answer.error ? { refused: answer.error.message } : JSON.parse(answer.result.content[0].text);
}

const ids = (tasks) => tasks.map((task) => task.taskId);

// What the page shows: the tab totals, the open rows, and every row the "Show older tasks" button can reach.
async function readSite(who) {
  const { body } = await site(who);
  const shown = reconcileTaskVisibleState({ accountId: who.accountId, linkedWalletAddress: who.wallet, tasks: body });
  const reached = {};
  let pages = 0;
  for (const tab of ["refused", "rewarded"]) {
    reached[tab] = ids(shown[tab]);
    let cursor = body.sync.older?.[tab] > 0 ? body.sync.older.cursor : null;
    for (let page = 0; cursor && page < PAGE_LIMIT; page += 1, pages += 1) {
      const older = await site(who, `?tab=${tab}&cursor=${encodeURIComponent(cursor)}`);
      if (older.status !== 200) throw new Error(`older page answered ${older.status}`);
      reached[tab].push(...ids(older.body.tasks));
      cursor = older.body.nextCursor;
    }
  }
  return { totals: shown.counts, outstanding: ids(shown.outstanding), verification: ids(shown.verification), ...reached, pages, firstPage: body };
}

async function readAgent(who) {
  const result = { totals: null, pages: 0 };
  for (const tab of ["outstanding", "verification", "refused", "rewarded"]) {
    const first = await agent(who, { tab });
    result.totals ||= first.counts;
    result[tab] = ids(first.tasks || []);
    let cursor = first.nextCursor;
    for (let page = 0; cursor && page < PAGE_LIMIT; page += 1, result.pages += 1) {
      const older = await agent(who, { tab, cursor });
      result[tab].push(...ids(older.tasks));
      cursor = older.nextCursor;
    }
  }
  return result;
}

async function expectAll(who, title, rows) {
  const wanted = { outstanding: [], verification: [], refused: [], rewarded: [] };
  const tab = { accepted: "outstanding", verification_requested: "verification", refused: "refused", expired: "refused", rewarded: "rewarded", reward_decided: "rewarded" };
  for (const row of rows) wanted[tab[row.status]].push(row.id);
  const totals = Object.fromEntries(Object.entries(wanted).map(([key, list]) => [key, list.length]));
  console.log(`\n${title}\n  in the database  open ${totals.outstanding}, in verification ${totals.verification}, refused ${totals.refused}, paid ${totals.rewarded}`);
  for (const [name, seen] of [["GET /api/tasks", await readSite(who)], ["tasknode_list_tasks", await readAgent(who)]]) {
    console.log(`  ${name.padEnd(20)} totals: open ${seen.totals.outstanding}, in verification ${seen.totals.verification}, refused ${seen.totals.refused}, paid ${seen.totals.rewarded}` +
      ` | listed: open ${seen.outstanding.length}, in verification ${seen.verification.length}, refused ${seen.refused.length}, paid ${seen.rewarded.length} (${seen.pages} older pages)`);
    check(`${title}, ${name}, totals`, seen.totals, totals);
    for (const key of Object.keys(wanted)) {
      check(`${title}, ${name}, number of ${key}`, seen[key].length, wanted[key].length);
      check(`${title}, ${name}, every ${key} task once`, [...seen[key]].sort().join() === [...wanted[key]].sort().join(), true);
    }
  }
}

try {
  const big = await member("big");
  const bigRows = [...many(big, "rewarded", 2171), { id: `task_${run}_big_open`, status: "accepted", at: 0 }];
  await insert(big, bigRows);
  await expectAll(big, "2,171 paid tasks and one older open task", bigRows);

  const answer = await member("answer");
  const answerRows = [...many(answer, "rewarded", 200), { id: `task_${run}_answer_wait`, status: "verification_requested", at: 0 }];
  await insert(answer, answerRows);
  await expectAll(answer, "200 paid tasks and an older one waiting for the member's answer", answerRows);

  const mixed = await member("mixed");
  const mixedRows = [...many(mixed, "refused", 260, 5000), ...many(mixed, "expired", 40, 9000), ...many(mixed, "rewarded", 330, 1000),
    { id: `task_${run}_mixed_open`, status: "accepted", at: 0 }, { id: `task_${run}_mixed_pay`, status: "reward_decided", at: 1 }];
  await insert(mixed, mixedRows);
  await expectAll(mixed, "300 newer refused tasks, 330 paid, an open task and one whose payment is decided", mixedRows);

  const exact = await member("exact");
  const exactRows = many(exact, "rewarded", 200);
  await insert(exact, exactRows);
  await expectAll(exact, "Exactly 200 paid tasks", exactRows);
  check("Exactly 200, nothing older is offered", (await site(exact)).body.sync.older, null);
  const next = [{ id: `task_${run}_exact_201`, status: "rewarded", at: 1 }];
  await insert(exact, next);
  await expectAll(exact, "201 paid tasks", [...exactRows, ...next]);

  // 450 tasks in one microsecond step of each other, so page edges fall inside equal and nearly equal times.
  const tied = await member("tied");
  const tiedRows = many(tied, "rewarded", 450).map((row, index) => ({ ...row, at: `2026-02-01T00:00:00.${String(100000 + Math.floor(index / 150)).padStart(6, "0")}Z` }));
  await insert(tied, tiedRows);
  await expectAll(tied, "450 paid tasks with the same or nearly the same time", tiedRows);

  // Another account, another wallet of the same account, and an old-site task.
  const other = await member("other");
  await insert(other, many(other, "rewarded", 300, 1000, "secret"));
  const second = { ...big, wallet: `${big.wallet.slice(0, 33)}2` };
  await insert(second, many({ label: "big2" }, "rewarded", 300, 1000, "secondwallet"));
  await query(
    `INSERT INTO legacy_pftasks_tasks (source_task_id, legacy_user_id, wallet_address, title, source_status, task_category, source_created_at, source_updated_at)
     VALUES ($1, 'made-up', $2, 'Made-up old-site task', 'rewarded', 'personal', '2025-01-01', '2025-01-01')`,
    [randomUUID(), big.wallet]
  );
  const again = await readSite(big);
  const foreign = [...again.rewarded, ...again.refused].filter((id) => id.includes("secret") || id.includes("secondwallet"));
  const restored = again.rewarded.filter((id) => id.startsWith("legacy_pftasks_task_"));
  console.log(`\nOther accounts, other wallets and the old site\n  rows of another account or wallet: ${foreign.length} | old-site tasks: ${restored.length} on the first page, ${again.firstPage.sync.legacyHistoryCount} counted apart | paid total on the page: ${again.totals.rewarded}`);
  check("No row of another account or wallet", foreign, []);
  check("The old-site task is read once, on the first page only", [restored.length, again.firstPage.sync.legacyHistoryCount], [1, 1]);
  check("The page's paid total is 2,171 plus the old-site task", again.totals.rewarded, 2172);
  const stolen = (await site(big)).body.sync.older?.cursor || "";
  check("Another member's cursor is refused", (await site(other, `?tab=rewarded&cursor=${encodeURIComponent(stolen)}`)).status, 400);
  check("A cursor is refused after a switch to the account's other wallet", (await site(second, `?tab=rewarded&cursor=${encodeURIComponent(stolen)}`)).status, 400);

  // A task that changes between two pages moves to the front. Nothing else may be skipped or repeated.
  const moving = await member("moving");
  const movingRows = many(moving, "rewarded", 500);
  await insert(moving, movingRows);
  const before = (await site(moving)).body;
  const pageOne = await site(moving, `?tab=rewarded&cursor=${encodeURIComponent(before.sync.older?.cursor || "")}`);
  const moved = movingRows[10].id;
  await query("UPDATE task_projections SET updated_at = now() WHERE task_id = $1", [moved]);
  const rest = [];
  for (let cursor = pageOne.body.nextCursor, page = 0; cursor && page < PAGE_LIMIT; page += 1) {
    const older = await site(moving, `?tab=rewarded&cursor=${encodeURIComponent(cursor)}`);
    rest.push(...ids(older.body.tasks));
    cursor = older.body.nextCursor;
  }
  const seen = [...ids(before.rewarded), ...ids(pageOne.body.tasks || []), ...rest];
  const afterwards = ids((await site(moving)).body.rewarded);
  check("A task changed between pages is missed only by the later pages, and heads the next first page",
    [seen.length, new Set(seen).size, seen.includes(moved), afterwards[0]], [499, 499, false, moved]);

  check("A broken cursor is refused", (await site(big, "?tab=rewarded&cursor=nonsense")).status, 400);
  check("An agent's broken cursor is refused", (await agent(big, { tab: "rewarded", cursor: "nonsense" })).refused, "Task page cursor is invalid.");
  check("Open tabs have no older pages", (await site(big, `?tab=outstanding&cursor=${encodeURIComponent(stolen)}`)).status, 400);
  const rewards = await listTaskProjectionRewards({ accountId: mixed.accountId, walletAddress: mixed.wallet, limit: 10 });
  check("The rewards tool still finds payments behind 300 newer refused tasks", rewards.rewards.length, 10);

  console.log(`\n${failures.length ? `${failures.length} wrong:\n- ${failures.slice(0, 40).join("\n- ").slice(0, 9000)}` : "task history ok: every task is counted, listed and reachable"}`);
  assert.equal(failures.length, 0, "members with more than 200 tasks must see all of them");
} finally {
  await query("DELETE FROM task_projections WHERE task_id LIKE $1", [`task_${run}_%`]);
  await closePool();
}
