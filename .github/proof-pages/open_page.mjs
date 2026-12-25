// Opens one NAVCoin proof page the way the site does: the repository's own HTTP
// handler, reading a running postfiat-node over its RPC port.
// usage: node open_page.mjs TASKNODE_DIR RPC_PORT COIN.json [NODE_DATA_COPY.json]
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const [dir, port, coinFile, saveTo] = process.argv.slice(2);
const load = path => import(pathToFileURL(`${dir}/${path}`).href);
const { createProfileHandler } = await load('server/l1/navcoin-profile.js');
const { createProfileRpc } = await load('server/l1/profile/rpc.js');
const coin = { slug: 'rehearsal', name: 'NAV', valuation_decimals: 6, asset_id: JSON.parse(readFileSync(coinFile, 'utf8')).asset_id };
const node = createProfileRpc({ L1_PROFILE_RPC_URL: `tcp://127.0.0.1:${port}` });
const saved = {};

async function open(label, change = {}) {
  const rpc = async (method, params) => {
    const result = await node(method, params);
    if (saveTo && !label) saved[`${method} ${JSON.stringify(params)}`] = result;
    return change[method] ? change[method](structuredClone(result)) : result;
  };
  const handler = createProfileHandler({ rpc, coins: async () => [coin], ethereum: async () => null, ethereumHistory: async () => [] });
  const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  const server = createServer((req, res) => handler({ req, res, url: new URL(req.url, 'http://localhost'), json }));
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api/l1/navcoin/profiles/rehearsal/snapshots/1`);
  const body = await response.json();
  server.close();
  const said = body.error || `verified ${body.verified}, net assets ${body.packet.verified_net_assets}, submit block ${body.submit?.block.height}, finalize block ${body.finalize?.block.height}`;
  console.log(`${label || 'the record as signed'}: HTTP ${response.status}, ${said}`);
  return { status: response.status, body };
}

const first = await open('');
if (first.status === 200) {
  const { submit, finalize } = first.body;
  console.log(`  submit   ${submit.tx_id} accepted ${submit.receipt.accepted}\n  finalize ${finalize.tx_id} accepted ${finalize.receipt.accepted}`);
  const reading = blocks => blocks.find(block => block.header.height === submit.block.height);
  const flip = text => (text[0] === 'a' ? 'b' : 'a') + text.slice(1);
  await open('net assets changed in the transaction data', { batch_archive: rows => rows.map(row => ({ ...row, payload_json: row.payload_json.replace('"verified_net_assets":423500', '"verified_net_assets":923500') })) });
  await open('a receipt ID changed', { blocks: blocks => { const block = reading(blocks); if (block) block.receipt_ids[0] = flip(block.receipt_ids[0]); return blocks; } });
  await open('the FastPay record changed', { blocks: blocks => { const block = reading(blocks); if (block) block.fastpay_pre_state_effects[0].certificate.certificate.order.amount += 1; return blocks; } });
  await open('the FastPay record removed', { blocks: blocks => { const block = reading(blocks); if (block) delete block.fastpay_pre_state_effects; return blocks; } });
}
if (saveTo) writeFileSync(saveTo, JSON.stringify(saved));
