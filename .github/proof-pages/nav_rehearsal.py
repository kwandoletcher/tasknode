"""Add a NAVCoin price reading to postfiatl1v2's own six-validator rehearsal.

usage: nav_rehearsal.py scripts/devnet-validator-profile-check OUT

The published script stops at block 4 on current main, where its deposit fee is
too low. The changes, all to the script and none to the node:
1. FastPay fees and order times that main accepts; its fee schedule and
   key-retirement rules are newer than the script's fixed numbers.
2. The wait for the late sixth validator asks again when the node's check fails:
   a peer that is catching up writes a receipt just before its block. The
   script still compares its final state with the other validators'.
3. Up to ten transactions a block instead of one, each signed in its own file.
4. An extra step in blocks 4, 5, 7 and 8: create a coin and a proof profile,
   register the coin and fund its reserve account, submit a price reading,
   finalize it. The script settles a FastPay payment in block 7, so the reading
   shares its block. The profile is "ledger-transparent": every validator checks
   the reading against the reserve account's balance.
"""
import sys

source, out = sys.argv[1:]
text = open(source, encoding="utf-8").read()


def change(old, new, count=1):
    global text
    if text.count(old) != count:
        raise SystemExit(f"expected {count} of {old!r}, found {text.count(old)}")
    text = text.replace(old, new)


change('fee_pft=quote["minimum_fee"],', 'fee_pft=max(quote["minimum_fee"], 90),')
change("            fee=1,\n            nonce=height,", "            fee=300,\n            nonce=height,")
change('obj["value"] - 1', 'obj["value"] - 300', text.count('obj["value"] - 1'))
change("valid_from_height=height - 1", "valid_from_height=height - 2")
change("expires_at_height=height + 3", "expires_at_height=height - 1")
change("recovery_closes_at_height=height + 8", "recovery_closes_at_height=height")
change('        "--max-transactions",\n        1,\n', '        "--max-transactions",\n        10,\n')
change("    if height == 1:\n        wallet(", "    if height in (4, 5, 7):\n        nav_reading_step(height, owner, submit, fund, dirs[i])\n    if height == 1:\n        wallet(")
change("            check=True,\n        )\n        return response.stdout", "        )\n        if response.returncode:\n            raise RuntimeError(f\"wallet {arguments[0]}: {response.stderr[:400]}\")\n        return response.stdout")
# The live B24 operator pays 200000 for these; the quoted minimum is refused for a reading.
change('        fee = quote["minimum_fee"]\n        unsigned = dict(', '        fee = 200000 if operation["operation"].startswith("nav_") else quote["minimum_fee"]\n        unsigned = dict(')
change('input_name = f"unsigned-{height}.json"', 'input_name = f"unsigned-{height}-{operation[\'operation\']}.json"')
change('out_name = f"signed-{height}.json"', 'out_name = f"signed-{height}-{operation[\'operation\']}.json"')
change('    batch = run_dir / f"account-batch-{height}.json"\n', '''    if height == 8:  # after the script's own transfer, which must be queued first
        nav_reading_step(height, owner, submit, fund, dirs[i])
    batch = run_dir / f"account-batch-{height}.json"
''')
change('''            while (
                json.loads(run("verify-blocks", "--data-dir", dirs[5]))["block_count"]
                < 3
            ):
''', "            while late_peer_blocks() < 3:\n")
change("def account_batch(", '''def late_peer_blocks():
    try:
        return json.loads(run("verify-blocks", "--data-dir", dirs[5]))["block_count"]
    except RuntimeError:
        return 0


RESERVE = "pf" + "cd" * 32


def nav_reading_step(height, owner, submit, fund, data_dir):
    ledger = json.JSONDecoder().raw_decode((data_dir / "ledger.json").read_text())[0]
    if height == 4:
        submit(dict(operation="asset_create", issuer=owner, code="NAV", version=1, precision=6,
                    max_supply=1000000, clawback_enabled=False))
        submit(dict(operation="nav_profile_register", registrant=owner, verifier_kind="ledger-transparent", source_class="ledger",
                    max_snapshot_age_blocks=100, challenge_window_blocks=0, max_epoch_gap_blocks=100,
                    min_attestations=0, valuation_policy_hash="42" * 48))
        return
    nav = next(a["asset_id"] for a in ledger["asset_definitions"] if a["code"] == "NAV")
    coin = dict(issuer=owner, asset_id=nav)
    profile = ledger["nav_proof_profiles"][0]["profile_id"]
    if height == 5:
        fund(RESERVE, 423500)
        submit(dict(operation="nav_asset_register", **coin, reserve_operator=owner, proof_profile=profile,
                    valuation_unit="usd_1e6", redemption_account=owner))
    elif height == 7:
        submit(dict(operation="nav_reserve_submit", **coin, epoch=1, reserve_packet_hash="ab" * 48,
                    reserve_accounts=[RESERVE], submitter=owner, nav_per_unit=1000000, circulating_supply=0,
                    verified_net_assets=423500, proof_profile=profile, source_root="01" * 48,
                    attestor_root="02" * 48))
    else:
        submit(dict(operation="nav_epoch_finalize", **coin, epoch=1, reserve_packet_hash="ab" * 48))
    (run_dir / "nav-coin.json").write_text(json.dumps(dict(asset_id=nav, profile_id=profile)))


def account_batch(''')
open(out, "w", encoding="utf-8", newline="\n").write(text)
