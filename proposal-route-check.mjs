// Sends the requests of the "Accept & save" and "Reject" buttons to a running server: POST
// /api/context/edit/proposals/ID/apply and /reject. Prints each answer, the edit's state and the text stored in Postgres.
// Run in a checkout of tasknode with DATABASE_URL (a migrated test database): node proposal-route-check.mjs
// One made-up account per server, edits written by hand, no AI model. Nothing here is part of the pull request.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const from = (file) => import(pathToFileURL(join(process.cwd(), file)));
const { closePool, query } = await from("server/db/pool.js");
const { createDevSession } = await from("server/repositories/auth-sessions.js");
const { createContextEditProposal, getContextEditProposal } = await from("server/repositories/context-edit.js");
const { getContextDocument } = await from("server/repositories/context.js");
const { contextDocumentPacket } = await from("server/context-line-map.js");

const probe = createServer().listen(0, "127.0.0.1");
await once(probe, "listening");
const origin = `http://127.0.0.1:${probe.address().port}`;
probe.close();
await once(probe, "close");
const server = spawn(process.execPath, ["server/index.js"], {
  env: { ...process.env, PORT: new URL(origin).port, TASKNODE_PROCESS_ROLE: "web", TASKNODE_MIGRATIONS: "release" },
  stdio: ["ignore", "ignore", "pipe"],
});
let log = "";
server.stderr.on("data", (text) => { log = (log + text).slice(-3000); });
let ready = false;
for (let attempt = 0; attempt < 300 && !ready && server.exitCode === null; attempt += 1) {
  ready = await fetch(`${origin}/health`).then((answer) => answer.json()).then((health) => health.database === "ready").catch(() => false);
  if (!ready) await delay(200);
}
if (!ready) throw new Error(`the server did not start\n${log}`);

const { sessionId, session: { accountId } } = await createDevSession({ email: "proposal-route@made-up.local" });
const post = async (path, body = {}, cookie = `tasknode_session=${sessionId}`) => {
  const answer = await fetch(origin + path, { method: "POST", headers: { cookie, origin, "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: answer.status, body: await answer.json() };
};
const stored = async () => {
  const { rows } = await query("SELECT d.revision, r.body FROM context_documents d JOIN context_revisions r ON r.id = d.current_revision_id WHERE d.account_id = $1", [accountId]);
  return `version ${rows[0].revision} ${JSON.stringify(rows[0].body)}`;
};
const edit = async (targetBefore, targetAfter) => {
  const packet = contextDocumentPacket(await getContextDocument({ accountId }));
  return createContextEditProposal({ accountId, conversationId: "c", assistantMessageId: "m", baseContextRevision: packet.revision, baseBodySha256: packet.bodySha256, operation: "replace_block", targetBefore, targetAfter });
};
const send = async (what, proposal, action, cookie) => {
  const { status, body } = await post(`/api/context/edit/proposals/${proposal.id}/${action}`, {}, cookie);
  const state = await getContextEditProposal({ accountId, proposalId: proposal.id }).catch(() => null);
  console.log(`${what}\n  POST .../${proposal.id === "ctxedit_none" ? "NONE" : "ID"}/${action}: ${status} ${body.message || body.error}${state ? ` | edit: ${state.state}` : ""} | stored: ${await stored()}`);
};

await post("/api/context/edit/save", { title: "My context", body: "<h2>Goals</h2><p>Evenings only</p><p>Call Ann</p>" });
const accepted = await edit("Evenings only", "Weekends only"), older = await edit("Call Ann", "Call Bo");
console.log(`stored at the start: ${await stored()}`);
await send("signed out", accepted, "apply", "");
await send("accept", accepted, "apply");
await send("accept an edit made for the older text", older, "apply");
await send("reject", await edit("Call Ann", "Call Bo"), "reject");
await send("an action that does not exist", older, "other");
await send("an edit that does not exist", { id: "ctxedit_none" }, "apply");
server.kill();
await closePool();
