# 30-day airdrop history: proof written by the public CI run

Run: https://github.com/kwandoletcher/tasknode/actions/runs/51850962585 (attempt 1)
PR head: 6f3b3e36d13d6f94ed6b79b128f7cb69bf7a0115
Tested commit: c5919ca833f9e16e3ff820b60859581c8a430cff, whose only parent is the PR head. It adds 3 files, all under `.github/`.
Git's hashes match in both: `src` 00a410c4ad9d21ab, `server` 89b17e2ad4eebb50, `scripts` c8431ded140e216c.
Upstream main used as "before": ef3f704bb6ad240adb9949bdcb0deae1ea446a52

This file was committed by GitHub's own bot from that run, so it opens without signing in.

## The same rows on both

`scripts/profile-daily-airdrop-nights-postgres-smoke.mjs` stores four accounts' nights in Postgres and calls the profile page's own route, `GET /api/profile/daily-airdrop`.

Unmodified main:
```
the owner has 8 scored nights in 30 days; the profile returns 1: 2026-12-25 100 PFT
AssertionError [ERR_ASSERTION]: the profile returns every scored night of the last 30 days
  actual: 1,
  expected: 8,
```
With the change:
```
the owner has 8 scored nights in 30 days; the profile returns 8: 2026-12-25 100 PFT, 2026-12-24 1200 PFT, 2026-12-23 750 PFT, 2026-12-22 400 PFT, 2026-12-21 250 PFT, 2026-12-20 0 PFT, 2026-12-19 300 PFT, 2026-12-18 0 PFT
  night 0: 100 PFT, work quality 85, failed_before_submit
  night 1: 1200 PFT, work quality 94, submitted
  night 2: 750 PFT, work quality 90, failed_before_submit, no automatic retry
  night 3: 400 PFT, work quality 70, failed_before_submit, no automatic retry
  night 4: 250 PFT, work quality 66, scored, no automatic retry
  night 5: 0 PFT, work quality 10, none
  night 6: 300 PFT, work quality 60, submit_unknown
  night 7: 0 PFT, work quality 0, none, not counted in Alignment
paid, unpaid, never sent, unconfirmed and zero nights keep their own status and feedback
catch-up days 0: page 2026-12-25 | worker 2026-12-25
catch-up days 0: the page expects a retry for exactly the 1 unpaid night the worker selects
catch-up days 7: page 2026-12-25 2026-12-22 2026-12-21 | worker 2026-12-25 2026-12-22 2026-12-21
catch-up days 7: the page expects a retry for exactly the 3 unpaid nights the worker selects
a held run, a payment that may have been sent and a night without a wallet expect no retry; the reason is not returned
the 7 nights that count average to the Alignment shown, 68
the other member has 2026-12-24 999 PFT; rows of 999 PFT in the owner's reply: 0
each account gets only its own nights, without wallets, model output or error text
```

## What the panel shows

Text of the rendered panel, from `scripts/profile-daily-airdrop-nights-render-smoke.mjs`:
```
Daily airdrop Scored from your rewarded work each day. 1,200 PFT Latest · Dec 18, 2026 Paid Work quality 94 / 100 Tx ABCDEF01… Last 30 days · 3 nights · 1 not paid Alignment 92 is the average work quality of the 2 nights that count. Dates are UTC. Dec 18 1,200 PFT Paid Work quality 94 / 100 Tx ABCDEF01… Dec 17 750 PFT Not paid, no automatic retry Work quality 90 / 100 Feedback What contributed Shipped the reader. Dec 16 0 PFT No payout Work quality 0 / 100, not counted in Alignment
transaction link in the list: href="https://explorer.example/transactions/ABCDEF0123456789"
```

## Files the PR changes

```
M	docs/specs/profile-and-nfts.md
M	docs/wiki/surfaces/daily-airdrop.md
A	scripts/profile-daily-airdrop-nights-postgres-smoke.mjs
A	scripts/profile-daily-airdrop-nights-render-smoke.mjs
M	scripts/smoke-suites.json
M	server/profile-daily-airdrop-issuance-state.js
M	server/profile-routes.js
M	server/repositories/profile-daily-airdrop.js
M	src/features/profile/ProfileBriefing.jsx
M	src/features/profile/ProfileIdentityPanels.jsx
M	src/features/profile/profile.css
M	superstructure/profile-and-nfts/component.toml
```
