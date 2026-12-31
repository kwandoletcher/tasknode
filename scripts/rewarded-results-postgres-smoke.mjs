// The Rewarded tab's results on a real Postgres database: each task's offer, pay and scores, the totals of 7 and 30 days
// beside what the daily airdrop collects for the same member, the agent's answer, and who does not get any of it.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { agent, CASES, closePool, id, json, query, seed, website } from "./rewarded-results-fixture.mjs";
import { taskContextForAccount } from "../server/chat-task-context.js";
import { handleCollaborationRoute } from "../server/collaboration-routes.js";
import { applyOffchainTaskOffer, applyOffchainTaskTransition } from "../server/offchain-task-lifecycle.js";
import { buildDailyAirdropTaskRewardPacket } from "../server/profile-daily-airdrop.js";
import { getDirectoryRewardedTasksDocument } from "../server/repositories/directory-rewarded-tasks.js";
import { buildPublicProfileSnapshotInput } from "../server/repositories/profile-public.js";
import { directWriteReviewTransition } from "../server/task-review-publication.js";
import { buildRewardOutcomePayload, normalizeRewardScore } from "../server/task-review-reward.js";

const failures = [];
const check = (name, actual, wanted) => {
  try { assert.deepEqual(actual, wanted); } catch { failures.push(`${name}: ${JSON.stringify(actual)}, should be ${JSON.stringify(wanted)}`); }
};
const RESULT = ["offeredPft", "paidPft", "belowOffer", "badgeLimit", "scores", "evidenceQuality", "completion", "whatToFix"];
const cut = (text, size) => (text.length > size ? `${text.slice(0, size)}...` : text);
const mean = (values) => Number((values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(1));

// Offer, pay, below offer, badge limit, scores, evidence quality, completion, and how "What to fix" starts.
const WANTED = {
  "Paid in part": [5, 4.5, true, false, "recorded", 82, 95, "The reviewer could not open the test run."],
  "Closed without pay": [5, 0, true, false, "recorded", 0, 40, "Send the file the task asks for."],
  "Paid without scores": [4, 4, false, false, "not_recorded", null, null, ""],
  "Paid without an event": [2, 2, false, false, "not_recorded", null, null, ""],
  "Decided by a board": [30, 20, true, false, "board_decided", null, null, "Merge the second half too."],
  "Refused by a board": [30, 0, true, false, "board_decided", null, null, "The change was not merged."],
  "Up to the badge limit": [50, 20, true, true, "recorded", 100, 100, "Made-up advice."],
  "Paid below the badge limit": [50, 12, true, false, "recorded", 90, 80, "Made-up advice."],
  "Cut to the badge limit": [50, 20, true, false, "recorded", 90, 80, "Made-up advice."],
  "Evidence of 0": [3, 3, false, false, "recorded", 0, 100, "Attach the proof."],
  "Evidence of 84": [3, 3, false, false, "recorded", 84, 96, "Name the command."],
  "Evidence of 85": [3, 3, false, false, "recorded", 85, 96, ""],
  "Paid without an offer": [0, 3, false, false, "recorded", 93, 97, ""],
  "Two reward events": [3, 3, false, false, "recorded", 91, 98, ""],
  "Paid 70 days ago, saved again today": [3, 3, false, false, "recorded", 88, 94, ""],
};

try {
  const { owner, other, teammate, waiting, few, refused, l1 } = await seed();
  const page = await website(owner, "/api/tasks/results"), onL1 = await website(l1, "/api/tasks/results");
  const results = new Map([...(page.body?.results || []), ...(onL1.body?.results || [])].map((result) => [result.taskId, result]));

  console.log("Rows of the made-up member");
  for (const title of Object.keys(CASES)) {
    const row = results.get(id(title));
    const seen = row && [row.offeredPft, row.paidPft, row.belowOffer, row.badgeLimit, row.scores, row.evidenceQuality, row.completion, row.whatToFix];
    console.log(`  ${title}: ${row ? `${row.paidPft} ${row.offeredPft ? `of ${row.offeredPft} PFT` : "PFT, no offer"}${row.badgeLimit ? " (badge limit)" : ""}, ${row.scores}, evidence ${row.evidenceQuality}, completion ${row.completion}${row.whatToFix && `, fix: ${cut(row.whatToFix, 41)}`}` : "no result"}`);
    check(title, seen && [...seen.slice(0, 7), WANTED[title][7] ? seen[7].startsWith(WANTED[title][7]) : seen[7] === ""], [...WANTED[title].slice(0, 7), true]);
  }
  const advice = results.get(id("Paid in part"))?.whatToFix || "";
  check("Long advice is cut at 300 characters and marked", [advice.length, advice.endsWith("…")], [301, true]);
  const listed = (await website(owner, "/api/tasks")).body.rewarded.filter((task) => task.statusKey === "rewarded" && !task.legacyReadOnly);
  check("Every rewarded task in the list has a result", [listed.length, listed.filter((task) => !results.has(task.taskId)).length, page.body?.results?.length], [199, 0, 200]);
  check("A pending reward has none", results.has(id("Reward pending")), false);

  const { last7Days, last30Days } = page.body?.summary || {};
  console.log(`Last 7 days: ${JSON.stringify(last7Days)}\nLast 30 days: ${JSON.stringify(last30Days)}`);
  check("7 days", last7Days, { paidTasks: 90, paidPft: 331.5, averageEvidenceQuality: 90, averageCompletion: 94.6, tasksWithoutScores: 3, paidBelowOffer: 5, closedWithoutPay: 2, onOtherWallets: 4 });
  check("30 days", last30Days, { paidTasks: 150, paidPft: 511.5, averageEvidenceQuality: 90.4, averageCompletion: 94.6, tasksWithoutScores: 3, paidBelowOffer: 5, closedWithoutPay: 2, onOtherWallets: 8 });
  check("The other network shows the same totals", { ...onL1.body?.summary?.last7Days, onOtherWallets: 4 }, last7Days);

  // The team's own airdrop code, for the same member and the same 7 days.
  const { rewarded_tasks: packet, reward_totals: totals, lookback } = await buildDailyAirdropTaskRewardPacket({ accountId: owner.accountId, lookbackDays: 7 });
  // The same code again, for the part of those 7 days that is older than its last task.
  const older = Date.parse(packet.at(-1).rewarded_at) - 1;
  const rest = await buildDailyAirdropTaskRewardPacket({ accountId: owner.accountId, now: new Date(older), lookbackDays: (older - Date.parse(lookback.from)) / 86_400_000 });
  const both = [totals, rest.reward_totals], count = both.reduce((sum, part) => sum + part.rewarded_task_count, 0), pft = both.reduce((sum, part) => sum + part.total_reward_paid_pft, 0);
  console.log(`Airdrop code, same 7 days: ${totals.rewarded_task_count} tasks, ${totals.total_reward_paid_pft} PFT. Differences from the page:`);
  console.log(`  ${rest.reward_totals.rewarded_task_count} older tasks, ${rest.reward_totals.total_reward_paid_pft} PFT: the airdrop stops at the newest 80, the page counts all`);
  const REASONS = {
    [id("Paid without scores")]: "no score was recorded: the airdrop reads 0, the page leaves it out",
    [id("Paid without an event")]: "no reward event: the airdrop reads 0, the page leaves it out",
    [id("Decided by a board")]: "a board decided, 100 is a fixed value: the airdrop reads 100, the page leaves it out",
  };
  const differing = [];
  for (const task of [...packet, ...rest.rewarded_tasks]) {
    const row = results.get(task.task_id);
    check(`${task.task_id}: same offer and pay`, row && [row.offeredPft, row.paidPft], [task.reward_offer_pft, task.reward_paid_pft]);
    if (!row || (row.evidenceQuality === task.evidence_quality && row.completion === task.completion_score)) continue;
    differing.push(task.task_id);
    console.log(`  ${task.title}: ${REASONS[task.task_id] || `NO REASON, ${task.evidence_quality} and ${task.completion_score} in the airdrop`}`);
  }
  check("Every other difference is one of the three known ones", differing.sort(), Object.keys(REASONS).sort());
  const unpaid = [...packet, ...rest.rewarded_tasks].filter((task) => [id("Closed without pay"), id("Refused by a board")].includes(task.task_id)).length;
  console.log(`  Closed without pay: ${unpaid} in the airdrop's list, ${last7Days?.closedWithoutPay ?? "not"} counted apart on the page`);
  check("Tasks closed without pay are not in the airdrop's list", unpaid, 0);
  const scored = [...packet, ...rest.rewarded_tasks].filter((task) => !REASONS[task.task_id]);
  const airdrop = { paidTasks: count, paidPft: pft, averageEvidenceQuality: mean(scored.map((task) => task.evidence_quality)), averageCompletion: mean(scored.map((task) => task.completion_score)) };
  console.log(`  the airdrop's own tasks, with these differences explained: ${JSON.stringify(airdrop)}`);
  check("With these explained, the airdrop's tasks give the page's totals", { ...last7Days, ...airdrop }, last7Days);

  const short = await agent(owner, "tasknode_rewards", { limit: 2 }), many = await agent(owner, "tasknode_rewards", { limit: 50 });
  console.log(`Agent, tasknode_rewards with limit 2 (times shown as TIME):\n  ${short.text.replaceAll(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "TIME")}`);
  // The limit counts paid tasks, and each has a result. Unpaid and pending ones on the way are listed too and do not count.
  const hasResult = (task) => [task.offeredPft, task.paidPft].every(Number.isFinite);
  const counted = ({ body: { rewards } }) => {
    const paid = rewards.filter((task) => task.status === "rewarded" && task.pft > 0), closed = rewards.filter((task) => task.status === "rewarded" && task.pft === 0);
    return [paid.length, paid.filter(hasResult).length, closed.filter(hasResult).length, rewards.filter((task) => task.status === "reward_decided" && !hasResult(task)).length, rewards.length];
  };
  for (const [name, answer, wanted] of [
    ["Agent, limit 50", many, [50, 50, 2, 1, 53]],
    ["Agent, limit 2", short, [2, 2, 1, 1, 4]],
    ["Member with 59 paid, 1 unpaid and 4 pending, limit 50", await agent(waiting, "tasknode_rewards", { limit: 50 }), [50, 50, 1, 4, 55]],
    ["Member with 5 paid and 2 pending, limit 50", await agent(few, "tasknode_rewards", { limit: 50 }), [5, 5, 0, 2, 7]],
    ["The same member, limit 2.5", await agent(few, "tasknode_rewards", { limit: 2.5 }), [2, 2, 0, 1, 3]],
    ["Member with 12 unpaid before 5 paid, limit 4", await agent(refused, "tasknode_rewards", { limit: 4 }), [4, 4, 4, 0, 8]],
  ]) {
    const [paid, whole, closed, pending, rows] = counted(answer);
    console.log(`${name}: ${paid} paid tasks, ${whole} with a result; also ${closed} unpaid, ${pending} pending; ${rows} rows`);
    check(`${name}: paid, with a result, unpaid, pending, rows`, [paid, whole, closed, pending, rows], wanted);
  }
  const newest = (page.body?.results || []).filter((result) => result.paidPft > 0).slice(0, 50).map((result) => result.taskId);
  check("The 50 are the newest 50 paid tasks of the page", many.body.rewards.filter((task) => task.paidPft > 0).map((task) => task.taskId), newest);
  check("The answer ends when the limit is reached", [many, short].map(({ body }) => body.rewards.at(-1).paidPft > 0), [true, true]);
  check("The agent's totals are the page's", many.body.summary, page.body?.summary);
  for (const task of many.body.rewards) {
    const row = results.get(task.taskId);
    check(`${task.taskId}: the agent gets the page's fields`, RESULT.map((key) => task[key] ?? null), RESULT.map((key) => (row?.[key] === "" ? null : row?.[key] ?? null)));
    if (row) check(`${task.taskId}: pft stays the amount paid`, task.pft, row.paidPft);
  }

  const mine = await website(other, "/api/tasks/results"), theirs = await agent(other, "tasknode_rewards", { limit: 50 });
  const borrowed = await website({ ...other, wallet: owner.wallet }, "/api/tasks/results"), nobody = await website({ wallet: owner.wallet }, "/api/tasks/results");
  console.log(`Another member: ${mine.body?.results?.length ?? 0} result on the page, ${theirs.body.rewards.length} for the agent, ${borrowed.body?.results?.length ?? 0} with the first member's wallet. Signed out: ${nobody.status}`);
  check("Another member gets only their own", [mine.body?.results?.map((row) => row.taskId), theirs.body.rewards.map((task) => task.taskId), mine.body?.summary?.last30Days?.paidTasks], [["task_results_other"], ["task_results_other"], 1]);
  check("Another account with the first member's wallet gets nothing", borrowed.body?.results, []);
  check("Signed out", nobody.status, 401);

  const shared = async (path) => {
    const res = { text: "", writeHead() {}, setHeader() {}, end(chunk = "") { this.text += chunk; } };
    await handleCollaborationRoute({ json, readJson: async () => ({}), req: { method: "GET" }, res, session: { accountId: teammate.accountId }, url: new URL(path, "http://127.0.0.1") });
    return res.text;
  };
  const surfaces = {
    "the list a teammate sees": await shared(`/api/team/${owner.accountId}/tasks`),
    "the member's regular list": JSON.stringify(await website(owner, "/api/tasks")),
    "the chat's task context": JSON.stringify(await taskContextForAccount(owner.accountId)),
    "the public list of paid tasks": JSON.stringify(await getDirectoryRewardedTasksDocument({ taskKind: "personal", limit: 500, identityProvider: [{ accountId: owner.accountId, walletAddress: owner.wallet }] })),
    "what the public profile is written from": JSON.stringify(await buildPublicProfileSnapshotInput({ accountId: owner.accountId })),
  };
  for (const [name, text] of Object.entries(surfaces)) {
    const has = [text.includes("Paid in part"), [...RESULT, "averageEvidenceQuality"].some((key) => text.includes(`"${key}":`))];
    console.log(`  ${name}: shows the task ${has[0]}, has a field of the results ${has[1]}`);
    check(`${name} shows the task and nothing new`, has, [true, false]);
  }
  // For a byte comparison with another version of the code on the same seeds. Two values change with every run.
  const steady = JSON.stringify(surfaces, null, 1).replaceAll(/(nettaskprofilejob_)[\w-]+|((?:generatedAt|computed_at)\\":\\")[^\\]+/g, "$1$2");
  if (process.env.REWARDED_RESULTS_SURFACES) await writeFile(process.env.REWARDED_RESULTS_SURFACES, steady);

  // Two rewards through the app's own writers, from the offer to the reward.
  for (const [taskId, pay, decision] of [["task_results_written_cut", "4.00", "partial_reward"], ["task_results_written_none", "0", "reject"]]) {
    const who = { accountId: teammate.accountId, walletAddress: teammate.wallet };
    const row = async () => (await query("SELECT * FROM task_projections WHERE task_id=$1", [taskId])).rows[0];
    await applyOffchainTaskOffer({ ...who, offerPayload: { schema: "pf.task.offer.v1", task_id: taskId, request_id: `req_${taskId}`, title: taskId, task_kind: "personal", subject_wallet: teammate.wallet, reward_offer: { amount_estimate_pft: 5 } } });
    for (const transition of ["accepted", "submitted", "verification_response_submitted"]) await applyOffchainTaskTransition({ ...who, task: await row(), transition, payload: {}, metadata: {} });
    const score = normalizeRewardScore({ decision, reward_pft: pay, completion: 70, evidence_quality: 60, reason: "Made-up reason.", user_feedback: "Made-up advice." }, 5);
    const { payload } = buildRewardOutcomePayload({ row: await row(), score, scoringMetadata: { provider: "made-up model" } });
    await directWriteReviewTransition({ row: await row(), transition: "rewarded", payload, sourceTxHash: `TX_${taskId}`, sourceCid: `cid_${taskId}`, metadata: { reward_pft: score.reward_pft } });
  }
  const written = (await website(teammate, "/api/tasks/results")).body?.results?.map((row) => [row.taskId, row.offeredPft, row.paidPft, row.evidenceQuality, row.completion, row.whatToFix]).sort();
  check("Rewards written by the app read the same way", written, [["task_results_written_cut", 5, 4, 60, 70, "Made-up advice."], ["task_results_written_none", 5, 0, 60, 70, "Made-up advice."]]);
  const fields = async (taskId) => (await query("SELECT payload_json FROM task_events WHERE task_id=$1 AND event_type='pf.reward.v1' LIMIT 1", [taskId])).rows.map((row) => Object.keys(row.payload_json).filter((key) => !["cid", "tx_hash"].includes(key)).sort().join());
  const [seeded] = await fields(id("Paid in part")), [real] = await fields("task_results_written_cut");
  check("The made-up rewards have no field the app does not write", seeded.split(",").filter((key) => !real.split(",").includes(key)), []);

  // One event that holds no object must not take the other rows away.
  for (const value of ["null", '"text"', "[]", "7"]) {
    await query("UPDATE task_events SET payload_json=$2::jsonb WHERE task_id=$1", [id("Evidence of 85"), value]);
    const { status, body } = await website(owner, "/api/tasks/results");
    const row = body?.results?.find((result) => result.taskId === id("Evidence of 85"));
    check(`With ${value} as one payload the rest still arrives`, [status, body?.results?.length, row?.scores, row?.paidPft, body?.summary?.last7Days.tasksWithoutScores], [200, 200, "not_recorded", 3, 4]);
  }

  await query("ALTER TABLE task_events RENAME TO task_events_away");
  const { warn } = console, logged = [];
  console.warn = (event) => logged.push(event);
  const without = await agent(owner, "tasknode_rewards", { limit: 50 }).finally(() => { console.warn = warn; return query("ALTER TABLE task_events_away RENAME TO task_events"); });
  check("If the results cannot be read, the agent still gets its list and is told", [without.body.rewards.length, without.body.summary ?? null, without.body.notice, logged], [53, null, "Scores and totals could not be loaded. Try again.", ["rewarded_results_read_failed"]]);

  console.log(failures.length ? `${failures.length} wrong:\n- ${failures.join("\n- ").slice(0, 6000)}` : "rewarded results ok: rows, totals and the agent agree, and nobody else gets them");
  assert.equal(failures.length, 0, "the member must see what each paid task was offered, paid and scored");
} finally {
  await closePool();
}
