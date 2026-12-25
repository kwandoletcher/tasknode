// Write RAW_PROOF.md from the logs of the run. Every line is read from a log or from git; a missing one stops the job.
import { execFileSync } from 'node:child_process'; import { readFileSync, writeFileSync } from 'node:fs';
const [logs, out] = process.argv.slice(2), git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim(), read = f => readFileSync(`${logs}/${f}`, 'utf8').replace(/\r/g, '').trim();
const { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA: sha, BASE: base } = process.env, head = git('rev-parse', `${sha}^`);
const need = (ok, what) => { if (!ok) throw new Error(`missing: ${what}`); };
const changed = git('diff', '--name-only', head, sha).split('\n'); need(changed.every(f => f.startsWith('.github/')), 'CI commit adds only .github files');
const same = ['src', 'server', 'scripts', 'package.json'].map(f => { const [a, b] = [head, sha].map(c => git('rev-parse', `${c}:${f}`)); need(a === b, f); return `| \`${f}\` | ${a.slice(0, 16)} | ${b.slice(0, 16)} |`; });
const tests = [...new Set(read('tests.txt').split('\n').filter(l => /^(✔|✖) /.test(l)).map(l => l.replace(/ \([\d.]+ms\)$/, '')))]; need(tests.length === 18 && tests.every(l => l.startsWith('✔')), '18 passing tests');
const before = read('before/text.txt'), after = read('after/text.txt'), cli = read('cli.txt'), worker = read('worker.txt').split('\n'), scoring = read('scoring.txt');
need(/check button no/.test(before) && /nothing said/.test(before), 'before'); need(/does not open this type/.test(after) && /404/.test(after) && /only the first 6,000/.test(after), 'after');
need(/dropped/.test(cli) && /private or local/.test(cli), 'command line'); need(worker.length === 9, 'worker tests'); need(/ℹ fail 0/.test(read('agent.txt')), 'agent test');
writeFileSync(out, `# Check links: proof written by the public CI run

Run: https://github.com/${repo}/actions/runs/${run} (attempt ${attempt})
PR head: ${head}
Tested commit: ${sha}, whose only parent is the PR head. It adds ${changed.length} files, all under \`.github/\`.
Upstream main used as "before": ${base}

| Path | PR head | Tested commit |
|---|---|---|
${same.join('\n')}

This file was committed by GitHub's own bot from that run, so it opens without signing in.

## The form, with the same two links

Text read from the rendered form in a browser. Photos are beside this file in \`before/\` and \`after/\`.

Before, upstream main: \`${before}\`

After, this PR:
\`\`\`
${after}
\`\`\`

## The command line version

\`\`\`
${cli}
\`\`\`

## Scoring is unchanged

Everything this PR changes in the review worker's files and prompts. The new argument is optional and the worker does not pass it:
\`\`\`diff
${scoring}
\`\`\`

## Tests

\`\`\`
${tests.join('\n')}
\`\`\`
The agent tool, through the real agent route: ${read('agent.txt').split('\n').filter(l => /^ℹ (tests|pass|fail)/.test(l)).map(l => l.slice(2)).join(', ')}
${worker.join(', ')}
`);
const size = readFileSync(out, 'utf8').length; need(size < 6000, `under 6,000 characters, got ${size}`); console.log(`RAW_PROOF.md ${size} characters`);
