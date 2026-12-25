// `input` prints the test file's transactions and FastPay records for nav_vectors.
// `pages` opens the six live proof pages.
// `live` computes the IDs of the live chain's B24 and BMNRC transactions from the public explorer.
// `compare FILE` checks that node's answers against the values the tests expect.
import { readFileSync } from 'node:fs';
const { reading, forms, payload_hash, receipt_ids, fastpay } = JSON.parse(readFileSync('server/l1/profile/fixtures/nav-transaction-ids.json', 'utf8'));
if (process.argv[2] === 'input') {
  const transactions = forms.map(form => ({ name: form.name, tx: { unsigned: { ...reading, ...form.unsigned }, algorithm_id: form.algorithm_id || 'ML-DSA-87', public_key_hex: form.public_key_hex || 'aa', signature_hex: 'bb' } }));
  console.log(JSON.stringify({ transactions, payload_hash, receipt_ids, fastpay }));
} else if (process.argv[2] === 'pages') {
  for (const page of ['b24/snapshots/1', 'b24/snapshots/2', 'b24/snapshots/3', 'b24/snapshots/4', 'bmnrc/snapshots/1', 'bmnrc/snapshots/2']) {
    let said;
    for (let tries = 0; tries < 3 && (!said || /not read|relay/.test(said)); tries++) {
      await new Promise(done => setTimeout(done, tries ? 20000 : 3000)); // quick repeats get a relay limit instead
      try {
        const response = await fetch(`https://tasknode.postfiat.org/api/l1/navcoin/profiles/${page}`, { signal: AbortSignal.timeout(30000) }), body = await response.json();
        said = `HTTP ${response.status}, ${body.error || `verified ${body.verified}`}`;
      } catch { said = 'not read'; }
    }
    console.log(`${page}: ${said}`);
  }
} else if (process.argv[2] === 'live') {
  const { navTransactionId } = await import(new URL(`file://${process.cwd().replaceAll('\\', '/').replace(/^(?=[A-Z]:)/, '/')}/server/l1/profile/signed-block.js`));
  for (const [name, height] of [['B24', 2506], ['B24', 3995], ['B24', 5365], ['B24', 6785], ['BMNRC', 2507], ['BMNRC', 4359], ['BMNRC', 5771]]) {
    const url = `https://postfiat-explorer-api.fly.dev/api/explorer/v1/block/${height}`, [op] = (await (await fetch(url, { signal: AbortSignal.timeout(20000) })).json()).data.ops;
    const id = navTransactionId(op.raw, 'SHA3-384');
    console.log(`${name} live block ${height} ${op.kind}: computed ${id}, on chain ${op.tx_id}, ${id === op.tx_id ? 'equal' : 'DIFFERENT'}`);
    if (id !== op.tx_id) process.exitCode = 1;
  }
} else {
  const node = readFileSync(process.argv[3], 'utf8').trim().split('\n'), expected = [...forms.map(f => `${f.id} ${f.name}`), ...fastpay.map(f => `${f.signed} ${f.name}`)];
  if (JSON.stringify(node) !== JSON.stringify(expected)) { console.error('The node answered', node, 'the tests expect', expected); process.exit(1); }
  console.log(`${forms.length} NAV transaction IDs and ${fastpay.length} signed hashes in the tests equal the node's own.`);
}
