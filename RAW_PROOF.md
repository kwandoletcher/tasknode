# NAVCoin proof pages: a real price reading, before and after

Run: https://github.com/kwandoletcher/tasknode/actions/runs/51851649006
PR head: 3f8583997131ec61f35944467ce163c8d76194d6
Tested commit: 3bc999700ba0e90f6e057b79515be12d22ec1bd9, the PR head plus files under .github/
Task Node main: ef3f704bb6ad240adb9949bdcb0deae1ea446a52
Post Fiat node built from postfiatl1v2 main: 81ce9a9fa9952f2d2982a76c1c32ec8e435fbb35

Six validators ran the repository's rehearsal script, changed by nav_rehearsal.py: current FastPay fees and order times (the script stops at block 4 on main), a retry while the sixth validator catches up, and steps that price a test coin. Block 7 took the reading (net assets 423500 atoms, checked against the reserve account, no SP1 proof) beside a FastPay payment. Block 8 finalized it. The script's last check: "All six histories matched at all 8 heights". The page code then read one validator over RPC. The network leaves out nav_authentication_height, because the live readings carry none of the fields it requires.

## 1. Unmodified main refuses the reading

```
the record as signed: HTTP 502, Archive payload hash does not match the committed block
```

The six live pages during this run:

```
b24/snapshots/1: HTTP 502, Archive payload hash does not match the committed block
b24/snapshots/2: HTTP 502, Archive payload hash does not match the committed block
b24/snapshots/3: HTTP 502, Archive payload hash does not match the committed block
b24/snapshots/4: HTTP 502, Archive payload hash does not match the committed block
bmnrc/snapshots/1: HTTP 502, Archive payload hash does not match the committed block
bmnrc/snapshots/2: HTTP 502, Archive payload hash does not match the committed block
```

## 2. With the fix it opens, and four altered copies are refused

```
the record as signed: HTTP 200, verified true, net assets 423500, submit block 7, finalize block 8
  submit   00b144d7fdf2… accepted true
  finalize bbb4a8bb8475… accepted true
net assets changed in the transaction data: HTTP 502, Archived batch does not match its payload hash
a receipt ID changed: HTTP 502, Archive payload hash does not match the committed block
the FastPay record changed: HTTP 502, Archive payload hash does not match the committed block
the FastPay record removed: HTTP 502, Archive payload hash does not match the committed block
```

The same record on the wallet's page in a browser, main first, then the fix (shortened; see page-main.png and page-fix.png):

```
Live data could not be read | Archive payload hash does not match the committed block

Back to NAV | CHECK THE FINALIZED RECORD | NAV · Snapshot 1 | Accepted submit and finalize receipts | Snapshot | NAV per coin | $1 | Net assets | $0.4235 | Supply at reading | 0 | Reserve packet hash | abababababab… | 0% | Proven | 0% | Attested | 100% | Reported | Submit transaction | Transaction ID | 00b144d7fdf2… | Block height | 7 | Block hash | 61668451751c… | Accepted | true | Confirmed | true | Receipt code | accepted | Finalize transaction | Transaction ID | bbb4a8bb8475… | Block height | 8 | Block hash | da1458c55ffc… | Accepted | true | Confirmed | true | Receipt code | accepted
```

## 3. The formulas equal the node's own code

```
8 NAV transaction IDs and 4 signed hashes in the tests equal the node's own.
B24 live block 2506 nav_epoch_finalize: computed cbacb59662a6…, on chain cbacb59662a6…, equal
B24 live block 3995 nav_epoch_finalize: computed 441886ca5853…, on chain 441886ca5853…, equal
B24 live block 5365 nav_epoch_finalize: computed 5ec0f5a7989c…, on chain 5ec0f5a7989c…, equal
B24 live block 6785 nav_epoch_finalize: computed 98839d1574b2…, on chain 98839d1574b2…, equal
BMNRC live block 2507 nav_profile_register: computed f4ca1895558c…, on chain f4ca1895558c…, equal
BMNRC live block 4359 nav_epoch_finalize: computed 155df0f3eb39…, on chain 155df0f3eb39…, equal
BMNRC live block 5771 nav_epoch_finalize: computed a78b8d8e7ed1…, on chain a78b8d8e7ed1…, equal
```

These are six finalizations and one registration. The explorer cuts the six live readings' proof bytes to 60, so their own IDs cannot be recomputed from public data.

## 4. Tests

```
✔ a reading from a real network opens with its own submit and finalize receipts
✔ the page refuses changed transaction data
✔ the page refuses changed transaction data with a matching archive hash
✔ the page refuses a changed receipt ID
✔ the page refuses reordered receipts
✔ the page refuses a missing receipt ID
✔ the page refuses a changed FastPay amount
✔ the page refuses a missing FastPay record
✔ the page refuses a FastPay record with a field left out
✔ the page refuses a FastPay record with an extra field
✔ the page refuses a changed signed hash
✔ receipts listed in another order stay with their own transactions
✔ a FastPay deposit in the block is counted with its receipt
✔ a signed block that does not list the reading among its receipts is refused
✔ the ID of B24's live transaction in block 6785
✔ the ID of BMNRC's live transaction in block 5771
ℹ tests 47
ℹ pass 47
ℹ fail 0
```

One check removed at a time:

```
unchanged copy: passes
the transaction data is not hashed: caught, 1 tests fail
the signed hash is not compared: caught, 7 tests fail
receipt IDs are left out of the signed hash: caught, 8 tests fail
FastPay records are left out of the signed hash: caught, 6 tests fail
FastPay fields keep the reply order: caught, 6 tests fail
unknown FastPay fields are ignored: caught, 1 tests fail
rounded FastPay numbers are compared: caught, 1 tests fail
FastPay receipts are counted as transactions: caught, 1 tests fail
receipts are matched by position: caught, 2 tests fail
a reading missing from the receipts is shown: caught, 1 tests fail
10 weakened copies, 0 surprises
```

The live chain's signed blocks are not public, so the live pages can only be confirmed after a deploy.
