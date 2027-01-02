// The rows of the verification panel: what passes, what each fault turns red, and that a check that did
// not run is never counted as passed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bytesToHex, encodeDisclosurePayload, hexToBytes, readStrippedTransaction, readTransaction, reverseBytes } from '../shared/light-verify.js';
import { countRows, diagnose, diagnoseDisclosure, disclosuresOf } from '../shared/seqdex1-diagnostics.js';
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

// What a transaction that is in no block leaves of them.
const UNCOUNTED = { disclosure: 'skip', covenant: 'skip', payout: 'skip', policy: 'skip' };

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
    ['a minimum lot that owes no fee', fundingTx({ minLot: 2 }), { covenant: 'SEQDEX1_MIN_LOT', policy: 'SEQDEX1_MIN_LOT' }],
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
    ['one does not know it', (h, p, a) => (isHex(p) && h === 'c' ? undefined : a), 'PEER_DISAGREEMENT'],
    ['none knows it', (h, p, a) => (isHex(p) ? undefined : a), 'RESOURCE_NOT_CONFIRMED'],
    ['one gives a page', (h, p, a) => (isHex(p) && h === 'c' ? '<html>' : a), 'INSUFFICIENT_PEER_QUORUM'],
    ['all give a page', (h, p, a) => (isHex(p) ? '<html>' : a), 'INSUFFICIENT_PEER_QUORUM'],
  ]) {
    const rows = await run(TX, { change });
    assert.deepEqual([states(rows), codeOf(rows, 'transaction')], [{ ...GOOD, ...noTx }, code], name);
  }
  const unproven = await run(TX, { change: (h, p, a) => (p.endsWith('/merkle-proof') ? { ...a, merkle: ['55'.repeat(32)] } : a) });
  assert.deepEqual(states(unproven), { ...GOOD, ...UNCOUNTED, inclusion: 'fail' });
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

test('what a witness says is not counted until its transaction is in a block', async () => {
  const pending = (h, p, a) => (p.endsWith('/status') ? { confirmed: false } : a);
  const rows = await run(TX, { change: pending });
  assert.deepEqual(states(rows), { ...GOOD, ...UNCOUNTED, inclusion: 'fail' });
  assert.deepEqual(countRows(rows), { pass: 1, fail: 1, skip: 6 });
  assert.match(rows.find((r) => r.key === 'disclosure').detail, /^Not counted, .* order, output 0;/);
  // What fails, fails all the same.
  assert.deepEqual(states(await run(fundingTx({ value: 1999 }), { change: pending })), { ...GOOD, ...UNCOUNTED, inclusion: 'fail', covenant: 'fail' });
});

test('the bytes come from the peers the quorum takes, and from no address that is none', async () => {
  const asked = [];
  const ask = (given) => diagnose(TX.txid, { endpoints: { ...endpoints(), ...given }, dripScript: DRIP, fetchFn: async (url, init) => { asked.push(url); return esplora(TX)(url, init); } });
  const code = async (given) => codeOf(await ask(given), 'transaction');
  assert.equal(await code({ sequentiaEsplora: ['http://a.example', ...PEERS] }), 'INVALID_ENDPOINT_URL');
  assert.equal(await code({ sequentiaEsplora: ['https://u:p@a.example', ...PEERS] }), 'INVALID_ENDPOINT_URL');
  assert.deepEqual(asked, []);
  // Two hosts do where the person did not ask for the full quorum, and one host is not three.
  assert.equal(await code({ sequentiaEsplora: PEERS.slice(0, 2) }), null);
  assert.equal(await code({ sequentiaEsplora: PEERS.slice(0, 2), requireFullQuorum: true }), 'INSUFFICIENT_PEER_QUORUM');
  assert.equal(await code({ sequentiaEsplora: ['https://a.example', 'https://a.example/x', 'https://a.example./y'], requireFullQuorum: true }), 'INSUFFICIENT_PEER_QUORUM');
  assert.ok(asked.every((u) => u.startsWith('https://')));
});

test('an answer longer than any transaction is given up, whatever length it says', async () => {
  const hexOf = (make) => async (url) => (new URL(url).pathname.endsWith('/hex') ? make() : esplora(TX)(url));
  let sent = 0;
  const endless = () => new Response(new ReadableStream({ pull(c) { sent += 1 << 20; c.enqueue(new Uint8Array(1 << 20).fill(0x61)); } }));
  const announced = () => new Response('ab', { headers: { 'content-length': '9000000' } });
  const unstreamed = () => ({ ok: true, status: 200, text: async () => 'ab'.repeat(4_000_002) });
  for (const make of [endless, announced, unstreamed]) {
    const rows = await diagnose(TX.txid, { endpoints: endpoints(PEERS.slice(0, 1)), fetchFn: hexOf(make), dripScript: DRIP });
    assert.match(rows.find((r) => r.key === 'transaction').detail, /longer than any transaction/, make.name);
  }
  assert.ok(sent < 16 << 20, `${sent} bytes were taken`);
  assert.equal(states(await diagnose(TX.txid, { endpoints: endpoints(), fetchFn: hexOf(() => new Response(TX.hex + '\n')), dripScript: DRIP })).transaction, 'pass');
});

test('each way of a pool is checked by itself', async () => {
  const covenant = async (pool, over = {}) => (await run(fundingTx({ pool, ...over }))).find((r) => r.key === 'covenant');
  const DRY = 500000 - 1999;            // leaves less than the minimum lot above the reserve
  for (const [name, pool, over, state, words] of [
    ['both', {}, {}, 'pass', /It can sell\. It can buy\.$/],
    ['nothing left to sell', { reserveBase: DRY }, {}, 'pass', /It cannot sell \(SEQDEX1_POOL_DEPTH: .*\)\. It can buy\.$/],
    ['less than a lot in all', {}, { value: 1999 }, 'pass', /It cannot sell \(SEQDEX1_FUNDING_OUTPUT: .*\)\. It can buy\.$/],
    ['nothing left to buy with', { reserveQuote: 500000 }, {}, 'pass', /It can sell\. It cannot buy \(SEQDEX1_POOL_DEPTH: .*\)\.$/],
    ['neither', { reserveBase: DRY, reserveQuote: 500000 }, {}, 'fail', /It cannot sell .* It cannot buy /],
    ['no bid', { bidNum: 0 }, {}, 'pass', /It can sell\. It has no bid\.$/],
    ['no bid, and nothing to sell', { bidNum: 0, reserveBase: DRY }, {}, 'fail', /It cannot sell .* It has no bid\.$/],
    ['another script', {}, { script: hexToBytes('5120' + '77'.repeat(32)) }, 'fail', /SEQDEX1_FUNDING_OUTPUT.*SEQDEX1_FUNDING_OUTPUT/],
  ]) {
    const r = await covenant(pool, over);
    assert.equal(r.state, state, `${name}: ${r.detail}`);
    assert.match(r.detail, words, name);
  }
  assert.deepEqual(states(await run(fundingTx({ pool: {} }))), { ...GOOD, payout: 'skip' });
});

test('a disclosure whose form or terms do not hold is refused before anything is judged from it', () => {
  const pool = fundingTx({ pool: {} }).terms, refused = { disclosure: 'fail', covenant: 'skip', payout: 'skip', policy: 'skip' };
  const outputs = readTransaction(TX.hex).outputs, sameAsset = fundingTx({ assetB: new Uint8Array(32).fill(1) }).terms;
  for (const [d, code] of [[null, 'SEQDEX1_INPUT'], [{ ...TX.terms, pairVout: 1 }, 'SEQDEX1_PAIR_VOUT'], [{ ...pool, pairVout: 0 }, 'SEQDEX1_PAIR_VOUT'], [sameAsset, 'SEQDEX1_TERMS'], [fundingTx({ minLot: 0 }).terms, 'SEQDEX1_TERMS']]) {
    const rows = diagnoseDisclosure(d, { outputs, dripScript: hexToBytes(DRIP) });
    assert.deepEqual([states(rows), codeOf(rows, 'disclosure')], [refused, code]);
  }
  // A minimum lot that owes no fee fails with no transaction and no drip script to judge it by.
  for (const d of [fundingTx({ minLot: 2 }).terms, fundingTx({ minLot: 1999, pool: {} }).terms]) {
    const rows = diagnoseDisclosure(d);
    assert.deepEqual([states(rows).covenant, codeOf(rows, 'covenant')], ['fail', 'SEQDEX1_MIN_LOT']);
  }
  assert.equal(states(diagnoseDisclosure(TX.terms)).covenant, 'skip');
  // Outputs that are no list are not read as if they were.
  assert.equal(codeOf(diagnoseDisclosure(TX.terms, { outputs: { 0: outputs[0], length: 1 } }), 'covenant'), 'SEQDEX1_INPUT');
});

test('a coinbase carries no disclosure, and a flag without a witness is no transaction', async () => {
  const first = await run(fundingTx({ first: true }));
  assert.deepEqual([states(first), codeOf(first, 'disclosure')], [{ ...GOOD, ...UNCOUNTED, disclosure: 'fail' }, 'TX_FUNDING']);
  const bare = fundingTx({ witness: [] });
  assert.equal(codeOf(await run(bare), 'transaction'), 'TX_MALFORMED');
});

test('every input that carries the mark is answered for', async () => {
  const good = [new Uint8Array(64).fill(9), hexToBytes(TX.tapscript), Uint8Array.from([0xc4, ...new Uint8Array(32).fill(5)])];
  const other = [good[0], hexToBytes(fundingTx({ pool: {} }).tapscript), good[2]];
  const broken = [good[0], good[1], Uint8Array.from([0xc0, ...new Uint8Array(32)])], plain = [new Uint8Array(64)];
  const all = async (...witnesses) => (await run(fundingTx({ witnesses }))).filter((r) => r.key === 'disclosure').map((r) => [r.state, r.code, r.detail.slice(0, 8)]);
  assert.deepEqual(await all(plain, good), [['pass', null, 'order, o']]);
  assert.deepEqual(await all(good, broken, plain), [['pass', null, 'Input 0:'], ['fail', 'SEQDEX1_LEAF_VERSION', 'Input 1:']]);
  // Two that claim one output: neither is taken at its word, a pool's second output included.
  const twice = ['fail', 'SEQDEX1_DUPLICATE_OUTPUT'];
  assert.deepEqual(await all(good, good), [[...twice, 'Input 0:'], [...twice, 'Input 1:']]);
  assert.deepEqual(await all(good, other, broken), [[...twice, 'Input 0:'], [...twice, 'Input 1:'], ['fail', 'SEQDEX1_LEAF_VERSION', 'Input 2:']]);
  assert.deepEqual(disclosuresOf([plain, good]).map((f) => [f.input, f.disclosure.vout, f.error]), [[1, 0, null]]);
  assert.throws(() => disclosuresOf([plain, []]), { code: 'SEQDEX1_ABSENT' });
});

test('an output claimed by many inputs is refused to each of them, in few words', () => {
  const good = [new Uint8Array(64).fill(9), hexToBytes(TX.tapscript), Uint8Array.from([0xc4, ...new Uint8Array(32).fill(5)])];
  const said = (n) => {
    const found = disclosuresOf(Array(n).fill(good));
    assert.deepEqual(found.map((f) => f.input), Array.from({ length: n }, (_, i) => i));
    assert.ok(found.every((f) => f.error.code === 'SEQDEX1_DUPLICATE_OUTPUT'));
    const [message, ...others] = new Set(found.map((f) => f.error.message));
    assert.deepEqual(others, []);
    return message;
  };
  assert.equal(said(2), 'Output 0 is claimed by inputs 0 and 1');
  assert.equal(said(4), 'Output 0 is claimed by inputs 0 and 1 and 2 and 3');
  assert.equal(said(5), 'Output 0 is claimed by inputs 0 and 1 and 2 and 3 and 1 more');
  assert.equal(said(2000), 'Output 0 is claimed by inputs 0 and 1 and 2 and 3 and 1996 more');
});
