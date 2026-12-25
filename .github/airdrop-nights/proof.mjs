// Write RAW_PROOF.md from the logs of the run. Every line is read from a log or from git; a missing one stops the job.
import { execFileSync } from 'node:child_process'; import { readFileSync, writeFileSync } from 'node:fs';
const [logs, out] = process.argv.slice(2), git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim(), read = f => readFileSync(`${logs}/${f}`, 'utf8').replace(/\r/g, '').trim();
const { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA: sha, BASE: base } = process.env, head = git('rev-parse', `${sha}^`);
const need = (ok, what) => { if (!ok) throw new Error(`missing: ${what}`); };
const added = git('diff', '--name-only', head, sha).split('\n'); need(added.every(f => f.startsWith('.github/')), 'CI commit adds only .github files');
const same = ['src', 'server', 'scripts'].map(f => { const [a, b] = [head, sha].map(c => git('rev-parse', `${c}:${f}`)); need(a === b, f); return `\`${f}\` ${a.slice(0, 16)}`; });
const red = read('red.txt').split('\n').filter(l => /^the owner has|^AssertionError|^\s+(actual|expected): /.test(l)).map(l => l.trimEnd()); need(red.length >= 2 && /returns 1:/.test(red[0]), 'the failure on main');
const green = read('green.txt'); need(/returns 8:/.test(green) && (green.match(/^  night \d: /gm) || []).length === 8 && /each account gets only its own nights/.test(green), 'the passing run');
const panel = read('panel.txt').split('\n'), shown = panel.find(l => l.includes('Last 30 days')); need(shown && panel.filter(l => / render smoke ok/.test(l)).length === 2, 'both panel tests');
const link = panel.find(l => l.startsWith('transaction link in the list: href=')); need(link, 'the transaction link');
need(/^the other member has /m.test(green) && (green.match(/^catch-up days \d: page .* \| worker /gm) || []).length === 2, 'the other member and the worker comparison');
const files = git('diff', '--name-status', base, head);
writeFileSync(out, `# 30-day airdrop history: proof written by the public CI run

Run: https://github.com/${repo}/actions/runs/${run} (attempt ${attempt})
PR head: ${head}
Tested commit: ${sha}, whose only parent is the PR head. It adds ${added.length} files, all under \`.github/\`.
Git's hashes match in both: ${same.join(', ')}.
Upstream main used as "before": ${base}

This file was committed by GitHub's own bot from that run, so it opens without signing in.

## The same rows on both

\`scripts/profile-daily-airdrop-nights-postgres-smoke.mjs\` stores four accounts' nights in Postgres and calls the profile page's own route, \`GET /api/profile/daily-airdrop\`.

Unmodified main:
\`\`\`
${red.join('\n')}
\`\`\`
With the change:
\`\`\`
${green}
\`\`\`

## What the panel shows

Text of the rendered panel, from \`scripts/profile-daily-airdrop-nights-render-smoke.mjs\`:
\`\`\`
${shown}
${link}
\`\`\`

## Files the PR changes

\`\`\`
${files}
\`\`\`
`);
const size = readFileSync(out, 'utf8').length; need(size < 6000, `under 6,000 characters, got ${size}`); console.log(`RAW_PROOF.md ${size} characters`);
