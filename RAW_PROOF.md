# Check links: proof written by the public CI run

Run: https://github.com/kwandoletcher/tasknode/actions/runs/51823632620 (attempt 1)
PR head: 1f0695666ed19862bc38e9435d39aa0813c796c0
Tested commit: 6255f7462b3f67da9707ea4f5bada28a29d2c283, whose only parent is the PR head. It adds 3 files, all under `.github/`.
Upstream main used as "before": ef3f704bb6ad240adb9949bdcb0deae1ea446a52

| Path | PR head | Tested commit |
|---|---|---|
| `src` | 5803f23c0d35005d | 5803f23c0d35005d |
| `server` | 9811280f8ea7a0ef | 9811280f8ea7a0ef |
| `scripts` | 00703af0b7106289 | 00703af0b7106289 |
| `package.json` | c02893c3324d1ac2 | c02893c3324d1ac2 |

This file was committed by GitHub's own bot from that run, so it opens without signing in.

## The form, with the same two links

Text read from the rendered form in a browser. Photos are beside this file in `before/` and `after/`.

Before, upstream main: `1-filled: check button no | nothing said about either link | submit button ready`

After, this PR:
```
1-filled: check button yes | nothing said about either link | submit button ready
2-checked: check button yes | The reviewer does not open this type of item, so it counts as your own statement. Send the link as a URL item instead. | Page not found (404). A private page looks the same to the reviewer. | submit button ready
3-fixed: check button yes | The reviewer can open this and gets 4,238 characters of text. | The reviewer can open this, but gets only the first 6,000 characters. Keep what matters above that point. | submit button ready
```

## The command line version

```
$ node scripts/check-evidence-links.mjs commit:https://github.com/postfiatorg/tasknode/pull/589 https://github.com/postfiatorg/tasknode/pull/999999
1. not_opened: https://github.com/postfiatorg/tasknode/pull/589
   The reviewer does not open this type of item, so it counts as your own statement. Send the link as a URL item instead.
2. failed: https://github.com/postfiatorg/tasknode/pull/999999
   Page not found (404). A private page looks the same to the reviewer.
This is what opens right now. The review happens later.
$ node scripts/check-evidence-links.mjs --agent https://github.com/postfiatorg/tasknode/pull/589 https://github.com/postfiatorg/tasknode/pull/528
1. statement: Your summary
   The reviewer reads this as your own statement. Links inside it are not opened.
2. opened: https://github.com/postfiatorg/tasknode/pull/589
   The reviewer can open this and gets 4,238 characters of text.
3. dropped: https://github.com/postfiatorg/tasknode/pull/528
   The reviewer never sees this item, because too many were sent. Put the link that matters most first.
This is what opens right now. The review happens later.
$ node scripts/check-evidence-links.mjs http://169.254.169.254/
1. failed: http://169.254.169.254/
   This address is private or local, so it is not opened.
This is what opens right now. The review happens later.
```

## Scoring is unchanged

Everything this PR changes in the review worker's files and prompts. The new argument is optional and the worker does not pass it:
```diff
-export async function processedEvidenceFromPayload(payload = {}) {
+export async function processedEvidenceFromPayload(payload = {}, resolverOptions) {
-      const fetched = await fetchUrlExcerpt(value);
+      const fetched = await fetchUrlExcerpt(value, resolverOptions);
```

## Tests

```
✔ missing: a 404 link is reported before it costs a review
✔ blocked: private, local, signed-in and unsupported links are refused without a connection
✔ blocked: a name that answers with a private address never connects
✔ cut off: the limit is the worker's own 6,000 characters
✔ cut off: a gist has its own limit, and losing part of any file is reported
✔ never opened: the form's Commit item, and links inside text
✔ never opened: items past the worker's limit are reported as dropped
✔ each result belongs to its own item, also after an empty one
✔ a page that needs JavaScript, a redirect, a refusal and packed pages read as the worker reads them
✔ time: the reviewer's deadline covers the headers, and one slow link does not spoil the other
✔ size and protocol: a large page is unknown, and an upgrade reply ends
✔ thread: what was read is kept when the thread fails or never ends
✔ thread: only two checks run at once, and the real reader runs in it
✔ the answer never contains the page's text
✔ the verdict is the worker's own, and scoring input is unchanged
✔ routes: sign-in, a small rate limit and a strict body on both paths
✔ handler: needs the contributor's own open task, only reads, and gives no wallet advice when it fails
✔ form: a result goes stale when the link or its type changes
```
The agent tool, through the real agent route: tests 2, pass 2, fail 0
tasknode-mcp-smoke: passed, url-evidence-extraction-smoke: passed, task-evidence-report-smoke: passed, offchain-task-lifecycle-smoke: passed, task-review-integrity-smoke: passed, task-review-prompts-smoke: passed, route-auth-policy-smoke: passed, request-validation-smoke: passed, identity-sign-in-smoke: passed
