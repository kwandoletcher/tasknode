// Write RAW_PROOF.md from the logs of the run. Every line is read from a log or from git; a missing one stops the job.
import { execFileSync } from 'node:child_process'; import { readFileSync, writeFileSync } from 'node:fs';
const [logs, out] = process.argv.slice(2), git = (...a) => execFileSync('git', a, { encoding: 'utf8' }).trim(), read = f => readFileSync(`${logs}/${f}`, 'utf8').replace(/\r/g, '');
const { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt, GITHUB_SHA: sha, BASE: base } = process.env, head = git('rev-parse', `${sha}^`);
const need = (ok, what) => { if (!ok) throw new Error(`missing: ${what}`); };
const results = f => read(f).split('\n').filter(l => /^\s*(✔|✖) /.test(l)).map(l => l.trim().replace(/ \([\d.]+ms\)$/, '')), total = f => read(f).split('\n').filter(l => /^ℹ (tests|pass|fail) /.test(l)).map(l => l.slice(2)).join(', ');
const changed = git('diff', '--name-status', head, sha).split('\n'); need(changed.every(l => l.split('\t')[1].startsWith('.github/')), 'CI commit adds only .github files');
const fixed = [...new Set(results('new-tests-fixed.txt'))];
const was = read('probe-before.txt').trim().split('\n'), now = read('probe-after.txt').trim().split('\n'), rows = now.map((l, i) => { const [q, a] = l.split(/: (.*)/s), [p, b] = was[i].split(/: (.*)/s); need(p === q, q); return `| ${q} | ${b} | ${a} |`; });
need(fixed.length === 6 && fixed.every(l => l.startsWith('✔')), '6 passing tests'); need(rows.length === 13 && was.filter(l => /stopped|expired/.test(l)).length === 0 && now.filter(l => /stopped|expired/.test(l)).length === 9, 'old and new answers');
const before = read('before.txt').trim(), after = read('after.txt').trim();
need((before.match(/Within limit/g) || []).length === 2 && /Current finalized NAV/.test(before) && !/6,?878/.test(before), 'before text'); need((after.match(/6,?878/g) || []).length >= 3 && /Last finalized NAV/.test(after) && !/Within limit|Current finalized/.test(after), 'after text');
need(read('checks.txt').trim().split('\n').length === 4 && ['test-l1.txt', 'gallery-browser.txt'].every(f => /pass [1-9]\d*, fail 0$/.test(total(f))), 'the rest');
writeFileSync(out, `# NAVCoin price expiry: proof written by the public CI run

Run: https://github.com/${repo}/actions/runs/${run} (attempt ${attempt})
Tested commit: ${sha}
Its parent, the PR head: ${head}
Files the tested commit adds to the PR head: ${changed.map(l => l.split('\t')[1]).join(', ')}
Upstream main used as "before": ${base}

This file was committed by GitHub's own bot from that run, so it opens without signing in.

## The chain's answer for B24, epoch 4

\`curl -s https://tasknode.postfiat.org/api/l1/navcoin/profiles/b24\`, saved in \`.github/price-expiry/answers/b24.json\`:
\`\`\`
${read('answer.txt').trim()}
\`\`\`
The rule, postfiatl1v2 81ce9a9f, \`crates/nav_reserve_protocol/src/lib.rs:247\` and \`crates/execution/src/nav_overlay.rs:1507\`:
\`\`\`
${read('rule.txt').trim()}
\`\`\`
6,778 + 100 = 6,878, the last block at which the chain takes this price.

## The three B24 pages at block 10,168

Text read from the rendered pages. The answer is the saved one, read at block 10,180, with its block height set to 10,168.

Before, upstream main:
\`\`\`
${before}
\`\`\`
After, this PR:
\`\`\`
${after}
\`\`\`

## The same questions asked of both versions

B24 has no route, so \`.github/price-expiry/probe.mjs\` puts its numbers into the repo's test routes. It runs the wallet's own functions on B24's epoch 4 price.

| Question | Before | After |
|---|---|---|
${rows.join('\n')}

## The six new tests, \`gallery/price-window.test.mjs\`

\`\`\`
${fixed.join('\n')}
\`\`\`

## The rest of the wallet

\`npm run test:l1\`: ${total('test-l1.txt')}
Gallery page in a browser: ${total('gallery-browser.txt')}
${read('checks.txt').trim()}
`);
const size = readFileSync(out, 'utf8').length; need(size < 6000, `under 6,000 characters, got ${size}`); console.log(`RAW_PROOF.md ${size} characters`);
