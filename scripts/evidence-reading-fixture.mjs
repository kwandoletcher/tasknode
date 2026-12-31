// Made-up evidence, web pages and AI model for the two evidence reading checks. Tasks, events and reviews run on a real
// Postgres database through the real review code. Pages, DNS, the model and the payment are stand-ins: a request to any
// address that is not listed here fails, so nothing leaves the machine.
import dns from "node:dns/promises";
import { randomUUID } from "node:crypto";
import { syncBuiltinESMExports } from "node:module";
import { Wallet } from "xrpl";
import { query } from "../server/db/pool.js";
import { applyOffchainTaskOffer, applyOffchainTaskTransition } from "../server/offchain-task-lifecycle.js";
import { processVerificationResponse } from "../server/task-review-reward.js";
import { processSubmittedTask } from "../server/task-review-submission.js";

export const run = randomUUID().slice(0, 8);
Object.assign(process.env, {
  TASKNODE_AUTHORITY_SEED: Wallet.generate().seed, TASKNODE_REWARD_SEED: Wallet.generate().seed, TASKNODE_ENCRYPTION_SEED: Wallet.generate().seed,
  VERCEL_AI_GATEWAY_API_KEY: "made-up", PFTL_RPC_URL: "https://pftl.example/",
});
dns.lookup = async () => [{ address: "93.184.216.34", family: 4 }];
syncBuiltinESMExports();

const reply = (body, status = 200, headers = {}) => new Response(typeof body === "string" ? body : JSON.stringify(body), {
  status, headers: { "content-type": typeof body === "string" ? "text/plain" : "application/json", ...headers },
});
const page = (text) => () => reply(`<!doctype html><title>Report</title><main>${text}</main>`, 200, { "content-type": "text/html" });
const words = (length) => "proof ".repeat(Math.ceil(length / 6)).slice(0, length - 1) + ".";
const busy = () => reply("503 upstream is down", 503);
const gone = () => reply("Not Found", 404);
const overLimit = () => reply({ message: "API rate limit exceeded" }, 403, { "x-ratelimit-remaining": "0" });
// Never answers, so the reader's own time limit ends it.
const noAnswer = ({ signal }) => new Promise((_resolve, reject) => { signal.addEventListener("abort", () => reject(signal.reason)); });
const api = "https://api.github.com";
const gist = (files, extra = {}) => () => reply({ description: "Results", files: Object.fromEntries(Object.entries(files).map(([filename, content]) => [filename, { filename, content }])), ...extra });
const pull = (number, body, checks) => ({
  [`${api}/repos/acme/widget/pulls/${number}`]: () => reply({ title: "Fix the total", body, state: "open", merged: false, user: { login: "ada" }, head: { sha: "b".repeat(40) }, base: { ref: "main", repo: { default_branch: "main" } }, changed_files: 3, additions: 10, deletions: 2, commits: 1 }),
  [`${api}/repos/acme/widget/commits/${"b".repeat(40)}/check-runs`]: () => reply({ total_count: checks.length, check_runs: checks.map((name, index) => ({ id: index + 1, name, status: "completed", conclusion: "success" })) }),
});
const site = "https://evidence.example";
const other = "https://moved.example";

// name: the typed address, what it answers for the question, and what changed by the time of the reward.
export const LINKS = {
  "direct link": { url: `${site}/log.txt`, first: { [`${site}/log.txt`]: () => reply("12 tests passed") } },
  redirect: { url: `${site}/old`, first: { [`${site}/old`]: () => reply("", 302, { location: `${other}/new` }), [`${other}/new`]: page("12 tests passed") }, final: `${other}/new` },
  gist: { url: "https://gist.github.com/ada/a1", first: { [`${api}/gists/a1`]: gist({ "result.md": "12 tests passed" }) }, final: `${api}/gists/a1` },
  "long page": { url: `${site}/long`, first: { [`${site}/long`]: page(words(41_000)) } },
  "long file": { url: `${site}/long.txt`, first: { [`${site}/long.txt`]: () => reply(words(40_000)) } },
  "long pull request": { url: "https://github.com/acme/widget/pull/7", first: pull(7, words(5_000), ["tests"]) },
  "missing link": { url: `${site}/missing`, first: { [`${site}/missing`]: gone } },
  "server error the second time": { url: `${site}/flaky`, first: { [`${site}/flaky`]: () => reply("12 tests passed") }, then: { [`${site}/flaky`]: busy } },
  "time-out the second time": { url: `${site}/slow`, first: { [`${site}/slow`]: () => reply("12 tests passed") }, then: { [`${site}/slow`]: noAnswer } },
  "rate limit the second time": { url: `${site}/limited`, first: { [`${site}/limited`]: () => reply("12 tests passed") }, then: { [`${site}/limited`]: () => reply("Too many requests", 429) } },
  "gone the second time": { url: `${site}/deleted`, first: { [`${site}/deleted`]: () => reply("12 tests passed") }, then: { [`${site}/deleted`]: gone } },
  "refused the second time": { url: `${site}/closed`, first: { [`${site}/closed`]: () => reply("12 tests passed") }, then: { [`${site}/closed`]: () => reply("Forbidden", 403, { "x-ratelimit-remaining": "0" }) } },
  "gist deleted while GitHub's API is over its limit": {
    url: "https://gist.github.com/ada/b2", first: { [`${api}/gists/b2`]: gist({ "result.md": "12 tests passed" }) }, final: `${api}/gists/b2`,
    then: { [`${api}/gists/b2`]: overLimit, "https://gist.githubusercontent.com/ada/b2/raw": gone },
  },
  "gist read without GitHub's API": {
    url: "https://gist.github.com/ada/c3", first: { [`${api}/gists/c3`]: overLimit, "https://gist.githubusercontent.com/ada/c3/raw": () => reply(words(7_000)) },
    final: "https://gist.githubusercontent.com/ada/c3/raw",
  },
  "gist while GitHub does not answer": {
    url: "https://gist.github.com/ada/e5", first: { [`${api}/gists/e5`]: gist({ "result.md": "12 tests passed" }) }, final: `${api}/gists/e5`,
    then: { [`${api}/gists/e5`]: noAnswer, "https://gist.githubusercontent.com/ada/e5/raw": busy },
  },
  "gist that GitHub shortened": { url: "https://gist.github.com/ada/f6", first: { [`${api}/gists/f6`]: gist({ "log.txt": words(50_000) }, { truncated: true }) }, final: `${api}/gists/f6` },
  "GitHub API record refused the second time": {
    url: `${api}/repos/acme/widget/actions/runs/1/jobs`, first: { [`${api}/repos/acme/widget/actions/runs/1/jobs`]: () => reply("12 tests passed") },
    then: { [`${api}/repos/acme/widget/actions/runs/1/jobs`]: () => reply("Forbidden", 403, { "x-ratelimit-remaining": "12" }) },
  },
  "GitHub API record over the limit the second time": {
    url: `${api}/repos/acme/widget/actions/runs/2/jobs`, first: { [`${api}/repos/acme/widget/actions/runs/2/jobs`]: () => reply("12 tests passed") },
    then: { [`${api}/repos/acme/widget/actions/runs/2/jobs`]: overLimit },
  },
  "address that cannot be reached": { url: `${site}/down`, first: { [`${site}/down`]: () => { throw new Error("connect ECONNREFUSED 10.1.2.3:8080"); } } },
  "gist with one long file": { url: "https://gist.github.com/ada/d4", first: { [`${api}/gists/d4`]: gist({ "log.txt": words(50_000) }) }, final: `${api}/gists/d4` },
  "pull request with forty long check names": { url: "https://github.com/acme/widget/pull/8", first: pull(8, words(3_000), Array.from({ length: 40 }, (_, index) => `check ${index} ${"on every platform ".repeat(5)}`)) },
  "page with a NUL and an emoji at the cut": { url: `${site}/odd`, first: { [`${site}/odd`]: () => reply(`\u0000${"x".repeat(5_998)}${"\u{1F600}".repeat(10)}`) } },
  "empty page": { url: `${site}/empty`, first: { [`${site}/empty`]: page("") } },
  "address inside Task Node's network": { url: "http://169.254.169.254/latest", first: {} },
  "long page with a server error the second time": { url: `${site}/long-flaky`, first: { [`${site}/long-flaky`]: page(words(41_000)) }, then: { [`${site}/long-flaky`]: busy } },
};

const answers = {
  task_verification_request: { assessment: "legitimate", verification_ask: "Which command did you run?", verification_type: "text", reason: "The report does not name it." },
  task_reward_score: { decision: "reward", reward_pft: "3.00", completion: 95, evidence_quality: 90, reason: "The proof matches.", user_feedback: "Good." },
};
let routes = {}, failModel = 0;
export const modelCalls = [];
export const failNextModelCall = () => { failModel += 1; };
globalThis.fetch = async (target, options = {}) => {
  const url = String(target);
  if (url.startsWith("https://pftl.example")) return reply({ result: {} });
  if (url.endsWith("/chat/completions")) {
    if (failModel) { failModel -= 1; return reply({ error: { message: "made-up outage" } }, 400); }
    const body = JSON.parse(options.body), [system, user] = body.messages.map((message) => message.content);
    const name = body.response_format.json_schema.name;
    modelCalls.push({ name, system, input: JSON.parse(user.slice(user.indexOf("{"))) });
    return reply({ id: "made-up", model: body.model, choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(answers[name]) } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
  }
  const route = routes[url.split("?")[0]];
  if (!route) throw new Error(`no stand-in for ${url}`);
  return route(options);
};

const quiet = { info() {}, warn(...message) { warnings.push(message); }, error() {} };
export const warnings = [];
const rowOf = async (taskId) => (await query("SELECT * FROM task_projections WHERE task_id=$1", [taskId])).rows[0];

export async function acceptedTask(label, kind = "personal") {
  const taskId = `task_reading_${label}_${run}`, accountId = `acct_reading_${run}`, walletAddress = wallet;
  await applyOffchainTaskOffer({ accountId, walletAddress, offerPayload: {
    schema: "pf.task.offer.v1", task_id: taskId, request_id: `req_${label}_${run}`, title: "Report the test result", task_kind: kind,
    subject_wallet: walletAddress, reward_offer: { amount_estimate_pft: 3 },
  } });
  await applyOffchainTaskTransition({ accountId, walletAddress, task: await rowOf(taskId), transition: "accepted", payload: {}, metadata: {} });
  return { taskId, accountId, walletAddress };
}
export const wallet = Wallet.generate().classicAddress;

const hand = async (task, transition, evidence_items) => applyOffchainTaskTransition({
  accountId: task.accountId, walletAddress: task.walletAddress, task: await rowOf(task.taskId), transition, payload: { evidence_items }, metadata: {},
});
const routesOf = (names, late) => Object.assign({}, ...names.map((name) => ({ ...LINKS[name].first, ...(late ? LINKS[name].then : {}) })));

// The member hands in a summary and up to two links, and the reviewer writes its question.
export async function askQuestion(task, names) {
  await hand(task, "submitted", [{ artifact_type: "text", value: "All 12 tests pass." }, ...names.map((name) => ({ artifact_type: "url", value: LINKS[name].url }))]);
  return writeQuestion(task, names);
}
export async function writeQuestion(task, names) {
  routes = routesOf(names, false);
  await processSubmittedTask(await rowOf(task.taskId), { logger: quiet });
  return modelCalls.at(-1);
}

// The member answers in words, and the reviewer decides the reward. The payment is a stand-in that keeps what it was given.
export const payments = [];
export async function decideReward(task, names, answered = []) {
  await hand(task, "verification_response_submitted", [{ artifact_type: "text", value: "npm test" }, ...answered.map((name) => ({ artifact_type: "url", value: LINKS[name].url }))]);
  routes = { ...routesOf(answered, false), ...routesOf(names, true) };
  await processVerificationResponse(await rowOf(task.taskId), {
    logger: quiet,
    deps: {
      syncTaskWalletsFn: async () => {},
      publishAuthorityPointerFn: async ({ payload }) => { payments.push(payload); return { txHash: `TX${payments.length}${run}`, cid: `cid${payments.length}${run}` }; },
    },
  });
  return modelCalls.at(-1);
}

export async function removeAll() {
  for (const table of ["task_events", "task_review_publications", "task_projections"]) await query(`DELETE FROM ${table} WHERE task_id LIKE $1`, [`task\\_reading\\_%\\_${run}`]);
}
