// Made-up members and paid tasks for the two checks of the Rewarded tab. The rows go into the tables the app writes,
// and each reward is built by the review worker's own code, so its fields are the ones the app stores.
import { randomUUID } from "node:crypto";
import { closePool, query } from "../server/db/pool.js";
import { buildRewardOutcomePayload, normalizeRewardScore } from "../server/task-review-reward.js";
import { getOrCreateProviderAccount } from "../server/repositories/accounts.js";
import { completeTerminalAuthRequest, consumeTerminalAuthRequestSession, createTerminalAuthRequest } from "../server/repositories/terminal-auth.js";
import { registerPftlSyncWallet } from "../server/repositories/pftl-cache.js";
import { handleTaskReadRoute } from "../server/task-routes.js";
import { handleTaskNodeMcpRoute } from "../server/tasknode-mcp.js";
import { CHAIN_ID } from "../shared/l1-domain.js";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
process.env.TASKNODE_DATABASE_ENABLED = "true";
export { closePool, query };

// Every age below stays at least half an hour away from the 7 and 30 day edges, so a slow run changes nothing.
const NOW = Date.parse(process.env.REWARDED_RESULTS_NOW || new Date().toISOString());
const HOUR = 3_600_000;
export const at = (hoursAgo) => new Date(NOW - hoursAgo * HOUR).toISOString();
const DAY = 24;

async function member(name, wallet) {
  const { id: accountId } = await getOrCreateProviderAccount({ provider: "github", providerUserId: `made-up-${name}`, username: `made-up-${name}`, displayName: `Made-up ${name}` });
  await query("INSERT INTO account_linked_wallets(account_id, wallet_address, status) VALUES($1,$2,'linked') ON CONFLICT (account_id) DO NOTHING", [accountId, wallet]);
  await registerPftlSyncWallet({ walletAddress: wallet, accountId, role: "user", priority: 10, status: "active", metadata: {} });
  return { accountId, wallet };
}

const reviewed = (completion, evidence_quality, more = {}) => ({ decision: "reward", completion, evidence_quality, reason: "Made-up reason.", user_feedback: "Made-up advice.", ...more });

// One rewarded task: its row and its reward event. `review` is what the reviewer answered, null when no scores were kept.
export async function rewardedTask({ accountId, wallet }, taskId, { title = taskId, offer = 3, pay = offer, review, hoursAgo, cap = 0, board = false, kind = "personal", event = true, eventAt = hoursAgo, eventSavedAt = eventAt, row = true, savedHoursAgo = hoursAgo, onRecord = true }) {
  if (event) {
    const score = review && normalizeRewardScore({ ...review, reward_pft: pay }, offer, { badgeRewardCapPft: cap });
    const { payload } = buildRewardOutcomePayload({
      row: { task_id: taskId, subject_wallet: wallet }, score: score || { reward_pft: pay }, scoringMetadata: { provider: board ? "board_manager_agent" : "made-up model" },
      taskOffer: { title }, initialSubmission: { evidence_items: [{ artifact_type: "text", value: "Made-up proof. ".repeat(200) }] }, createdAt: at(eventAt),
    });
    if (!score) for (const field of ["reward_score", "reward_decision", "reward_summary"]) delete payload[field];
    await query(
      `INSERT INTO task_events(id, task_id, account_id, wallet_address, event_type, payload_json, source_cid, source_tx_hash, occurred_at, created_at, event_digest)
       VALUES($1,$2,$3,$4,'pf.reward.v1',$5::jsonb,$1,$1,$6,$7,$1)`,
      [`evt_${taskId}_${eventAt}`, taskId, accountId, wallet, JSON.stringify(payload), at(eventAt), at(eventSavedAt)]
    );
  }
  if (row) {
    await query(
      `INSERT INTO task_projections(task_id, account_id, subject_wallet, status, title, task_kind, reward_offer_pft, reward_actual_pft, last_event_tx_hash, last_event_cid, last_event_at, updated_at, event_count)
       VALUES($1,$2,$3,'rewarded',$4,$5,$6,$7,$1,$1,$8,$9,$10)`,
      [taskId, accountId, wallet, title, kind, offer, pay, at(hoursAgo), at(savedHoursAgo), onRecord ? 1 : 0]
    );
  }
}

// The review is done and the payment is not on record yet. The row already holds the amount.
const pendingTask = ({ accountId, wallet }, taskId, hoursAgo) => query(
  `INSERT INTO task_projections(task_id, account_id, subject_wallet, status, title, task_kind, reward_offer_pft, reward_actual_pft, last_event_at, updated_at, event_count)
   VALUES($1,$2,$3,'reward_decided','Reward pending','personal',2,2,$4,$4,1)`, [taskId, accountId, wallet, at(hoursAgo)]);

const LONG_ADVICE = `The reviewer could not open the test run. Put the public link of the run beside the claim, and name the step that shows the result. ${"Then say which file each number comes from. ".repeat(8)}`;

// The rows that differ from the ordinary, by title, on the wallet in use. All but the last were paid in the last 7 days.
export const CASES = {
  "Paid in part": { offer: 5, pay: 4.5, review: reviewed(95, 82, { decision: "partial_reward", user_feedback: LONG_ADVICE }) },
  "Closed without pay": { offer: 5, pay: 0, review: reviewed(40, 0, { decision: "reject", user_feedback: "Send the file the task asks for." }) },
  "Paid without scores": { offer: 4, review: null },
  "Paid without an event": { offer: 2, event: false },
  "Decided by a board": { offer: 30, pay: 20, kind: "network", board: true, review: reviewed(100, 100, { decision: "partial_reward", user_feedback: "Merge the second half too." }) },
  "Refused by a board": { offer: 30, pay: 0, kind: "network", board: true, review: reviewed(100, 100, { decision: "reject", user_feedback: "The change was not merged." }) },
  "Up to the badge limit": { offer: 50, pay: 20, cap: 20, kind: "network", review: reviewed(100, 100) },
  "Paid below the badge limit": { offer: 50, pay: 12, cap: 20, kind: "network", review: reviewed(80, 90) },
  "Cut to the badge limit": { offer: 50, pay: 20, cap: 20, kind: "network", review: reviewed(80, 90, { decision: "partial_reward" }) },
  "Evidence of 0": { offer: 3, review: reviewed(100, 0, { user_feedback: "Attach the proof." }) },
  "Evidence of 84": { offer: 3, review: reviewed(96, 84, { user_feedback: "Name the command." }) },
  "Evidence of 85": { offer: 3, review: reviewed(96, 85) },
  "Paid without an offer": { offer: 0, pay: 3, review: reviewed(97, 93) },
  "Two reward events": { offer: 3, review: reviewed(98, 91) },
  "Paid 70 days ago, saved again today": { offer: 3, review: reviewed(94, 88), hoursAgo: 70 * DAY, savedHoursAgo: 15.5 },
};
export const id = (title) => `task_results_${title.toLowerCase().replaceAll(" ", "_")}`;

// 230 paid tasks: 220 on the wallet in use and 10 on the linked L1 wallet. 90 of the 230 were paid in the last 7 days
// and 150 in the last 30.
export async function seed() {
  const owner = await member("owner", "rMadeUpOwner"), other = await member("other", "rMadeUpOther"), teammate = await member("teammate", "rMadeUpTeammate"), waiting = await member("waiting", "rMadeUpWaiting"), few = await member("few", "rMadeUpFew"), refused = await member("refused", "rMadeUpRefused");
  const l1 = { ...owner, wallet: `pf${"a".repeat(64)}` }, gone = { ...owner, wallet: "rMadeUpUnlinked" };
  await query("INSERT INTO account_l1_wallets(account_id, chain_id, l1_address, everyday_pubkey_hex) VALUES($1,$2,$3,'00')", [owner.accountId, CHAIN_ID, l1.wallet]);

  let hour = 1.5;
  for (const [title, task] of Object.entries(CASES)) await rewardedTask(owner, id(title), { title, hoursAgo: hour++, ...task });
  // The older event was saved later. The airdrop goes by the time of the reward, not by the time it was saved.
  await rewardedTask(owner, id("Two reward events"), { offer: 3, review: reviewed(20, 10), hoursAgo: 60, eventSavedAt: 0.5, row: false });
  await pendingTask(owner, id("Reward pending"), 1);
  await query("INSERT INTO legacy_pftasks_tasks(source_task_id, legacy_user_id, wallet_address, title, source_status, task_category, reward_amount_estimate, reward_amount_actual, reward_paid_at, source_created_at) VALUES('made_up_1','made-up',$1,'From the old site','rewarded','personal',6,5,$2,$2)", [owner.wallet, at(200 * DAY)]);

  // The airdrop does not count a payment that is not on record yet, so the totals do not either.
  await rewardedTask(owner, id("Not on record"), { title: "Not on record", hoursAgo: 17.5, onRecord: false, review: reviewed(90, 90) });

  // The rest is ordinary: paid in full, evidence 86 to 97, completion 90 to 100.
  const ordinary = async (who, tag, count, from, step) => {
    for (let n = 0; n < count; n += 1) await rewardedTask(who, `task_results_${tag}_${n}`, { title: `Made-up task ${tag} ${n + 1}`, hoursAgo: from + n * step, review: reviewed(90 + (n % 11), 86 + (n % 12)) });
  };
  await ordinary(owner, "week", 74, 20.5, 1.9);
  await ordinary(owner, "month", 56, 7 * DAY + 0.5, 9.7);
  await ordinary(owner, "older", 77, 30 * DAY + 0.5, 11);
  await ordinary(l1, "l1week", 4, 30.5, 24);
  await ordinary(l1, "l1month", 4, 8 * DAY, 48);
  await ordinary(l1, "l1older", 2, 40 * DAY, 48);
  await rewardedTask(gone, "task_results_unlinked", { title: "Paid on a wallet that is not linked", hoursAgo: 5, review: reviewed(99, 99) });
  // 59 paid tasks, one newer that was closed without pay, and four pending rewards: three newer than all of them, one in between.
  for (const [n, hoursAgo] of [1, 1.2, 1.4, 10].entries()) await pendingTask(waiting, `task_results_waiting_pending_${n}`, hoursAgo);
  await rewardedTask(waiting, "task_results_waiting_unpaid", { offer: 3, pay: 0, hoursAgo: 2.5, review: reviewed(30, 20, { decision: "reject" }) });
  await ordinary(waiting, "waiting", 59, 5.5, 2);
  // Fewer paid tasks than the limit, and two pending rewards.
  for (const [n, hoursAgo] of [1, 4].entries()) await pendingTask(few, `task_results_few_pending_${n}`, hoursAgo);
  await ordinary(few, "few", 5, 2.5, 1);
  // 12 tasks closed without pay, all newer than 5 paid ones.
  for (let n = 0; n < 12; n += 1) await rewardedTask(refused, `task_results_refused_${n}`, { offer: 3, pay: 0, hoursAgo: 1 + n / 4, review: reviewed(30, 20, { decision: "reject" }) });
  await ordinary(refused, "refused_paid", 5, 5.5, 1);
  await rewardedTask(other, "task_results_other", { title: "Another member's task", hoursAgo: 3, offer: 7, review: reviewed(77, 66) });
  await query(
    `INSERT INTO task_history_grants(grant_id, subject_account_id, viewer_account_id, subject_wallet_address, canonical_payload, wallet_signature, signer_public_key, signature_hash)
     VALUES($1,$2,$3,$4,'{}','made-up','made-up','made-up')`, [randomUUID(), owner.accountId, teammate.accountId, owner.wallet]);
  return { owner, other, teammate, waiting, few, refused, l1 };
}

export const json = (res, status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
const response = () => ({ status: 200, text: "", writeHead(status) { this.status = status; }, setHeader() {}, end(chunk = "") { this.text += chunk; } });
const bodyOf = (res) => (res.text ? JSON.parse(res.text) : null);

// The website's own task routes, as this member.
export async function website(who, path) {
  const res = response(), url = new URL(path, "http://127.0.0.1");
  const handled = await handleTaskReadRoute({ getLinkedWallet: async () => ({ status: "linked", address: who.wallet }), json, req: { method: "GET" }, res, session: who.accountId ? { accountId: who.accountId } : null, url })
    .catch((error) => { json(res, error.status || 500, { ok: false }); return true; });
  return { status: handled ? res.status : 404, body: bodyOf(res) };
}

// A connected agent of this member calls one tool, through the real sign-in and the real MCP route.
export async function agent(who, name, args = {}) {
  const request = await createTerminalAuthRequest({ provider: "github", origin: "https://tasknode.test" });
  await completeTerminalAuthRequest({ requestId: request.requestId, accountId: who.accountId, provider: "github" });
  const { terminalToken } = await consumeTerminalAuthRequestSession({ requestId: request.requestId, pollToken: request.pollToken });
  const message = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }));
  const res = response();
  await handleTaskNodeMcpRoute({
    req: { method: "POST", headers: { authorization: `Bearer ${terminalToken}`, "content-type": "application/json" }, socket: { remoteAddress: "127.0.0.1" }, async *[Symbol.asyncIterator]() { yield message; } },
    res, url: new URL("https://tasknode.test/mcp"), origin: "https://tasknode.test", responseHeadersForAuthResult: () => ({}),
  });
  const { text } = bodyOf(res).result.content[0];
  return { text, body: JSON.parse(text) };
}
