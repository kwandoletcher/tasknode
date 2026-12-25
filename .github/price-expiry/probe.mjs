// Ask one checkout of the wallet the same questions about B24's epoch 4 price. Usage: probe.mjs ROOT
import { join, resolve } from 'node:path'; import { pathToFileURL } from 'node:url';
const at = f => import(pathToFileURL(join(resolve(process.argv[2]), 'src/features/wallet/l1', f)));
const { freshness } = await at('gallery/model.js'), { creationQuote, subscriberQuote } = await at('primary/model.js'), { buildRedeem, redeemPreflight, redemptionQuote } = await at('redeem/model.js');
const { config, address, fixture } = await at('primary/fixtures.js'), { config: market, bob, state: marketState } = await at('market/fixtures.mjs');
const packet = { submitted_at_height: 6784, observation_not_after: 6778 }, profile = { verifier_kind: 'sp1-nav-reserve-v1', max_snapshot_age_blocks: 4320, max_epoch_gap_blocks: 4320 };
const wallet = height => { const { state: s } = fixture(); Object.assign(s.nav, packet); Object.assign(s.proof, { current_height: height, active_profile: profile });
  s.pool.max_nav_age_blocks = 4320; s.pool.native_spendable_balances = [{ wallet: address, amount_atoms: 1000000 }]; s.balances.assets.lines[0].balance = 1000000; s.pool.source_settlement_custody[0].principal_atoms = 20000000; return s; };
const facility = height => { const s = marketState(); s.nav = { ...s.nav, ...packet }; s.proof = { ...s.proof, current_height: height, active_profile: profile }; s.pool.policy_valid_from_height = 1; s.pool.policy_expires_at_height = 20000; return s; };
const ask = f => { try { f(); return 'allowed'; } catch (e) { return `stopped: ${e.message.split(';')[0]}`; } };
for (const h of [6878, 6879, 10168]) console.log(`price at ${h}: ${freshness(packet, profile, h).stale ? 'expired' : 'usable'}`);
for (const h of [6875, 6876, 6879]) { console.log(`create at ${h}: ${ask(() => creationQuote(config, wallet(h), '1'))}`); console.log(`cash in at ${h}: ${ask(() => subscriberQuote(config, wallet(h), '1', address))}`); console.log(`facility cash-in at ${h}: ${ask(() => redemptionQuote(market, facility(h), '1'))}`); }
const before = facility(6875), { intent } = buildRedeem(market, bob, before, '1'); console.log(`sign at 6876 a cash-in reviewed at 6875: ${ask(() => redeemPreflight(market, intent, facility(6876), before))}`);
