// Writes RAW_PROOF.md from the logs of this run.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
const [dir, out] = process.argv.slice(2);
const log = name => readFileSync(`${dir}/${name}.txt`, 'utf8').replace(/\u001b\[[0-9;]*m/g, '').trim();
const short = text => text.replace(/\b([0-9a-f]{12})[0-9a-f]{84}\b/g, '$1…');
const { GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: run, GITHUB_SHA: sha, BASE: base, L1: l1 } = process.env;
const head = execFileSync('git', ['rev-parse', 'HEAD^'], { encoding: 'utf8' }).trim();
const unit = log('unit');
writeFileSync(out, `# NAVCoin proof pages: a real price reading, before and after

Run: https://github.com/${repo}/actions/runs/${run}
PR head: ${head}
Tested commit: ${sha}, the PR head plus files under .github/
Task Node main: ${base}
Post Fiat node built from postfiatl1v2 main: ${l1}

Six validators ran the repository's rehearsal script, changed by nav_rehearsal.py: current FastPay fees and order times (the script stops at block 4 on main), a retry while the sixth validator catches up, and steps that price a test coin. Block 7 took the reading (net assets 423500 atoms, checked against the reserve account, no SP1 proof) beside a FastPay payment. Block 8 finalized it. The script's last check: "${log('rehearsal').match(/All six histories matched at all \d+ heights/)?.[0] ?? 'NO MATCH LINE'}". The page code then read one validator over RPC. The network leaves out nav_authentication_height, because the live readings carry none of the fields it requires.

## 1. Unmodified main refuses the reading

\`\`\`
${log('main')}
\`\`\`

The six live pages during this run:

\`\`\`
${log('live-pages')}
\`\`\`

## 2. With the fix it opens, and four altered copies are refused

\`\`\`
${short(log('fix'))}
\`\`\`

The same record on the wallet's page in a browser, main first, then the fix (shortened; see page-main.png and page-fix.png):

\`\`\`
${log('page-main')}

${log('page-fix')}
\`\`\`

## 3. The formulas equal the node's own code

\`\`\`
${short(log('ids'))}
\`\`\`

These are six finalizations and one registration. The explorer cuts the six live readings' proof bytes to 60, so their own IDs cannot be recomputed from public data.

## 4. Tests

\`\`\`
${unit.split('\n').filter(line => /^. (a reading from|the page refuses|receipts listed|a FastPay deposit|a signed block|the ID of (B24|BMNRC)'s)/.test(line)).map(line => line.replace(/ \([\d.]+ms\)$/, '')).join('\n')}
${unit.split('\n').filter(line => /^ℹ (tests|pass|fail) /.test(line)).join('\n')}
\`\`\`

One check removed at a time:

\`\`\`
${log('weakened')}
\`\`\`

The live chain's signed blocks are not public, so the live pages can only be confirmed after a deploy.
`);
