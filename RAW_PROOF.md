# Agents read a paid task's scores: proof written by the public CI run

Run: https://github.com/kwandoletcher/tasknode/actions/runs/51828421139 (attempt 1)
PR head: db3f339426837dd82c7cab999138209e4922f204
Tested commit: 5553e97703685165b90e5b2aa7948bc12c28ba0a, whose only parent is the PR head. It adds 3 files, all under `.github/`.
Git's hashes match in both: `src` 45724b80f88dd5fa, `server` 1409d3c3f80d61d4, `scripts` f0d23d383330eddf.
Upstream main used as "before": ef3f704bb6ad240adb9949bdcb0deae1ea446a52

This file was committed by GitHub's own bot from that run, so it opens without signing in.

## The same database test on both

`scripts/agent-reward-outcome-postgres-smoke.mjs`, on Postgres. It stores a paid task, an unpaid one and another account's paid task, then compares what an agent gets with what the website shows.

Unmodified main fails:
```
AssertionError [ERR_ASSERTION]: an agent gets the website's reward outcome for its paid task
  actual: null,
  expected: {
    reason: 'The run was not opened.',
    completion: 90,
    evidenceQuality: 82,
```
With the change:
```
paid task, website: completion 90, evidence 82, 4.5 PFT
paid task, agent: completion 90, evidence 82, 4.5 PFT, same outcome
unpaid task, agent: rewardOutcome null
another account's paid task, agent: not found
tasknode_rewards: {"status":"paid","decision":"partial_reward","completion":90,"evidenceQuality":82,"reason":"The run was not opened."}
reward stored as a pointer, agent: status unavailable, task still returned
with 40,000 other events: index task_events_dedupe_idx, no table scan
agent reward outcome postgres smoke passed
```

## Without a database

```
✔ no rewarded task means no query
✔ many tasks take one query, limited to the account, the wallet and reward events
✔ a failed read or a missing record says unavailable, and never 'no PFT paid'
✔ a real zero reward keeps its scores and reason
✔ a list cuts long text and drops payment details
```

## Files the PR changes

```
M	docs/wiki/surfaces/tasks.md
A	scripts/agent-reward-outcome-postgres-smoke.mjs
M	scripts/smoke-suites.json
A	scripts/task-reward-outcomes.test.mjs
A	server/repositories/task-reward-outcomes.js
M	server/repositories/tasks.js
M	server/tasknode-mcp.js
M	superstructure/tasks-and-rewards/component.toml
```
