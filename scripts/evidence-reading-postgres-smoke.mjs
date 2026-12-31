// What the AI reviewer is told about each piece of evidence, and what the member sees of it, from the submission to the
// reward, through the real review code on a real Postgres database. Web pages, the model and the payment are stand-ins.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { acceptedTask, askQuestion, decideReward, failNextModelCall, LINKS, payments, removeAll, run, warnings, writeQuestion } from "./evidence-reading-fixture.mjs";
import { migrateDatabase } from "../server/db/migrate.js";
import { closePool, query } from "../server/db/pool.js";
import { getDirectoryRewardedTasksDocument } from "../server/repositories/directory-rewarded-tasks.js";
import { buildPublicProfileSnapshotInput } from "../server/repositories/profile-public.js";
import { getTaskDetail, getTerminalTaskProjectionDetail, importTaskReplayReceipt } from "../server/repositories/tasks.js";
import { mcpTools } from "../server/tasknode-mcp.js";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
process.env.TASKNODE_DATABASE_ENABLED = "true";
await migrateDatabase();

const failures = [];
const check = (name, actual, wanted) => {
  try { assert.deepEqual(actual, wanted); } catch { failures.push(`${name}: ${JSON.stringify(actual)}, should be ${JSON.stringify(wanted)}`); }
};
const plain = (value) => JSON.parse(JSON.stringify(value ?? null));
const digest = (text) => createHash("sha256").update(text).digest("hex").slice(0, 16);
const agentView = (detail) => plain(mcpTools.find((tool) => tool.name === "tasknode_get_task").shape(detail));

// What must be true of each link at the reward: the reviewer's label, what it is told beyond that, the text it gets,
// and the member's list (state, characters read, characters in all).
const EXPECTED = {
  "direct link": ["verified", "", "12 tests passed", ["opened", 15, 15]],
  redirect: ["verified", "", "12 tests passed", ["opened", 15, 15]],
  gist: ["verified", "", "GIST MANIFEST", ["opened", 15, 15]],
  "long page": ["verified", "Only 6,000 of 41,000 characters are in the excerpt.", "proof proof", ["cut", 6000, 41000]],
  "long file": ["verified", "Only 6,000 of 40,000 characters are in the excerpt.", "proof proof", ["cut", 6000, 40000]],
  "long pull request": ["verified", "Only 2,000 of 5,000 characters of its description are in the excerpt.", "GitHub pull request", ["cut", 2000, 5000]],
  "missing link": ["unverified", "", "Not Found", ["failed"]],
  "server error the second time": ["verified", "answered with a server error (503), so this is the first reading.", "12 tests passed", ["opened", 15, 15]],
  "time-out the second time": ["verified", "did not answer in time, so this is the first reading.", "12 tests passed", ["opened", 15, 15]],
  "rate limit the second time": ["verified", "was over its rate limit, so this is the first reading.", "12 tests passed", ["opened", 15, 15]],
  "gone the second time": ["unverified", "", "Not Found", ["failed"]],
  "refused the second time": ["unverified", "", "Forbidden", ["failed"]],
  "gist deleted while GitHub's API is over its limit": ["unverified", "", "{\"message\":\"API rate limit", ["failed"]],
  "gist read without GitHub's API": ["verified", "Only the gist's first file was read", "proof proof", ["cut", 6000, 7000]],
  "gist while GitHub does not answer": ["verified", "did not answer in time, so this is the first reading.", "GIST MANIFEST", ["opened", 15, 15]],
  "gist that GitHub shortened": ["verified", "of at least 50,000 characters are in the excerpt.", "GIST MANIFEST", null],
  "GitHub API record refused the second time": ["unverified", "", "Forbidden", ["failed"]],
  "GitHub API record over the limit the second time": ["verified", "was over its rate limit, so this is the first reading.", "12 tests passed", ["opened", 15, 15]],
  "address that cannot be reached": ["unverified", "", undefined, ["failed"]],
  "gist with one long file": ["verified", "characters are in the excerpt.", "GIST MANIFEST", null],
  "pull request with forty long check names": ["verified", "of its description are in the excerpt.", "GitHub pull request", null],
  "page with a NUL and an emoji at the cut": ["verified", "Only 6,000 of 6,019 characters are in the excerpt.", "", ["cut", 6000, 6019]],
  "empty page": ["verified", "", "", ["opened", 0, 0]],
  "address inside Task Node's network": ["unverified", "", undefined, ["failed"]],
  "long page with a server error the second time": ["verified", "Only 6,000 of 41,000 characters are in the excerpt.", "proof proof", ["cut", 6000, 41000]],
};
// The member's note word for word, where a raw error or an address of Task Node's network must not show, or a fact could go missing.
const NOTES = {
  "address that cannot be reached": "The address could not be reached.",
  "address inside Task Node's network": "Task Node did not open this address. It is not a public web address, or it was not found.",
  "gist read without GitHub's API": "The reviewer got 6,000 of 7,000 characters. Only the gist's first file was read, because GitHub's API did not give the whole gist.",
  "long page with a server error the second time": "The reviewer got 6,000 of 41,000 characters. For the reward the address answered with a server error (503), so the first reading was used.",
};
const names = Object.keys(LINKS);
const pairs = names.reduce((all, name, index) => (index % 2 ? all.at(-1).push(name) : all.push([name]), all), []);
const PAYMENT_FIELDS = "actor_wallet,allocation_wallet,authority_wallet,carrier_amount_drops,chain,created_at,economic_reward_pft,event_id,generation,protocol,recipient_wallet_address,reward_decision,reward_forensics,reward_history_schema,reward_pft,reward_score,reward_summary,reward_tier,schema,subject_wallet,task_history,task_id,transaction_amount_drops,transition_signatures";

const cut = (text, size) => (text.length > size ? `${text.slice(0, size)}...` : text);
let example;
try {
  console.log("What the reviewer is told about each link when it decides the reward, and what the member sees");
  for (const [index, pair] of pairs.entries()) {
    const task = await acceptedTask(`pair${index}`);
    await askQuestion(task, pair);
    const asked = await getTerminalTaskProjectionDetail(task), askedOnPage = await getTaskDetail(task);
    const { input } = await decideReward(task, pair);
    const paid = await getTerminalTaskProjectionDetail(task), paidOnPage = await getTaskDetail(task);
    if (!index) example = task;
    const listOf = (detail, part) => plain(detail[part]?.evidenceReading?.items);
    check(`${pair.join(" and ")}: the lists carry no opened text`, [askedOnPage.currentVerificationRequest, asked.currentVerificationRequest, paid.rewardOutcome].map((part) => Object.keys(part?.evidenceReading || {}).sort().join()), Array(3).fill("items,readAt"));
    check(`${pair.join(" and ")}: a task without an open question has none for agents`, plain(paid.currentVerificationRequest), {});
    for (const [part, onPage, forAgents] of [["currentVerificationRequest", askedOnPage, asked], ["rewardOutcome", paidOnPage, paid]]) {
      check(`${pair.join(" and ")}: page and agents show the same ${part} list`, [listOf(onPage, part), listOf(agentView(forAgents), part)], [listOf(forAgents, part), listOf(forAgents, part)]);
      check(`${pair.join(" and ")}: the ${part} list has every piece once`, listOf(forAgents, part)?.map((item) => `${item.stage} ${item.item}`),
        [1, 2, 3].slice(0, pair.length + 1).map((item) => `submission ${item}`).concat(part === "rewardOutcome" ? ["answer 1"] : []));
    }
    for (const [position, name] of pair.entries()) {
      const link = LINKS[name], mine = [link.url, link.final].filter(Boolean);
      const verdicts = input.evidence_evaluation.artifact_verdicts.filter((verdict) => mine.includes(verdict.url));
      const artifact = input.processed_evidence.initial.artifacts.find((item) => mine.includes(item.url) && item.status !== "provided");
      const seen = listOf(paid, "rewardOutcome")?.[position + 1];
      const [label, told, text, member] = EXPECTED[name];
      const reason = verdicts[0]?.reason || "";
      console.log(`\n${name}\n  reviewer: ${verdicts.map((verdict) => verdict.status).join(" and ") || "nothing"}. ${told ? (reason.split("evidence resolver. ")[1] || reason.split("in the excerpt. ")[1] || "Not told anything more.") : ""}` +
        `\n  text it got: ${JSON.stringify(cut(artifact?.excerpt || "", 40))}\n  member: ${seen ? `${seen.state}. ${seen.note}` : "no list"}`);
      check(`${name}, labels`, verdicts.map((verdict) => verdict.status), [label]);
      check(`${name}, the reviewer is told "${told}"`, reason.includes(told), true);
      if (!told) check(`${name}, nothing more is said`, reason.includes("Only ") || reason.includes("first reading"), false);
      if (text !== undefined) check(`${name}, text`, (artifact?.excerpt || "").startsWith(text), true);
      if (member) check(`${name}, member's list`, seen && [seen.state, seen.charactersRead, seen.charactersTotal].filter((value) => value !== undefined), member);
      check(`${name}, the list shows the address as typed`, seen?.address, link.url);
      if (NOTES[name]) check(`${name}, the member's note`, seen?.note, NOTES[name]);
      if (name === "long page with a server error the second time") {
        const [first, second] = [asked.currentVerificationRequest.evidenceReading, paid.rewardOutcome.evidenceReading].map((reading) => reading?.readAt);
        check(`${name}, the reviewer is told of the cut and of both readings`, reason, "Public URL content was fetched through the SSRF-safe evidence resolver. " +
          `Only 6,000 of 41,000 characters are in the excerpt. It was read at ${first}. Opened again at ${second}, it answered with a server error (503), so this is the first reading.`);
        check(`${name}, the text is the first reading's`, [artifact?.excerpt.length, artifact?.excerpt.includes("503")], [6000, false]);
        check(`${name}, the list beside the question`, plain(asked.currentVerificationRequest.evidenceReading?.items[position + 1]),
          { stage: "submission", item: position + 2, type: "url", address: link.url, state: "cut", charactersRead: 6000, charactersTotal: 41000, note: "The reviewer got 6,000 of 41,000 characters." });
        console.log(`  the reviewer's note in full: ${reason}\n  the member's row beside the result: ${JSON.stringify(seen)}`);
      }
      if (name === "gist with one long file") {
        const included = Number((artifact?.excerpt || "").split("included_chars=")[1]?.split("\n")[0]);
        check(`${name}, its mark survives and the numbers agree`, [artifact?.excerpt.endsWith(`[truncated omitted_chars=${50_000 - included}]`), artifact?.excerpt.length <= 30_000, seen?.charactersRead, seen?.charactersTotal], [true, true, included, 50_000]);
      }
      if (name === "pull request with forty long check names") {
        const got = (artifact?.excerpt || "").split("written by the author:\n")[1]?.length;
        check(`${name}, the number read is what is really there`, [seen?.charactersRead, seen?.charactersTotal, got < 2000], [got, 3000, true]);
      }
    }
    if (pair.includes("gist")) console.log(`\n  note for the reviewer, a summary, a gist and a long page, and an answer in words: ${input.evidence_evaluation.summary}`);
  }

  console.log("\nWhat stays as it was");
  check("The payment record has the same fields", Object.keys(payments[0]).sort().join(), PAYMENT_FIELDS);
  check("No list in the payment record", payments.some((payment) => JSON.stringify(payment).includes("evidenceReading") || JSON.stringify(payment).includes("evidence_reading")), false);
  const events = (await query("SELECT payload_json::text AS text FROM task_events WHERE account_id=$1", [example.accountId])).rows;
  check("No list in the task's events", events.some(({ text }) => text.includes("evidence_reading") || text.includes("evidenceReading")), false);

  const other = await getTerminalTaskProjectionDetail({ ...example, accountId: "acct_other" });
  const publicViews = {
    "public list of paid tasks": JSON.stringify(await getDirectoryRewardedTasksDocument({ taskKind: "personal", limit: 500, identityProvider: [{ accountId: example.accountId, walletAddress: example.walletAddress }] })),
    "public profile": JSON.stringify(await buildPublicProfileSnapshotInput({ accountId: example.accountId })),
  };
  console.log(`  another account asks for the task: ${JSON.stringify(other)}`);
  check("Another account gets nothing", other, null);
  for (const [name, text] of Object.entries(publicViews)) {
    const shows = [text.includes("Report the test result"), ["evidenceReading", "evidence_reading", ...names.map((link) => LINKS[link].url)].some((part) => text.includes(part))];
    console.log(`  ${name}: shows the task ${shows[0]}, shows a list or an address ${shows[1]}`);
    check(`The ${name} shows the task, and no list or address`, shows, [true, false]);
  }

  const stored = async (task, worker) => (await query("SELECT metadata_json->'evidence_reading' AS reading FROM task_review_publications WHERE task_id=$1 AND worker_name=$2", [task.taskId, worker])).rows[0]?.reading;
  const list = plain((await getTerminalTaskProjectionDetail(example)).rewardOutcome.evidenceReading);
  check("The opened text is dropped after the reward, the list stays", ["opened" in ((await stored(example, "verification_request")) || {}), Boolean(list?.items.length)], [false, true]);
  await importTaskReplayReceipt({
    run_id: `replay_${run}`, task_id: example.taskId, fixture: { account_id: example.accountId, request_id: `req_replay_${run}` }, wallets: [{ role: "user", address: example.walletAddress }],
    generated_task: { title: "Report the test result", task_kind: "personal" }, hydrated_events: [{ schema: "pf.reward.v1", task_id: example.taskId, tx_hash: `TX1${run}`, cid: `cid1${run}`, payload: payments[0] }],
    projection: { [example.taskId]: { status: "rewarded", title: "Report the test result", events: [{}] } },
  }, { source: "evidence_reading_smoke", sourceRef: "evidence-reading-postgres-smoke" });
  check("A replay from the chain keeps the list", plain((await getTerminalTaskProjectionDetail(example)).rewardOutcome?.evidenceReading), list);
  await query("UPDATE task_review_publications SET metadata_json = metadata_json - 'evidence_reading' WHERE task_id=$1", [example.taskId]);
  check("A review from before says so with an empty value", (await getTerminalTaskProjectionDetail(example)).rewardOutcome.evidenceReading, null);

  const network = await acceptedTask("network", "network");
  await askQuestion(network, ["direct link"]);
  check("A network task keeps no list", [(await stored(network, "verification_request")) ?? null, "evidenceReading" in (await getTerminalTaskProjectionDetail(network)).currentVerificationRequest], [null, false]);

  const retried = await acceptedTask("retried");
  failNextModelCall();
  await assert.rejects(askQuestion(retried, ["direct link"]));
  await writeQuestion(retried, ["direct link"]);
  check("A failed model call and a retry leave one good list", (await getTerminalTaskProjectionDetail(retried)).currentVerificationRequest.evidenceReading?.items.map((item) => item.state), ["claimed", "opened"]);

  const linked = await acceptedTask("linked");
  await askQuestion(linked, ["direct link"]);
  const answered = (await decideReward(linked, ["direct link"], ["redirect", "missing link"])).input.evidence_evaluation;
  check("Links in the answer count once each", answered.counts, { verified: 2, self_attested: 2, unverified: 1 });
  check("Links in the answer are in the list", (await getTerminalTaskProjectionDetail(linked)).rewardOutcome.evidenceReading?.items.map((item) => `${item.stage} ${item.item} ${item.state}`),
    ["submission 1 claimed", "submission 2 opened", "answer 1 claimed", "answer 2 opened", "answer 3 failed"]);

  check("Nothing failed to save", warnings, []);
  const unsaved = await acceptedTask("unsaved"), paidBefore = payments.length;
  await query(`ALTER TABLE task_review_publications ADD CONSTRAINT evidence_reading_refused CHECK (task_id <> '${unsaved.taskId}' OR NOT metadata_json ? 'evidence_reading') NOT VALID`);
  await askQuestion(unsaved, ["direct link"]);
  await decideReward(unsaved, ["direct link"]);
  await query("ALTER TABLE task_review_publications DROP CONSTRAINT evidence_reading_refused");
  check("A list that cannot be saved stops neither the question nor the payment", [payments.length - paidBefore, plain((await getTerminalTaskProjectionDetail(unsaved)).rewardOutcome.evidenceReading), warnings.splice(0).map(([event]) => event)],
    [1, null, ["task_evidence_reading_not_saved", "task_evidence_reading_not_saved"]]);

  const swapped = await acceptedTask("swapped");
  await askQuestion(swapped, ["server error the second time"]);
  await query("UPDATE task_review_publications SET metadata_json = jsonb_set(metadata_json, '{evidence_reading,submission}', '\"another\"') WHERE task_id=$1 AND metadata_json ? 'evidence_reading'", [swapped.taskId]);
  const { input, system } = await decideReward(swapped, ["server error the second time"]);
  check("The first reading of another submission is never used", input.evidence_evaluation.counts, { verified: 0, self_attested: 2, unverified: 1 });
  console.log(`  reward prompt sha256: ${digest(system)}...`);
  check("Nothing failed to save", warnings, []);

  console.log(`\n${failures.length ? `${failures.length} wrong:\n- ${failures.join("\n- ").slice(0, 12_000)}` : "evidence reading ok: every link is told and shown as it was read"}`);
  assert.equal(failures.length, 0, "the reviewer and the member must be told how each link was read");
} finally {
  await removeAll();
  await closePool();
}
