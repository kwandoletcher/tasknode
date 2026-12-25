// Removes one check at a time from a copy of the page's code. The tests must fail on every copy.
import { cpSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const HASH = 'server/l1/profile/signed-block.js', PAGE = 'server/l1/navcoin-profile.js';
const copies = [
  ['the transaction data is not hashed', HASH, "if (!qc.domain || archivePayloadHash(qc.domain, entry) !== entry.payload_hash) throw Error('Archived batch does not match its payload hash');", ''],
  ['the signed hash is not compared', HASH, "if (!chainHash) throw Error('Archive payload hash does not match the committed block');", "if (!chainHash) return 'SHA3-384';"],
  ['receipt IDs are left out of the signed hash', HASH, 'JSON.stringify([payloadHash, receiptIds, records', 'JSON.stringify([payloadHash, [], records'],
  ['FastPay records are left out of the signed hash', HASH, "records.map(record => inNodeOrder(record, 'fence'))", '[]'],
  ['FastPay fields keep the reply order', HASH, "records.map(record => inNodeOrder(record, 'fence'))", 'records'],
  ['unknown FastPay fields are ignored', HASH, "if (Object.keys(value).some(key => !(key in out))) throw Error('Unknown FastPay record field');", ''],
  ['rounded FastPay numbers are compared', HASH, "if (typeof item === 'number' && !Number.isSafeInteger(item)) throw Error('FastPay record number too large to check');", ''],
  ['FastPay receipts are counted as transactions', PAGE, 'chainHash ? fastPayReceiptIds(block) : new Set()', 'new Set()'],
  ['receipts are matched by position', PAGE, 'if (!chainHash) return receiptIds[i];', 'return receiptIds[i];'],
  ['a reading missing from the receipts is shown', PAGE, "if (id && !receiptIds.includes(id)) throw Error('NAV transaction is not in the committed receipts');", ''],
];
const run = dir => spawnSync(process.execPath, ['--test', 'server/l1/profile/signed-block.test.mjs', 'server/l1/profile/profile.test.mjs'], { cwd: dir, encoding: 'utf8' });
const dir = mkdtempSync(join(tmpdir(), 'proof-pages-'));
for (const part of ['server', 'shared', 'src/features/wallet/l1', 'package.json']) cpSync(part, join(dir, part), { recursive: true });
symlinkSync(join(process.cwd(), 'node_modules'), join(dir, 'node_modules'), 'junction');
let surprises = run(dir).status === 0 ? 0 : 1;
console.log(`unchanged copy: ${surprises ? 'FAILS' : 'passes'}`);
if (surprises) process.exit(1);
for (const [name, file, from, to] of copies) {
  const original = readFileSync(join(dir, file), 'utf8');
  if (original.split(from).length !== 2) throw Error(`not found once: ${name}`);
  writeFileSync(join(dir, file), original.replace(from, () => to));
  const result = run(dir), failed = result.stdout.match(/^ℹ fail (\d+)/m)?.[1] ?? result.stdout.match(/^# fail (\d+)/m)?.[1];
  if (result.status === 0) surprises++;
  console.log(`${name}: ${result.status === 0 ? 'NOT CAUGHT' : `caught, ${failed} tests fail`}`);
  writeFileSync(join(dir, file), original);
}
console.log(`${copies.length} weakened copies, ${surprises} surprises`);
process.exitCode = surprises ? 1 : 0;
