// Write RAW_PROOF.md from the logs of the run. Every line is read from a log or from git; a missing one stops the job.
import { execFileSync } from 'node:child_process'; import { readFileSync, writeFileSync } from 'node:fs';
const [logs, out] = process.argv.slice(2), git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim(), read = f => readFileSync(`${logs}/${f}`, 'utf8').replace(/\r/g, '').trim();
const { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA: sha, BASE: base } = process.env, head = git('rev-parse', `${sha}^`);
const need = (ok, what) => { if (!ok) throw new Error(`missing: ${what}`); };
const added = git('diff', '--name-only', head, sha).split('\n'); need(added.every(f => f.startsWith('.github/')), 'CI commit adds only .github files');
const same = ['src', 'server', 'scripts'].map(f => { const [a, b] = [head, sha].map(c => git('rev-parse', `${c}:${f}`)); need(a === b, f); return `\`${f}\` ${a.slice(0, 16)}`; });
const red = read('red.txt').split('\n').filter(l => /^AssertionError|^\s+(actual|expected): |^\s+(completion|evidenceQuality|reason): /.test(l)).map(l => l.trimEnd()); need(red.length >= 4 && red.some(l => /actual: null/.test(l)), 'the failure on main');
const green = read('green.txt'); need(/smoke passed$/.test(green) && green.split('\n').length === 8, 'the passing run');
const unit = [...new Set(read('unit.txt').split('\n').filter(l => /^(✔|✖) /.test(l)).map(l => l.replace(/ \([\d.]+ms\)$/, '')))]; need(unit.length === 5 && unit.every(l => l.startsWith('✔')), '5 passing tests');
const files = git('diff', '--name-status', base, head);
need(!/task-review|payout|reward-score|auth|wallet/.test(files), 'no scoring, payout, sign-in or wallet file');
writeFileSync(out, `# Agents read a paid task's scores: proof written by the public CI run

Run: https://github.com/${repo}/actions/runs/${run} (attempt ${attempt})
PR head: ${head}
Tested commit: ${sha}, whose only parent is the PR head. It adds ${added.length} files, all under \`.github/\`.
Git's hashes match in both: ${same.join(', ')}.
Upstream main used as "before": ${base}

This file was committed by GitHub's own bot from that run, so it opens without signing in.

## The same database test on both

\`scripts/agent-reward-outcome-postgres-smoke.mjs\`, on Postgres. It stores a paid task, an unpaid one and another account's paid task, then compares what an agent gets with what the website shows.

Unmodified main fails:
\`\`\`
${red.join('\n')}
\`\`\`
With the change:
\`\`\`
${green}
\`\`\`

## Without a database

\`\`\`
${unit.join('\n')}
\`\`\`

## Files the PR changes

\`\`\`
${files}
\`\`\`
`);
const size = readFileSync(out, 'utf8').length; need(size < 6000, `under 6,000 characters, got ${size}`); console.log(`RAW_PROOF.md ${size} characters`);
