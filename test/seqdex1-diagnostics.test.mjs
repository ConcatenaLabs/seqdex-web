// The rows of the verification panel: what passes, what each fault turns red, and that a check that did
// not run is never counted as passed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bytesToHex, encodeDisclosurePayload, hexToBytes, readStrippedTransaction, readTransaction, reverseBytes } from '../shared/light-verify.js';
import { countRows, diagnose } from '../shared/seqdex1-diagnostics.js';
import { DRIP, fundingTx } from '../e2e/support/funding.mjs';

const TX = fundingTx();
const PEERS = ['https://a.example', 'https://b.example', 'https://c.example'];
const endpoints = (urls = PEERS) => ({ sequentiaEsplora: urls, bitcoinEsplora: [], isTestnet: true });
// Esploras that answer for `tx`; `change(host, path, answer)` may answer otherwise.
function esplora(tx, change = (host, path, a) => a) {
  return async (url) => {
    const u = new URL(url), a = change(u.host[0], u.pathname, tx.answers[u.pathname]);
    return a === undefined ? new Response('not found', { status: 404 }) : new Response(typeof a === 'string' ? a : JSON.stringify(a));
  };
}
const run = (tx, { change, urls, drip = DRIP, id = tx.txid } = {}) => diagnose(id, { endpoints: endpoints(urls), fetchFn: esplora(tx, change), dripScript: drip });
const states = (rows) => Object.fromEntries(rows.map((r) => [r.key, r.state]));
const codeOf = (rows, key) => rows.find((r) => r.key === key).code;
const GOOD = { inclusion: 'pass', finality: 'skip', transaction: 'pass', disclosure: 'pass', covenant: 'pass', payout: 'pass', policy: 'pass', completion: 'skip' };

test('a whole transaction reads to its id, its outputs and its witnesses', () => {
  const t = readTransaction(TX.hex);
  assert.equal(bytesToHex(reverseBytes(t.txid)), TX.txid);
  assert.deepEqual([t.inputCount, t.outputs.length, t.witnesses.length, t.witnesses[0].length], [1, 2, 1, 3]);
  assert.equal(bytesToHex(t.witnesses[0][1]), TX.tapscript);
  assert.deepEqual(readStrippedTransaction(t.strippedTx), { inputCount: t.inputCount, outputs: t.outputs });
  // Without witnesses it is the same transaction, and the reader of stripped ones still refuses a flag.
  assert.deepEqual([bytesToHex(readTransaction(t.strippedTx).txid), readTransaction(t.strippedTx).witnesses], [bytesToHex(t.txid), []]);
  const malformed = { code: 'TX_MALFORMED' };
  assert.throws(() => readStrippedTransaction(TX.hex), malformed);
  for (let n = 2; n < TX.hex.length; n += 2) assert.throws(() => readTransaction(TX.hex.slice(0, -n)), malformed);
  assert.throws(() => readTransaction(TX.hex + '00'), malformed);
  assert.throws(() => readTransaction(TX.hex.slice(0, 8) + '02' + TX.hex.slice(10)), malformed);
});

test('a sound order passes every check that runs, and the others say they did not', async () => {
  const rows = await run(TX);
  assert.deepEqual(states(rows), GOOD);
  assert.deepEqual(countRows(rows), { pass: 6, fail: 0, skip: 2 });
  assert.match(rows[0].detail, /Block 12345, from 3 independent peers; its Bitcoin anchor 143437 was not checked/);
  assert.match(rows.find((r) => r.key === 'disclosure').detail, /^order, output 0; (01){32} for (02){32} at 3\/2, 5 bps$/);
  // Without a drip script nothing is said of the fee.
  assert.deepEqual(states(await run(TX, { drip: '' })), { ...GOOD, policy: 'skip' });
  assert.match((await run(TX, { urls: PEERS.slice(0, 1) }))[0].detail, /from 1 peer;/);
});

test('each fault turns its own check red, and no other', async () => {
  const cases = [
    ['another covenant script', fundingTx({ script: hexToBytes('5120' + '77'.repeat(32)) }), { covenant: 'SEQDEX1_FUNDING_OUTPUT' }],
    ['less than the minimum lot', fundingTx({ value: 1999 }), { covenant: 'SEQDEX1_FUNDING_OUTPUT' }],
    ['a fee under the floor', fundingTx({ feeBps: 4 }), { policy: 'SEQDEX1_FEE_BPS' }],
    ['a minimum lot that owes no fee', fundingTx({ minLot: 2 }), { policy: 'SEQDEX1_MIN_LOT' }],
  ];
  for (const [name, tx, faults] of cases) {
    const rows = await run(tx);
    assert.deepEqual(states(rows), { ...GOOD, ...Object.fromEntries(Object.keys(faults).map((k) => [k, 'fail'])) }, name);
    for (const [key, code] of Object.entries(faults)) assert.equal(codeOf(rows, key), code, name);
  }
  const fees = await run(TX, { drip: '5120' + 'ee'.repeat(32) });
  assert.deepEqual([states(fees).policy, codeOf(fees, 'policy')], ['fail', 'SEQDEX1_FEE_SCRIPT']);
});

test('a transaction with no disclosure, or a broken one, has nothing else judged from it', async () => {
  const rest = { disclosure: 'fail', covenant: 'skip', payout: 'skip', policy: 'skip' };
  const none = await run(fundingTx({ witness: [new Uint8Array(64)] }));
  assert.deepEqual([states(none), codeOf(none, 'disclosure')], [{ ...GOOD, ...rest }, 'SEQDEX1_ABSENT']);
  // The mark is there, under another leaf version: the reason is that one's.
  const other = await run(fundingTx({ witness: [new Uint8Array(64), hexToBytes(TX.tapscript), Uint8Array.from([0xc0, ...new Uint8Array(32)])] }));
  assert.deepEqual([states(other), codeOf(other, 'disclosure')], [{ ...GOOD, ...rest }, 'SEQDEX1_LEAF_VERSION']);
});

test('peers that lie, differ or fail are not believed', async () => {
  const noTx = { transaction: 'fail', disclosure: 'skip', covenant: 'skip', payout: 'skip', policy: 'skip' };
  const isHex = (path) => path.endsWith('/hex');
  const swapped = fundingTx({ value: 600000 }).hex;
  // One flips a byte of the signature, which the id does not commit to.
  const at = TX.hex.indexOf('09'.repeat(64)), tampered = TX.hex.slice(0, at) + '08' + TX.hex.slice(at + 2);
  for (const [name, change, code] of [
    ['one gives another witness', (h, p, a) => (isHex(p) && h === 'b' ? tampered : a), 'PEER_DISAGREEMENT'],
    ['all give another transaction', (h, p, a) => (isHex(p) ? swapped : a), 'OFFER_TXID_INVALID'],
    ['one does not answer', (h, p, a) => (isHex(p) && h === 'c' ? undefined : a), null],
    ['all give a page', (h, p, a) => (isHex(p) ? '<html>' : a), null],
  ]) {
    const rows = await run(TX, { change });
    assert.deepEqual([states(rows), codeOf(rows, 'transaction')], [{ ...GOOD, ...noTx }, code], name);
  }
  const unproven = await run(TX, { change: (h, p, a) => (p.endsWith('/merkle-proof') ? { ...a, merkle: ['55'.repeat(32)] } : a) });
  assert.deepEqual(states(unproven), { ...GOOD, inclusion: 'fail' });
  const nobody = await run(TX, { urls: [] });
  assert.deepEqual(states(nobody), { ...GOOD, ...noTx, inclusion: 'fail' });
});

test('a disclosure by itself is read, as its payload or its tapscript, and its output is not judged', async () => {
  const offline = { inclusion: 'skip', finality: 'skip', transaction: 'skip', disclosure: 'pass', covenant: 'skip', payout: 'pass', policy: 'pass', completion: 'skip' };
  const quiet = { fetchFn: () => assert.fail('a request was made'), dripScript: DRIP };
  for (const hex of [TX.tapscript, bytesToHex(encodeDisclosurePayload(TX.terms)), '  ' + TX.tapscript.toUpperCase() + '\n']) assert.deepEqual(states(await diagnose(hex, quiet)), offline);
  const broken = await diagnose(TX.tapscript.slice(0, -2), quiet);
  assert.deepEqual([states(broken).disclosure, states(broken).payout, codeOf(broken, 'disclosure')], ['fail', 'skip', 'SEQDEX1_SCRIPT_FORM']);
  for (const text of ['', 'xyz', '0x12', 'abc', null]) await assert.rejects(diagnose(text, quiet), /Enter a transaction id/);
  await assert.rejects(diagnose(TX.tapscript, { ...quiet, dripScript: 'zz' }), /drip script is not hex/);
});
