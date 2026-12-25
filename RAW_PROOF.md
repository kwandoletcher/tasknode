# NAVCoin price expiry: proof written by the public CI run

Run: https://github.com/kwandoletcher/tasknode/actions/runs/51735867527 (attempt 1)
Tested commit: 9c3d8147544101c6cd01f7c66d762c5c7a0eff0e
Its parent, the PR head: 7acffee2bdc7ea45e3b7a689c591702efe2915cd
Files the tested commit adds to the PR head: .github/price-expiry/answers/b24.json, .github/price-expiry/answers/bmnrc.json, .github/price-expiry/capture.mjs, .github/price-expiry/probe.mjs, .github/price-expiry/proof.mjs, .github/workflows/navcoin-price-expiry.yml
Upstream main used as "before": ef3f704bb6ad240adb9949bdcb0deae1ea446a52

This file was committed by GitHub's own bot from that run, so it opens without signing in.

## The chain's answer for B24, epoch 4

`curl -s https://tasknode.postfiat.org/api/l1/navcoin/profiles/b24`, saved in `.github/price-expiry/answers/b24.json`:
```
chain postfiat-testnet-1, block 10180 at 2026-12-25T05:12:45.991Z
epoch: 4
observation_not_after: 6778
submitted_at_height: 6784
verifier_kind: sp1-nav-reserve-v1
max_snapshot_age_blocks: 4320
max_epoch_gap_blocks: 4320
```
The rule, postfiatl1v2 81ce9a9f, `crates/nav_reserve_protocol/src/lib.rs:247` and `crates/execution/src/nav_overlay.rs:1507`:
```
pub const MAX_PRICE_USE_WINDOW: u64 = 100;
fn window(s: &Snapshot, h: u64, age: u64) -> Check<()> {
    let elapsed = h
        .checked_sub(s.observation_not_after)
        .ok_or_else(|| err(INVALID))?;
    if elapsed > MAX_PRICE_USE_WINDOW {
        return Err(err("nav_price_window_expired"));
    }
```
6,778 + 100 = 6,878, the last block at which the chain takes this price.

## The three B24 pages at block 10,168

Text read from the rendered pages. The answer is the saved one, read at block 10,180, with its block height set to 10,168.

Before, upstream main:
```
list: Within limit | 3,384 blocks old · limit 4,320
coin: $1.00 | Within limit | 3,384 blocks old · limit 4,320
profile: Current finalized NAV | Reading age / limit: 3384 / 4320 blocks
```
After, this PR:
```
list: STALE | 3,390 blocks old · expired after block 6,878
coin: $1.00 | STALE | 3,390 blocks old · expired after block 6,878 | This NAV reading is stale | The network took this price through block 6,878. Coins cannot be created or cashed in at it. NAV may no longer reflect the current backing value.
profile: Last finalized NAV | Reading age: 3390 blocks | Price usable through: Block 6878 (expired) | Stale reading
```

## The same questions asked of both versions

B24 has no route, so `.github/price-expiry/probe.mjs` puts its numbers into the repo's test routes. It runs the wallet's own functions on B24's epoch 4 price.

| Question | Before | After |
|---|---|---|
| price at 6878 | usable | usable |
| price at 6879 | usable | expired |
| price at 10168 | usable | expired |
| create at 6875 | allowed | allowed |
| cash in at 6875 | allowed | allowed |
| facility cash-in at 6875 | allowed | allowed |
| create at 6876 | allowed | stopped: The network takes this price through block 6878 |
| cash in at 6876 | allowed | stopped: The network takes this price through block 6878 |
| facility cash-in at 6876 | allowed | stopped: The network takes this price through block 6878 |
| create at 6879 | allowed | stopped: The network takes this price through block 6878 |
| cash in at 6879 | allowed | stopped: The network takes this price through block 6878 |
| facility cash-in at 6879 | allowed | stopped: The network takes this price through block 6878 |
| sign at 6876 a cash-in reviewed at 6875 | allowed | stopped: The network takes this price through block 6878 |

## The six new tests, `gallery/price-window.test.mjs`

```
✔ an SP1 reserve price is usable through 100 blocks after its observation
✔ a shorter snapshot age still wins; zero or missing limits do not lift the window
✔ a reading without its observation block has no known age and cannot be traded on
✔ coins with another verifier keep their own limits and are never blocked here
✔ creation and cash-in stop three blocks before the network stops taking the price
✔ a cash-in stops with the price: no quote, and no signature on a quote reviewed earlier
```

## The rest of the wallet

`npm run test:l1`: tests 541, pass 539, fail 0
Gallery page in a browser: tests 1, pass 1, fail 0
`npm run lint`: passed
`npm run file-size-check`: passed
`npm run format-check`: passed
`npm run build`: passed
