// Ask the real agent tool about a commit link sent as git_commit, and save its answer.
//   node agent-sample.mjs OUT_FILE
// It runs the repo's own agent-route test (server/l1/cli-mcp-l1-parity.test.mjs), with one more call added to a copy.
import { execFileSync } from 'node:child_process'; import { readFileSync, rmSync, writeFileSync } from 'node:fs'; import { resolve } from 'node:path';
const out = resolve(process.argv[2]), copy = 'server/l1/agent-sample.test.mjs', source = readFileSync('server/l1/cli-mcp-l1-parity.test.mjs', 'utf8');
const after = '    assert.equal(storedTasks.get(l1TaskId).status, "accepted", "checking evidence leaves the task as it was");\n';
if (source.split(after).length !== 2) throw new Error('the test this builds on has changed');
const call = `
    const question = { name: "tasknode_check_evidence", arguments: { taskId: l1TaskId, summary: "Report", evidence: [{ type: "git_commit", value: "https://github.com/postfiatorg/tasknode/commit/ef3f704bb6ad240adb9949bdcb0deae1ea446a52" }] } };
    const listed = (await invokeMcp({ token: l1User.token, method: "tools/list", terminalDeps })).json.result.tools.find((tool) => tool.name === question.name);
    assert.ok(listed.inputSchema.properties.evidence.items.properties.type.enum.includes("git_commit"));
    const answered = await invokeMcp({ token: l1User.token, method: "tools/call", params: question, terminalDeps });
    assert.equal(answered.json.result.isError, false);
    const answer = JSON.parse(answered.json.result.content[0].text);
    assert.deepEqual(answer.items.map((item) => [item.type, item.outcome]), [["text", "statement"], ["git_commit", "not_opened"]]);
    (await import("node:fs")).writeFileSync(${JSON.stringify(out)}, JSON.stringify({ request: question, response: { taskId: answer.taskId, items: answer.items } }, null, 1) + "\\n");
`;
writeFileSync(copy, source.replace(after, after + call));
try { execFileSync(process.execPath, ['--test', copy], { stdio: ['ignore', 'ignore', 'inherit'] }); } finally { rmSync(copy); }
console.log(readFileSync(out, 'utf8'));
