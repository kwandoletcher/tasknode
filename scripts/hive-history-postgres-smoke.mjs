// Hive's history, read the way members and their agents read it: GET /api/hive/group, the tasknode_hive_read tool
// and GET /api/hive/projects, on a real Postgres database. Every message, board and task is made up.
import assert from "node:assert/strict";
import { migrateDatabase } from "../server/db/migrate.js";
import { closePool, query } from "../server/db/pool.js";
import { completeTerminalAuthRequest, consumeTerminalAuthRequestSession, createTerminalAuthRequest } from "../server/repositories/terminal-auth.js";
import { handleHiveGroupRoute } from "../server/hive-group-routes.js";
import { handleHiveRoute } from "../server/hive-routes.js";
import { handleTaskNodeMcpRoute } from "../server/tasknode-mcp.js";
import { boardId, insertMessages, LATE_POST, message, removeAll, ROOM_SIZE, seedBoards, seedRooms, several, signUp } from "./hive-history-fixture.mjs";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
process.env.TASKNODE_DATABASE_ENABLED = "true";
await migrateDatabase();

const READ_LIMIT = 40; // stops a reading loop that never ends
const failures = [];
const check = (name, actual, wanted) => {
  try { assert.deepEqual(actual, wanted); } catch { failures.push(`${name}: ${JSON.stringify(actual)}, should be ${JSON.stringify(wanted)}`); }
};
const ids = (rows) => rows.map((row) => row.id);
const count = (seen, wanted) => ({ got: seen.length, once: new Set(seen).size === seen.length, all: wanted.every((id) => seen.includes(id)), inOrder: seen.join() === wanted.join() });
const complete = (wanted) => ({ got: wanted.length, once: true, all: true, inOrder: true });

const accountId = await signUp("reader");
const request = await createTerminalAuthRequest({ provider: "github", origin: "https://tasknode.test" });
await completeTerminalAuthRequest({ requestId: request.requestId, accountId, provider: "github" });
const { terminalToken } = await consumeTerminalAuthRequestSession({ requestId: request.requestId, pollToken: request.pollToken });

async function site(handler, path, session = null) {
  let answer;
  await handler({
    getLinkedWallet: async () => null, json: (_res, status, body) => { answer = { status, body: JSON.parse(JSON.stringify(body)) }; },
    readJson: async () => ({}), req: { method: "GET", headers: {} }, res: {}, session, url: new URL(path, "https://tasknode.test"),
  });
  return answer;
}

async function agent(args) {
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "tasknode_hive_read", arguments: args } });
  let raw = "";
  await handleTaskNodeMcpRoute({
    req: { method: "POST", headers: { authorization: `Bearer ${terminalToken}`, "content-type": "application/json" }, socket: { remoteAddress: "127.0.0.1" }, async *[Symbol.asyncIterator]() { yield Buffer.from(body); } },
    res: { writeHead() {}, setHeader() {}, end(chunk = "") { raw += chunk; } },
    url: new URL("https://tasknode.test/mcp"), origin: "https://tasknode.test", responseHeadersForAuthResult: () => ({}),
  });
  const answer = JSON.parse(raw);
  return answer.error ? { error: answer.error.message } : JSON.parse(answer.result.content[0].text);
}

// Reads on with the bookmark each answer gives, until an answer brings nothing or says nothing is waiting.
async function catchUp(after, limit) {
  const seen = [], more = [];
  let bookmark = after;
  for (let read = 0; read < READ_LIMIT; read += 1) {
    const answer = await agent({ after: bookmark, ...(limit ? { limit } : {}) });
    seen.push(...ids(answer.messages));
    more.push(answer.hasMore);
    bookmark = answer.lastSequence;
    if (!answer.messages.length || answer.hasMore === false) break;
  }
  return { seen, more, bookmark };
}

const channels = await seedRooms();
try {
  // The room, in the order its messages reached Task Node.
  const room = several("main", 1, ROOM_SIZE), wanted = ids(room);
  const pending = message("main", ROOM_SIZE + 1, { state: "pending", accountId });
  await insertMessages(channels, [pending]);

  const first = await site(handleHiveGroupRoute, "/api/hive/group");
  const seen = ids(first.body.messages), pages = [seen.length];
  for (let more = first.body.hasOlder, oldest = first.body.messages[0].sequence; more && pages.length < READ_LIMIT;) {
    const page = await site(handleHiveGroupRoute, `/api/hive/group?before=${oldest}`);
    seen.unshift(...ids(page.body.messages));
    pages.push(page.body.messages.length);
    more = page.body.hasOlder;
    oldest = page.body.messages[0]?.sequence;
  }
  console.log(`Chat page, a room with ${ROOM_SIZE} messages\n  GET /api/hive/group reaches ${seen.length} of ${ROOM_SIZE} (pages of ${pages.join(", ")})`);
  check("Chat page, every message once and in order", count(seen, wanted), complete(wanted));
  check("Chat page, page sizes", pages, [120, 120, 95]);
  const own = (await site(handleHiveGroupRoute, "/api/hive/group", { accountId })).body;
  check("The writer still sees their own waiting post, last", [own.messages.length, own.messages.at(-1).id], [120, pending.id]);
  check("Their older messages start right below", ids((await site(handleHiveGroupRoute, `/api/hive/group?before=${own.messages[0].sequence}`)).body.messages).at(-1), wanted[ROOM_SIZE - 120]);
  check("Nobody else does", seen.includes(pending.id), false);
  const side = await site(handleHiveGroupRoute, `/api/hive/group?channelId=${channels.side}`);
  check("A room of five has nothing older", [side.body.messages.length, side.body.hasOlder], [5, false]);
  check("An older page stays in its room", ids((await site(handleHiveGroupRoute, `/api/hive/group?channelId=${channels.side}&before=${room.at(-1).sequence}`)).body.messages), ids(several("side", 1, 5)));
  for (const broken of ["0", "-5", "1.5", "abc", ""]) check(`before=${broken} is refused`, (await site(handleHiveGroupRoute, `/api/hive/group?before=${broken}`)).status, 400);

  console.log("\nConnected agent, tasknode_hive_read with its bookmark, messages received of those waiting");
  for (const limit of [0, 100]) {
    const received = [];
    for (const waiting of [1, 30, 31, 100, 101, 334]) {
      const from = ROOM_SIZE - waiting, missed = wanted.slice(from), size = limit || 30;
      const { seen: got, more, bookmark } = await catchUp(room[from - 1].sequence, limit);
      received.push(`${got.length} of ${waiting}`);
      check(`Agent, ${limit || "default"} a read, ${waiting} waiting`, count(got, missed), complete(missed));
      check(`Agent, ${limit || "default"} a read, ${waiting} waiting, hasMore on each read`, more, Array.from({ length: Math.ceil(waiting / size) }, (_, index, all = Math.ceil(waiting / size)) => index < all - 1));
      check(`Agent, ${limit || "default"} a read, ${waiting} waiting, bookmark at the end`, bookmark, room.at(-1).sequence);
    }
    console.log(`  ${limit ? `limit ${limit}` : "default 30"}: ${received.join(", ")}`);
  }
  const idle = await agent({ after: room.at(-1).sequence });
  check("Nothing new keeps the bookmark", [idle.messages.length, idle.lastSequence, idle.hasMore], [0, room.at(-1).sequence, false]);
  const newest = await agent({});
  check("A read without a bookmark is as before", [ids(newest.messages), newest.lastSequence, Object.keys(newest).sort()],
    [wanted.slice(-30), room.at(-1).sequence, ["account", "channel", "lastSequence", "messages", "ok", "unreadForUser"]]);

  const back = [];
  for (let before = newest.messages[0].sequence, read = 0; before && read < READ_LIMIT; read += 1) {
    const answer = await agent({ before, limit: 100 });
    back.unshift(...ids(answer.messages));
    check("A look back gives no bookmark", "lastSequence" in answer, false);
    before = answer.hasMore ? answer.messages[0].sequence : 0;
  }
  const reached = new Set([...ids((await agent({ limit: 100 })).messages), ...back]);
  console.log(`  messages an agent can reach at all: ${reached.size} of ${ROOM_SIZE}`);
  check("Agent, looking back, every older message once and in order", count(back, wanted.slice(0, -30)), complete(wanted.slice(0, -30)));
  check("A bookmark past the end of any room is not an error", (await agent({ before: 1e30, limit: 1 })).messages?.map((row) => row.id), [wanted.at(-1)]);
  check("after and before together are refused", (await agent({ after: 5, before: 9 })).error, "hive_cursor_invalid");
  check("The late post is one of the messages waiting", (await agent({ after: room[LATE_POST - 2].sequence, limit: 1 })).messages.map((row) => row.text), [`main message ${LATE_POST}`]);

  await seedBoards();
  const started = performance.now();
  const { document } = (await site(handleHiveRoute, "/api/hive/projects")).body;
  const elapsed = Math.round(performance.now() - started);
  const line = (board) => (board ? `${board.taskCount} tasks, ${board.contributorCount} operators, ${board.pft} PFT` : "not listed");
  console.log("\nBoards, GET /api/hive/projects");
  const boards = {
    "Active board, 6 tasks, 1,959.5 PFT offered or paid": [document.projects[boardId("active")], "6 tasks, 4 operators, 1959.5 PFT"],
    "Archived board with the same 6 tasks, 390.5 PFT paid": [document.archivedProjects[boardId("archived")], "6 tasks, 4 operators, 390.5 PFT"],
    "Locked board, 1 paid and 1 refused task, 100 PFT paid": [document.archivedProjects[boardId("locked")], "2 tasks, 2 operators, 100 PFT"],
    "Archived board with one person listed and no task": [document.archivedProjects[boardId("listedOnly")], "0 tasks, 1 operators, 0 PFT"],
    "Archived board hidden from Hive": [document.archivedProjects[boardId("hidden")], "not listed"],
  };
  for (const [name, [board, expected]] of Object.entries(boards)) {
    console.log(`  ${name}: ${line(board)}`);
    check(name, line(board), expected);
  }
  const archived = document.archivedProjects[boardId("archived")];
  check("Open and closed tasks add up", [archived.tasksInFlight, archived.terminalTaskCount], [1, 5]);
  check("The archived board's tasks stay out of the document", JSON.stringify(document).includes(`task_${boardId("archived").split("_").at(-1)}_archived_`), false);
  console.log(`  answered in ${elapsed} ms`);

  console.log(`\n${failures.length ? `${failures.length} wrong:\n- ${failures.join("\n- ").slice(0, 9000)}` : "hive history ok: every message and board total is reachable"}`);
  assert.equal(failures.length, 0, "Hive must show members and agents its whole history");
} finally {
  await removeAll(channels);
  await query("DELETE FROM hive_group_reads WHERE account_id=$1", [accountId]);
  await closePool();
}
