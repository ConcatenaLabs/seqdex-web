// The vectors and tables of pkg/seqdex1 and pkg/lightverify in the seqdex daemon, on the site's port.
//   vectors/seqdex1-template-vectors.json  pkg/seqdex1/testdata/template_vectors.json, unchanged
//   vectors/seqdex1-golden.json            what the Go packages compute from their own test fixtures
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import {
  VerificationError, bytesToHex, compactBitsToTarget, hexToBytes, sha256, sha256d,
} from '../shared/light-verify.js';
import * as lightVerify from '../shared/light-verify.js';
import * as seqdex1 from '../shared/seqdex1-verify.js';
import {
  FINALITY_BLS_DST, QUORUM_CONSENSUS, QUORUM_TWO_THIRDS, TEMPLATE_ORDER, TEMPLATE_POOL, TEMPLATE_ROUND_ORDER,
  buildDisclosureTapscript, canonicalCmr, checkAnchorDepth, comparePrice, decodeTapData, deriveCovenantOutput,
  encodeDisclosurePayload, finalityDigest, finalityQuorum, parseAnchor, parseDisclosurePayload,
  parseDisclosureTapscript, parseDisclosureWitness, parseSequentiaHeaderPreimage, readDisclosure, readStrippedTransaction, readTransaction,
  sortFundedOffers, sortUnfundedOffers, tapDataLength, taprootOutputKey, validateDisclosure, validateTapData,
  verifyBitcoinChainToTip, verifyBitcoinPeers, verifyFinality, verifyFundingOutput, verifyMakerPayout, verifyMerkleBranch,
  verifyOrderOffer, verifySequentiaPeers, verifySwapSnapshot, walkOrderBook,
} from '../shared/seqdex1-verify.js';

const readJson = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const TEMPLATE_VECTORS = readJson('./vectors/seqdex1-template-vectors.json');
const GOLDEN = readJson('./vectors/seqdex1-golden.json');

const MAX_U32 = 0xffffffff;
const MAX_U64 = (1n << 64n) - 1n;
const NUMS = hexToBytes('50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0');
const ALL_TEMPLATES = [TEMPLATE_ORDER, TEMPLATE_POOL, TEMPLATE_ROUND_ORDER];

// ---- Helpers ----

const cat = (...parts) => Uint8Array.from(parts.flatMap((p) => [...(typeof p === 'number' ? [p] : p)]));
const fill = (byte, n = 32) => new Uint8Array(n).fill(byte);
// A 32-byte hash that starts with the given bytes.
const hash = (...head) => cat(head, fill(0, 32 - head.length));
const ascii = (s) => new TextEncoder().encode(s);
const be8 = (v) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setBigUint64(0, BigInt(v), false);
  return b;
};
const le4 = (v) => {
  const b = new Uint8Array(4);
  new DataView(b.buffer).setUint32(0, v, true);
  return b;
};
const changed = (bytes, at, value) => {
  const b = Uint8Array.from(bytes);
  b[at] = value;
  return b;
};
// A copy in which nothing is shared, unlike structuredClone's, so that an edit changes one place only.
const detached = (v) => (v instanceof Uint8Array ? Uint8Array.from(v)
  : Array.isArray(v) ? v.map(detached)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, detached(x)])) : v);
const xonly = (n) => hexToBytes(GOLDEN.keyOnly[n - 1].internalKey);
const keyOnlySpk = (n) => cat(0x51, 32, hexToBytes(GOLDEN.keyOnly[n - 1].outputKey));

// A small seeded generator, so that a failure repeats.
function random(seed) {
  let a = seed;
  return (n) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % n;
  };
}
function shuffled(list, next) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = next(i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const refuses = (name, code, fn) => assert.throws(fn, (e) => {
  assert.ok(e instanceof VerificationError, `${name}: threw ${e}`);
  assert.equal(e.code, code, `${name}: ${e.message}`);
  return true;
}, `${name}: accepted`);
const check = (name, code, fn) => (code ? refuses(name, code, fn) : assert.doesNotThrow(fn, name));

const P2WPKH = cat(0x00, 20, fill(0xab, 20));
const DRIP = cat(0x51, 32, fill(0xdd));
const POLICY = { dripScript: DRIP };

const goodTerms = () => ({
  a: fill(1), b: fill(2), num: 3, den: 2, bidNum: 1, bidDen: 1, minLot: 2000, payout: P2WPKH, feeBps: 5, drip: DRIP,
});

function leafOf(id, m) {
  const key = fill(7);
  const middle = id === TEMPLATE_POOL
    ? [...[m.bidNum, m.bidDen, m.num, m.den, m.minLot, 1, 1].map(be8), key]
    : [...[m.num, m.den, m.minLot].map(be8), sha256(m.payout), [0, 0, 4, 0xb0], key, id === TEMPLATE_ROUND_ORDER ? key : []];
  return cat(m.a, m.b, ...middle, be8(m.feeBps), sha256(m.drip));
}

function disclosure(id, over = {}) {
  const pool = id === TEMPLATE_POOL;
  return {
    vout: 1,
    pairVout: pool ? 2 : 255,
    template: id,
    tapData: leafOf(id, goodTerms()),
    makerPayoutSpk: pool ? new Uint8Array(0) : P2WPKH,
    optionalKey: null,
    ...over,
  };
}

const plain = (d) => ({ ...d, tapData: bytesToHex(d.tapData), makerPayoutSpk: bytesToHex(d.makerPayoutSpk), optionalKey: d.optionalKey && bytesToHex(d.optionalKey) });

// ---- Module shape ----

test('either module can be loaded first, and light-verify re-exports the whole of seqdex1-verify', () => {
  for (const order of [['light-verify', 'seqdex1-verify'], ['seqdex1-verify', 'light-verify']]) {
    const urls = order.map((n) => new URL(`../shared/${n}.js`, import.meta.url).href);
    const script = `await import(${JSON.stringify(urls[0])}); const m = await import(${JSON.stringify(urls[1])});
      process.stdout.write(typeof m.verifySwapSnapshot);`;
    assert.equal(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }), 'function');
  }
  for (const [name, value] of Object.entries(seqdex1)) assert.equal(lightVerify[name], value, name);
});

// ---- Templates, CMR and TapData ----

test('template vectors: every published leaf decodes to its parameters and derives its script', () => {
  assert.equal(TEMPLATE_VECTORS.templates.length, 3);
  const drip = bytesToHex(sha256(hexToBytes(TEMPLATE_VECTORS.drip_script)));
  let defaultDrip = 0;
  for (const tm of TEMPLATE_VECTORS.templates) {
    assert.equal(canonicalCmr(tm.template_id), tm.cmr);
    for (const [i, v] of tm.vectors.entries()) {
      const name = `${tm.name} ${i}`;
      const p = v.params;
      const num = (k) => BigInt(`0x${p[k]}`);
      const pool = tm.template_id === TEMPLATE_POOL;
      const rate = pool ? 'ASK' : tm.template_id === TEMPLATE_ROUND_ORDER ? 'LIMIT' : 'RATE';
      assert.equal(v.tapdata.length / 2, tapDataLength(tm.template_id), name);
      assert.equal(bytesToHex(deriveCovenantOutput(tm.cmr, v.tapdata).scriptPubKey), v.script_pubkey, name);
      const t = decodeTapData(tm.template_id, v.tapdata);
      assert.deepEqual({
        ...t,
        assetA: bytesToHex(t.assetA), assetB: bytesToHex(t.assetB), feeScript: bytesToHex(t.feeScript),
        makerHash: t.makerHash && bytesToHex(t.makerHash), makerKey: bytesToHex(t.makerKey),
      }, {
        template: tm.template_id,
        assetA: pool ? p.BASE : p.ASSET_A, assetB: pool ? p.QUOTE : p.ASSET_B,
        rateNum: num(`${rate}_NUM`), rateDen: num(`${rate}_DEN`),
        bidNum: pool ? num('BID_NUM') : 0n, bidDen: pool ? num('BID_DEN') : 0n,
        minLot: num('MIN_LOT'),
        reserveBase: pool ? num('RESERVE_BASE') : 0n, reserveQuote: pool ? num('RESERVE_QUOTE') : 0n,
        makerHash: pool ? null : p.MAKER, makerKey: pool ? p.MAKER_KEY : p.REFUND_KEY,
        feeBps: num('FEE_BPS'), feeScript: p.FEE_SCRIPT,
      }, name);
      if (p.FEE_SCRIPT === drip) defaultDrip += 1;
    }
  }
  assert.ok(defaultDrip > 0, 'no vector pays the published drip script');
});

// ---- SEQDEX1 payload ----

test('payload: golden disclosures encode and parse as the Go codec does', () => {
  for (const v of GOLDEN.disclosures) {
    assert.equal(bytesToHex(encodeDisclosurePayload(v.terms)), v.payload);
    assert.deepEqual(plain(parseDisclosurePayload(v.payload)), v.terms);
    assert.equal(bytesToHex(buildDisclosureTapscript(v.terms, v.discloser)), v.tapscript);
    const { disclosure: d, discloser } = parseDisclosureTapscript(v.tapscript);
    assert.deepEqual(plain(d), v.terms);
    assert.equal(bytesToHex(discloser), v.discloser);
  }
});

test('payload: round trip, layout and no aliasing', () => {
  for (const id of ALL_TEMPLATES) {
    const ds = [disclosure(id)];
    if (id !== TEMPLATE_POOL) ds.push(disclosure(id, { makerPayoutSpk: cat(0x51, 32, fill(9)), optionalKey: xonly(3), vout: 0 }));
    for (const d of ds) {
      // A Buffer shares its memory with its slices; what was parsed must not.
      const b = Buffer.from(encodeDisclosurePayload(d));
      const got = parseDisclosurePayload(b);
      assert.deepEqual(plain(got), plain(d));
      assert.deepEqual(encodeDisclosurePayload(got), Uint8Array.from(b));
      b.fill(0xee);
      assert.deepEqual(plain(got), plain(d));
    }
  }
  const d = disclosure(TEMPLATE_ORDER, { optionalKey: xonly(3) });
  assert.deepEqual(
    encodeDisclosurePayload(d),
    cat(ascii('SEQDEX1'), 1, 0xff, 1, d.tapData, 22, P2WPKH, xonly(3)),
  );
});

test('payload: refusals', () => {
  const good = encodeDisclosurePayload(disclosure(TEMPLATE_ORDER));
  const spkAt = 10 + 196;
  const add = (n, v) => cat(good, fill(v, n));
  const pool = encodeDisclosurePayload(disclosure(TEMPLATE_POOL));
  const poolWith = (...tail) => cat(pool.slice(0, -1), ...tail);
  for (const [name, b, code] of [
    ['empty', [], 'SEQDEX1_TRUNCATED'],
    ['magic only', good.slice(0, 7), 'SEQDEX1_TRUNCATED'],
    ['wrong magic', changed(good, 6, 0x32), 'SEQDEX1_MAGIC'],
    ['lower case magic', changed(good, 0, 0x73), 'SEQDEX1_MAGIC'],
    ['template 0', changed(good, 9, 0), 'SEQDEX1_TEMPLATE'],
    ['template 4', changed(good, 9, 4), 'SEQDEX1_TEMPLATE'],
    ["another template's length", changed(good, 9, TEMPLATE_ROUND_ORDER), 'SEQDEX1_TRUNCATED'],
    ['no spk_len', good.slice(0, spkAt), 'SEQDEX1_TRUNCATED'],
    ['short TapData', good.slice(0, spkAt - 1), 'SEQDEX1_TRUNCATED'],
    ['short script', good.slice(0, -1), 'SEQDEX1_TRUNCATED'],
    ['spk_len one over', changed(good, spkAt, 23), 'SEQDEX1_TRUNCATED'],
    ['spk_len 255', changed(good, spkAt, 255), 'SEQDEX1_TRUNCATED'],
    ['spk_len one under', changed(good, spkAt, 21), 'SEQDEX1_PAYOUT_LENGTH'],
    ['spk_len 0 on an order', changed(good, spkAt, 0), 'SEQDEX1_PAYOUT_LENGTH'],
    ['no script on an order', changed(good, spkAt, 0).slice(0, spkAt + 1), 'SEQDEX1_PAYOUT_PRESENCE'],
    ['one trailing byte', add(1, 1), 'SEQDEX1_PAYOUT_LENGTH'],
    ['31-byte key', add(31, 1), 'SEQDEX1_PAYOUT_LENGTH'],
    ['33-byte key', add(33, 1), 'SEQDEX1_PAYOUT_LENGTH'],
    ['zero key', add(32, 0), 'SEQDEX1_ZERO_KEY'],
    ['oversized', add(451 - good.length, 1), 'SEQDEX1_OVERSIZED'],
    ['pair on an order', changed(good, 8, 2), 'SEQDEX1_PAIR_VOUT'],
    ['pool pairs with itself', changed(pool, 8, pool[7]), 'SEQDEX1_PAIR_VOUT'],
    ['pool without a pair', changed(pool, 8, 255), 'SEQDEX1_PAIR_VOUT'],
    ['pool with a script', poolWith(22, P2WPKH), 'SEQDEX1_PAYOUT_PRESENCE'],
    ['pool with a key', poolWith(0, fill(1)), 'SEQDEX1_PAYOUT_PRESENCE'],
  ]) refuses(name, code, () => parseDisclosurePayload(Uint8Array.from(b)));

  for (const input of [null, undefined, 7, {}, 'zz', 'abc']) {
    refuses(`input ${input}`, 'SEQDEX1_INPUT', () => parseDisclosurePayload(input));
  }
  for (const id of ALL_TEMPLATES) {
    const b = encodeDisclosurePayload(disclosure(id));
    for (let n = 0; n < b.length; n++) {
      assert.throws(() => parseDisclosurePayload(b.slice(0, n)), VerificationError, `template ${id}: prefix of ${n}`);
    }
  }
});

test('payload: encoder refusals', () => {
  for (const [name, id, over, code] of [
    ['template', TEMPLATE_ORDER, { template: 9 }, 'SEQDEX1_TEMPLATE'],
    ['TapData', TEMPLATE_ORDER, { tapData: fill(1, 195) }, 'SEQDEX1_TAPDATA_LENGTH'],
    ['pair', TEMPLATE_ORDER, { pairVout: 0 }, 'SEQDEX1_PAIR_VOUT'],
    ['no script', TEMPLATE_ORDER, { makerPayoutSpk: null }, 'SEQDEX1_PAYOUT_PRESENCE'],
    ['pool pair', TEMPLATE_POOL, { pairVout: 1 }, 'SEQDEX1_PAIR_VOUT'],
    ['pool script', TEMPLATE_POOL, { makerPayoutSpk: P2WPKH }, 'SEQDEX1_PAYOUT_PRESENCE'],
    ['pool key', TEMPLATE_POOL, { optionalKey: hash(1) }, 'SEQDEX1_PAYOUT_PRESENCE'],
    ['vout', TEMPLATE_ORDER, { vout: 256 }, 'SEQDEX1_INPUT'],
  ]) refuses(name, code, () => encodeDisclosurePayload(disclosure(id, over)));
});

test('payload: 450 bytes pass and 451 do not, on both sides of the codec', () => {
  const of = (spkLen) => disclosure(TEMPLATE_ROUND_ORDER, { optionalKey: hash(1), makerPayoutSpk: fill(0, spkLen) });
  const most = 450 - 10 - 228 - 1 - 32;
  const b = encodeDisclosurePayload(of(most));
  assert.equal(b.length, 450);
  assert.equal(parseDisclosurePayload(b).makerPayoutSpk.length, most);
  refuses('451 bytes', 'SEQDEX1_OVERSIZED', () => encodeDisclosurePayload(of(most + 1)));
  refuses('a script longer than its length byte', 'SEQDEX1_OVERSIZED', () => encodeDisclosurePayload(of(300)));
});

test('payload: whatever the parser accepts, the encoder writes back byte for byte', () => {
  const next = random(1);
  const bases = ALL_TEMPLATES.map((id) => encodeDisclosurePayload(disclosure(id)));
  let accepted = 0;
  for (let i = 0; i < 9000; i++) {
    let b = bases[i % 3];
    for (let n = next(3) + 1; n > 0; n--) {
      const kind = next(4);
      if (kind === 0) b = b.slice(0, next(b.length + 1));
      else if (kind === 1) b = cat(b, fill(0, next(40)));
      else if (b.length) b = changed(b, next(b.length), next(256));
    }
    let d;
    try { d = parseDisclosurePayload(b); } catch (e) {
      assert.ok(e instanceof VerificationError, String(e));
      continue;
    }
    accepted += 1;
    assert.deepEqual(encodeDisclosurePayload(d), b);
  }
  assert.ok(accepted > 200, `only ${accepted} mutations accepted`);
});

// ---- Tapscript and witness ----

test('tapscript: minimal pushes at both widths, and the boundary between them', () => {
  const long = disclosure(TEMPLATE_ROUND_ORDER, { optionalKey: xonly(3) });
  for (const [name, d, prefix] of [
    ['PUSHDATA1', disclosure(TEMPLATE_ORDER), (n) => [0x4c, n]],
    ['PUSHDATA2', long, (n) => [0x4d, n & 0xff, n >> 8]],
    ['pool', disclosure(TEMPLATE_POOL), (n) => [0x4c, n]],
  ]) {
    const p = encodeDisclosurePayload(d);
    const s = buildDisclosureTapscript(d, xonly(5));
    assert.deepEqual(s, cat(prefix(p.length), p, 0x75, 0x20, xonly(5), 0xac), name);
    const got = parseDisclosureTapscript(s);
    assert.deepEqual(got.discloser, xonly(5), name);
    assert.deepEqual(plain(got.disclosure), plain(d), name);
  }
  for (const [n, opcode] of [[255, 0x4c], [256, 0x4d]]) {
    const s = buildDisclosureTapscript(disclosure(TEMPLATE_ROUND_ORDER, { makerPayoutSpk: fill(0, n - 10 - 228 - 1) }), xonly(5));
    assert.equal(s[0], opcode);
    parseDisclosureTapscript(s);
  }
});

test('tapscript: refusals', () => {
  const p = encodeDisclosurePayload(disclosure(TEMPLATE_ORDER));
  const key = xonly(5);
  const push = cat(0x4c, p.length, p);
  const tail = cat(0x75, 0x20, key, 0xac);
  const good = cat(push, tail);
  parseDisclosureTapscript(good);
  const offCurve = cat(fill(0, 31), 5); // x = 5 is on no point of the curve
  const over = cat(p, fill(0, 451 - p.length));
  for (const [name, s, code] of [
    ['empty', [], 'SEQDEX1_SCRIPT_FORM'],
    ['payload by PUSHDATA2', cat(0x4d, p.length, 0, p, tail), 'SEQDEX1_NON_MINIMAL_PUSH'],
    ['payload by PUSHDATA4', cat(0x4e, p.length, 0, 0, 0, p, tail), 'SEQDEX1_NON_MINIMAL_PUSH'],
    ['key by PUSHDATA1', cat(push, 0x75, 0x4c, 0x20, key, 0xac), 'SEQDEX1_NON_MINIMAL_PUSH'],
    ['key by PUSHDATA2', cat(push, 0x75, 0x4d, 0x20, 0, key, 0xac), 'SEQDEX1_NON_MINIMAL_PUSH'],
    ['no payload', tail, 'SEQDEX1_SCRIPT_FORM'],
    ['OP_0 payload', cat(0x00, tail), 'SEQDEX1_SCRIPT_FORM'],
    ['OP_2DROP', cat(push, 0x6d, 0x20, key, 0xac), 'SEQDEX1_SCRIPT_FORM'],
    ['CHECKSIGVERIFY', cat(good.slice(0, -1), 0xad), 'SEQDEX1_SCRIPT_FORM'],
    ['no CHECKSIG', good.slice(0, -1), 'SEQDEX1_SCRIPT_FORM'],
    ['trailing opcode', cat(good, 0x51), 'SEQDEX1_SCRIPT_FORM'],
    ['trailing broken push', cat(good, 0x4c), 'SEQDEX1_SCRIPT_FORM'],
    ['leading opcode', cat(0x61, good), 'SEQDEX1_SCRIPT_FORM'],
    ['33-byte key', cat(push, 0x75, 0x21, 2, key, 0xac), 'SEQDEX1_SCRIPT_FORM'],
    ['31-byte key', cat(push, 0x75, 0x1f, key.slice(1), 0xac), 'SEQDEX1_SCRIPT_FORM'],
    ['key off the curve', cat(push, 0x75, 0x20, offCurve, 0xac), 'SEQDEX1_DISCLOSER_KEY'],
    ['bad payload', cat(0x4c, p.length, changed(p, 0, 0x58), tail), 'SEQDEX1_MAGIC'],
    ['oversized payload', cat(0x4d, over.length & 0xff, over.length >> 8, over, tail), 'SEQDEX1_OVERSIZED'],
  ]) refuses(name, code, () => parseDisclosureTapscript(Uint8Array.from(s)));
  for (let n = 0; n < good.length; n++) {
    assert.throws(() => parseDisclosureTapscript(good.slice(0, n)), VerificationError, `prefix of ${n}`);
  }
  refuses('building with a key off the curve', 'SEQDEX1_DISCLOSER_KEY', () => buildDisclosureTapscript(disclosure(TEMPLATE_ORDER), offCurve));
  refuses('building with a zero key', 'SEQDEX1_DISCLOSER_KEY', () => buildDisclosureTapscript(disclosure(TEMPLATE_ORDER), fill(0)));
});

test('witness: only [signature, tapscript, control block] under leaf version 0xc4', () => {
  const s = buildDisclosureTapscript(disclosure(TEMPLATE_ORDER), xonly(5));
  const sig = fill(0, 64);
  const control = (first, n) => (n ? cat(first, fill(0, n - 1)) : new Uint8Array(0));
  for (const [name, stack, code] of [
    ['one leaf', [sig, s, control(0xc4, 33)], null],
    ['odd output key', [sig, s, control(0xc5, 33)], null],
    ['depth 1', [sig, s, control(0xc4, 65)], null],
    ['depth 128', [sig, s, control(0xc4, 33 + 32 * 128)], null],
    ['depth 129', [sig, s, control(0xc4, 33 + 32 * 129)], 'SEQDEX1_CONTROL_BLOCK'],
    ['empty control block', [sig, s, control(0, 0)], 'SEQDEX1_CONTROL_BLOCK'],
    ['control block of 32', [sig, s, control(0xc4, 32)], 'SEQDEX1_CONTROL_BLOCK'],
    ['control block of 34', [sig, s, control(0xc4, 34)], 'SEQDEX1_CONTROL_BLOCK'],
    ['Bitcoin leaf version', [sig, s, control(0xc0, 33)], 'SEQDEX1_LEAF_VERSION'],
    ['Simplicity leaf version', [sig, s, control(0xbe, 33)], 'SEQDEX1_LEAF_VERSION'],
    ['leaf version 0xc6', [sig, s, control(0xc6, 33)], 'SEQDEX1_LEAF_VERSION'],
    ['no items', [], 'SEQDEX1_STACK_LENGTH'],
    ['two items', [s, control(0xc4, 33)], 'SEQDEX1_STACK_LENGTH'],
    ['annex', [sig, s, control(0xc4, 33), [0x50]], 'SEQDEX1_STACK_LENGTH'],
    ['payload on the stack', [sig, sig, s, control(0xc4, 33)], 'SEQDEX1_STACK_LENGTH'],
    ['empty signature', [new Uint8Array(0), s, control(0xc4, 33)], 'SEQDEX1_SIGNATURE_LENGTH'],
    ['65-byte signature', [fill(0, 65), s, control(0xc4, 33)], 'SEQDEX1_SIGNATURE_LENGTH'],
    ['bad script', [sig, s.slice(1), control(0xc4, 33)], 'SEQDEX1_SCRIPT_FORM'],
  ]) {
    check(name, code, () => {
      const got = parseDisclosureWitness(stack);
      assert.deepEqual(got.discloser, xonly(5));
      assert.equal(got.disclosure.template, TEMPLATE_ORDER);
    });
  }
});

// ---- Maker payout ----

test('payout: key-only P2TR under TapTweak/elements, at every parity', () => {
  const parities = new Set();
  for (const [i, v] of GOLDEN.keyOnly.entries()) {
    const { outputKey, parity } = taprootOutputKey(v.internalKey);
    assert.equal(bytesToHex(outputKey), v.outputKey, `key ${i + 1}`);
    assert.equal(parity, v.parity, `key ${i + 1}`);
    parities.add(parity);
    verifyMakerPayout(cat(0x51, 32, outputKey), v.internalKey);
  }
  assert.equal(parities.size, 2);
});

test('payout: refuses every script one holder does not plainly control', () => {
  const spk = keyOnlySpk(3);
  const internal = xonly(3);
  const offCurve = cat(fill(0, 31), 5);
  const covenant = deriveCovenantOutput(fill(1), fill(2)).scriptPubKey;
  const all = () => true;
  for (const [name, script, key, hook, code] of [
    ['P2WPKH', P2WPKH, null, null, null],
    ['P2WPKH with a zero key, which is no key', P2WPKH, fill(0), null, null],
    ['P2WPKH with a key', P2WPKH, internal, null, 'SEQDEX1_UNEXPECTED_KEY'],
    ['P2TR without its key', spk, null, null, 'SEQDEX1_MISSING_KEY'],
    ['P2TR without its key, hook', spk, null, all, 'SEQDEX1_MISSING_KEY'],
    ['P2TR with another key', spk, xonly(4), null, 'SEQDEX1_NOT_KEY_ONLY'],
    ['P2TR of another output', changed(spk, 33, spk[33] ^ 1), internal, null, 'SEQDEX1_NOT_KEY_ONLY'],
    ['P2TR without the tweak', cat(0x51, 32, internal), internal, null, 'SEQDEX1_NOT_KEY_ONLY'],
    ['P2TR tweaked with a script tree', cat(0x51, 32, taprootOutputKey(internal, fill(1)).outputKey), internal, null, 'SEQDEX1_NOT_KEY_ONLY'],
    ['key off the curve', spk, offCurve, null, 'SEQDEX1_INVALID_KEY'],
    ['key off the curve, hook', spk, offCurve, all, 'SEQDEX1_INVALID_KEY'],
    ['key of 0xff', spk, fill(0xff), null, 'SEQDEX1_INVALID_KEY'],
    ['covenant with its internal key', covenant, NUMS, null, 'SEQDEX1_NOT_KEY_ONLY'],
    ['P2WSH', cat(0, 32, fill(0)), null, all, 'SEQDEX1_PAYOUT_SCRIPT'],
    ['OP_RETURN', cat(0x6a), null, all, 'SEQDEX1_PAYOUT_SCRIPT'],
    ['OP_RETURN with data', cat(0x6a, 32, fill(0)), internal, all, 'SEQDEX1_PAYOUT_SCRIPT'],
    ['empty', cat(), null, all, 'SEQDEX1_PAYOUT_SCRIPT'],
    ['P2PKH', cat(0x76, 0xa9, 20, fill(0, 20), 0x88, 0xac), null, all, 'SEQDEX1_PAYOUT_SCRIPT'],
    ['P2SH', cat(0xa9, 20, fill(0, 20), 0x87), null, all, 'SEQDEX1_PAYOUT_SCRIPT'],
    ['short P2WPKH', P2WPKH.slice(0, 21), null, all, 'SEQDEX1_PAYOUT_SCRIPT'],
    ['long P2WPKH', cat(P2WPKH, 0), null, all, 'SEQDEX1_PAYOUT_SCRIPT'],
    ['long P2TR', cat(spk, 0), internal, all, 'SEQDEX1_PAYOUT_SCRIPT'],
    ['version 2 program', cat(0x52, spk.slice(1)), internal, all, 'SEQDEX1_PAYOUT_SCRIPT'],
  ]) check(name, code, () => verifyMakerPayout(script, key, hook));
});

test('payout: a restricted hook admits only the script it returns true for', () => {
  const holder = cat(0x51, 32, fill(8));
  const maker = xonly(6);
  const hook = ({ spk, optionalKey }) => bytesToHex(spk) === bytesToHex(holder) && bytesToHex(optionalKey) === bytesToHex(maker);
  verifyMakerPayout(holder, maker, hook);
  refuses('no hook', 'SEQDEX1_NOT_KEY_ONLY', () => verifyMakerPayout(holder, maker));
  refuses('another maker', 'SEQDEX1_RESTRICTED_PAYOUT', () => verifyMakerPayout(holder, xonly(7), hook));
  refuses('a hook that throws', 'SEQDEX1_RESTRICTED_PAYOUT', () => verifyMakerPayout(holder, maker, () => { throw new Error('no'); }));
  refuses('a promise is not a verdict', 'SEQDEX1_RESTRICTED_PAYOUT', () => verifyMakerPayout(holder, maker, async () => true));
});

// ---- Policy ----

test('policy: terms', () => {
  const [ORDER, POOL, ROUND] = ALL_TEMPLATES;
  const rate = (num, den, minLot, more = {}) => ({ num, den, minLot, ...more });
  for (const [name, id, fee, over, code] of [
    ['order', ORDER, true, {}, null],
    ['pool', POOL, true, {}, null],
    ['round order', ROUND, true, {}, null],
    ['4 bps', ORDER, true, { feeBps: 4, minLot: 1e6 }, 'SEQDEX1_FEE_BPS'],
    ['0 bps', ORDER, true, { feeBps: 0 }, 'SEQDEX1_FEE_BPS'],
    ['9999 bps', ORDER, true, { feeBps: 9999 }, null],
    ['10000 bps', ORDER, true, { feeBps: 10000 }, 'SEQDEX1_FEE_BPS'],
    ['max bps', ORDER, true, { feeBps: MAX_U64 }, 'SEQDEX1_FEE_BPS'],
    ['another drip script', ORDER, true, { drip: P2WPKH }, 'SEQDEX1_FEE_SCRIPT'],
    ['fee to the network', ORDER, true, { drip: cat() }, 'SEQDEX1_FEE_SCRIPT'],
    ['one asset', ORDER, true, { b: fill(1) }, 'SEQDEX1_TERMS'],
    ['zero numerator', ORDER, true, { num: 0 }, 'SEQDEX1_TERMS'],
    ['zero denominator', ORDER, true, { den: 0 }, 'SEQDEX1_TERMS'],
    ['zero MIN_LOT', ORDER, true, { minLot: 0 }, 'SEQDEX1_TERMS'],
    ['zero bid denominator', POOL, true, { bidDen: 0 }, 'SEQDEX1_TERMS'],
    ['ask-only pool', POOL, true, { bidNum: 0 }, null],
    ['ask-only pool buy below floor allowed', POOL, true, rate(2, 1, 1000, { bidNum: 0 }), null],
    // The floor is on the payment: 2000 atoms at 5 bps.
    ['order pays 2000', ORDER, true, rate(1, 1, 2000), null],
    ['order pays 1999', ORDER, true, rate(1, 1, 1999), 'SEQDEX1_MIN_LOT'],
    ['small lot, large payment', ORDER, true, rate(2000, 1, 1), null],
    ['large lot, small payment', ORDER, true, rate(1, 1000, 1999000), 'SEQDEX1_MIN_LOT'],
    ['payment rounds up to 2000', ORDER, true, rate(1, 1000, 1999001), null],
    ['round order at its limit', ROUND, true, rate(1, 2, 3998), 'SEQDEX1_MIN_LOT'],
    ['10 bps pays 1000', ORDER, true, rate(1, 1, 1000, { feeBps: 10 }), null],
    ['10 bps pays 999', ORDER, true, rate(1, 1, 999, { feeBps: 10 }), 'SEQDEX1_MIN_LOT'],
    ['pool sell below the floor', POOL, true, rate(1, 2, 2000), 'SEQDEX1_MIN_LOT'],
    ['pool buy below the floor', POOL, true, rate(2, 1, 1999), 'SEQDEX1_MIN_LOT'],
    ['largest terms', ORDER, true, rate(MAX_U64, 1, MAX_U64, { feeBps: 9999 }), null],
    ['largest denominator', ORDER, true, rate(1, MAX_U64, MAX_U64), 'SEQDEX1_MIN_LOT'],
    ['restricted asset', ORDER, false, { feeBps: 0, minLot: 1, drip: cat() }, null],
    ['restricted asset with a fee', ORDER, false, {}, 'SEQDEX1_FEE_BPS'],
    ['restricted asset, bad terms', ORDER, false, { feeBps: 0, den: 0 }, 'SEQDEX1_TERMS'],
    ['restricted pool', POOL, false, { feeBps: 0 }, 'SEQDEX1_RESTRICTED_POOL'],
  ]) {
    check(name, code, () => validateTapData(POLICY, id, leafOf(id, { ...goodTerms(), ...over }), { assetBRequiresFee: fee }));
  }
  refuses('restricted BASE pool', 'SEQDEX1_RESTRICTED_POOL', () => validateTapData(POLICY, POOL, leafOf(POOL, goodTerms()), { assetARequiresFee: false }));

  const leaf = leafOf(ORDER, goodTerms());
  refuses('short leaf', 'SEQDEX1_TAPDATA_LENGTH', () => validateTapData(POLICY, ORDER, leaf.slice(1)));
  refuses('unknown template', 'SEQDEX1_TEMPLATE', () => validateTapData(POLICY, 9, leaf));
  refuses('a higher minimum', 'SEQDEX1_FEE_BPS', () => validateTapData({ ...POLICY, minFeeBps: 6 }, ORDER, leaf));
  refuses('a minimum of the whole', 'SEQDEX1_POLICY', () => validateTapData({ ...POLICY, minFeeBps: 10000 }, ORDER, leaf));
  refuses('a minimum that is no number', 'SEQDEX1_INPUT', () => validateTapData({ ...POLICY, minFeeBps: NaN }, ORDER, leaf));
  refuses('no drip script', 'SEQDEX1_POLICY', () => validateTapData({}, ORDER, leaf));
  refuses('no policy', 'SEQDEX1_POLICY', () => validateTapData(undefined, ORDER, leaf));
  refuses('a fee flag that is no boolean', 'SEQDEX1_INPUT', () => validateTapData(POLICY, ORDER, leaf, { assetBRequiresFee: null }));
});

test('policy: disclosures', () => {
  const holder = cat(0x51, 32, fill(8));
  const maker = xonly(6);
  const hooked = { ...POLICY, restrictedHook: ({ spk, optionalKey }) => bytesToHex(spk) === bytesToHex(holder) && bytesToHex(optionalKey) === bytesToHex(maker) };
  const build = (spk, key, feeBps) => disclosure(TEMPLATE_ORDER, {
    vout: 0, tapData: leafOf(TEMPLATE_ORDER, { ...goodTerms(), payout: spk, feeBps }), makerPayoutSpk: spk, optionalKey: key,
  });
  for (const [name, policy, d, fee, code] of [
    ['P2WPKH order', POLICY, disclosure(TEMPLATE_ORDER), true, null],
    ['P2WPKH round order', POLICY, disclosure(TEMPLATE_ROUND_ORDER), true, null],
    ['P2TR order', POLICY, build(keyOnlySpk(3), xonly(3), 5), true, null],
    ['pool', POLICY, disclosure(TEMPLATE_POOL), true, null],
    ['pool pairs with itself', POLICY, disclosure(TEMPLATE_POOL, { pairVout: 1 }), true, 'SEQDEX1_PAIR_VOUT'],
    ['pool with no pair', POLICY, disclosure(TEMPLATE_POOL, { pairVout: 255 }), true, 'SEQDEX1_PAIR_VOUT'],
    ["not MAKER's preimage", POLICY, disclosure(TEMPLATE_ORDER, { makerPayoutSpk: changed(P2WPKH, 5, 0) }), true, 'SEQDEX1_MAKER_HASH'],
    ['P2TR without its key', POLICY, build(keyOnlySpk(3), null, 5), true, 'SEQDEX1_MISSING_KEY'],
    ['P2WSH payout', POLICY, build(cat(0, 32, fill(1)), null, 5), true, 'SEQDEX1_PAYOUT_SCRIPT'],
    ['terms', POLICY, build(P2WPKH, null, 4), true, 'SEQDEX1_FEE_BPS'],
    ['holder script on an ordinary asset', hooked, build(holder, maker, 5), true, 'SEQDEX1_NOT_KEY_ONLY'],
    ['holder script', hooked, build(holder, maker, 0), false, null],
    ['holder script without a hook', POLICY, build(holder, maker, 0), false, 'SEQDEX1_RESTRICTED_PAYOUT'],
    ['holder script without its key', hooked, build(holder, null, 0), false, 'SEQDEX1_MISSING_KEY'],
    ['wallet script on a restricted asset', hooked, build(P2WPKH, null, 0), false, 'SEQDEX1_PAYOUT_SCRIPT'],
    ['key-only P2TR on a restricted asset', hooked, build(keyOnlySpk(3), xonly(3), 0), false, 'SEQDEX1_RESTRICTED_PAYOUT'],
  ]) check(name, code, () => assert.equal(validateDisclosure(policy, d, { assetBRequiresFee: fee }).template, d.template));
});

// ---- Order walk ----

test('walk: prices compare as exact rationals', () => {
  const m = MAX_U64;
  const price = ([want, offer]) => ({ want, offer });
  for (const [a, b, want] of [
    [[1, 2], [2, 4], 0], [[1, 3], [1, 2], -1], [[0, 1], [1, m], -1], [[0, 1], [0, m], 0], [[m, m], [1, 1], 0],
    // These differ by one part in 2^128; as floats both are 1.
    [[m - 1n, m], [m - 2n, m - 1n], 1], [[m, m - 1n], [m - 1n, m - 2n], -1],
    [[m, 1], [m - 1n, 1], 1], [[1, m], [1, m - 1n], -1], [[1n << 63n, 1], [1, 2], 1],
  ]) {
    assert.equal(comparePrice(price(a), price(b)), want, `${a} against ${b}`);
    assert.equal(comparePrice(price(b), price(a)), want === 0 ? 0 : -want, `${b} against ${a}`);
  }
  for (const [a, b] of [[[1, 0], [1, 1]], [[1, 1], [1, 0]], [[0, 0], [0, 0]]]) {
    refuses('zero offer', 'SEQDEX1_ZERO_OFFER', () => comparePrice(price(a), price(b)));
  }
  refuses('a rounded amount', 'SEQDEX1_INPUT', () => comparePrice({ want: 2 ** 60, offer: 1 }, { want: 1, offer: 1 }));
});

test('walk: golden books come out in the Go order, from any input order', () => {
  const { funded, fundedOrder, unfunded, unfundedOrder } = GOLDEN.walk;
  const big = (o) => ({ ...o, want: BigInt(o.want), offer: BigInt(o.offer) });
  const next = random(4);
  for (let i = 0; i < 50; i++) {
    const input = { funded: shuffled(funded.map(big), next), unfunded: shuffled(unfunded.map(big), next) };
    const before = structuredClone(input);
    const got = walkOrderBook(input);
    assert.deepEqual(got.funded.map((o) => o.offerId), fundedOrder);
    assert.deepEqual(got.unfunded.map((o) => o.offerId), unfundedOrder);
    assert.deepEqual(input, before, 'the input was reordered');
  }
  assert.deepEqual(walkOrderBook(), { funded: [], unfunded: [] });
});

test('walk: funded offers by price, then position, then maker key and offer id', () => {
  const at = (want, offer, blockHeight, txIndex, vout, offerId, makerPubkey = '') => ({
    want: BigInt(want), offer: BigInt(offer), blockHeight, txIndex, vout, makerPubkey, offerId,
  });
  const want = [
    at(1, 3, 900, 9, 9, 'best price, latest'), at(1, 2, 10, 5, 7, 'z'), at(2, 4, 11, 0, 1, 'y'), at(1, 2, 11, 0, 2, 'x'),
    at(3, 6, 11, 2, 0, 'w'), at(1, 2, 11, 10, 0, 'v'), at(1, 1, 1, 0, 0, 'b', 'a'), at(1, 1, 1, 0, 0, 'a', 'b'), at(1, 1, 1, 0, 0, 'b', 'b'),
  ];
  const next = random(5);
  for (let i = 0; i < 100; i++) assert.deepEqual(sortFundedOffers(shuffled(want, next)), want);
  refuses('zero offer', 'SEQDEX1_ZERO_OFFER', () => sortFundedOffers([want[0], at(1, 0, 1, 0, 0, '')]));
  refuses('no position', 'SEQDEX1_INPUT', () => sortFundedOffers([{ want: 1, offer: 1 }]));
});

test('walk: unfunded offers by price, then the earlier of two times, then SHA256(offer id)', () => {
  // Two ids whose hashes order them against their text.
  const idHash = (s) => bytesToHex(sha256(ascii(s)));
  const lo = [...'bcdefghijklmnopqrstuvwxyz'].find((c) => idHash(c) < idHash('a'));
  const at = (want, offer, signedCreatedAt, localFirstSeen, offerId, makerPubkey = '') => ({
    want: BigInt(want), offer: BigInt(offer), signedCreatedAt, localFirstSeen, makerPubkey, offerId,
  });
  const want = [
    at(1, 3, 900, 900, 'best price, latest'), at(1, 2, 10, 99, 'signed first'), at(2, 4, 99, 11, 'seen first'),
    at(1, 2, 20, 50, lo, 'z'), at(1, 2, 50, 20, 'a', 'm'), at(1, 2, 20, 20, 'a', 'n'),
  ];
  const next = random(6);
  for (let i = 0; i < 100; i++) assert.deepEqual(sortUnfundedOffers(shuffled(want, next)), want);
  refuses('zero offer', 'SEQDEX1_ZERO_OFFER', () => sortUnfundedOffers([want[0], at(0, 0, 0, 0, '')]));
});

// ---- Anchors and the Bitcoin chain ----

const ref = (height, h) => ({ height, hash: h });
const targetOf = (bits) => compactBitsToTarget(bits, { powLimit: (1n << 256n) - 1n });
const REGTEST_LIMIT = targetOf(0x207fffff);
const GENESIS_HEADER = hexToBytes(
  `01000000${'00'.repeat(32)}3ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a29ab5f49ffff001d1dac2b7c`,
);

function mine(parent, bits, timestamp = 0) {
  const target = targetOf(bits);
  for (let nonce = 0; nonce < 1000; nonce++) {
    const raw = cat(fill(0, 4), parent, fill(0), le4(timestamp), le4(bits), le4(nonce));
    if (BigInt(`0x${bytesToHex(sha256d(raw).reverse())}`) <= target) return raw;
  }
  throw new Error('no test header found');
}

function bitcoinChain() {
  const headers = [];
  const refs = [];
  let parent = fill(0);
  for (let i = 0; i < 3; i++) {
    headers.push(mine(parent, 0x207fffff));
    parent = sha256d(headers[i]);
    refs.push(ref(100 + i, parent));
  }
  return { headers, refs };
}

test('anchor: 36 bytes, little-endian height, never a null hash', () => {
  const raw = cat(0x78, 0x56, 0x34, 0x12, ...Array(16).fill([1, 2]));
  assert.deepEqual(parseAnchor(raw), ref(0x12345678, raw.slice(4)));
  for (const bad of [cat(), raw.slice(0, 35), cat(raw, 0), fill(0, 36)]) {
    refuses(`anchor of ${bad.length}`, 'SEQDEX1_ANCHOR', () => parseAnchor(bad));
  }
  for (const [anchor, tip, depth, ok] of [
    [0, 0, 1, true], [0, 0, 0, false], [1, 0, 1, false], [5, 6, 3, false], [5, 7, 3, true],
    [MAX_U32, MAX_U32, 1, true], [MAX_U32, MAX_U32, 2, false], [MAX_U32 - 1, MAX_U32, 3, false],
    [0, MAX_U32, MAX_U32, true], [MAX_U32, 0, 2, false],
  ]) check(`depth ${anchor} ${tip} ${depth}`, ok ? null : 'ANCHOR_DEPTH_BELOW_MINIMUM', () => checkAnchorDepth(anchor, tip, depth));
});

test('Bitcoin chain: the real genesis header and its work', () => {
  const tip = ref(0, hexToBytes('6fe28c0ab6f1b372c1a6a246ae63f74f931e8365e15a089c68d6190000000000'));
  const config = { checkpoint: tip, powLimit: targetOf(0x1d00ffff), minWork: 4295032833n };
  verifyBitcoinChainToTip(config, tip, [GENESIS_HEADER], [tip]);
  refuses('overstated work', 'BITCOIN_INSUFFICIENT_CHAINWORK', () => verifyBitcoinChainToTip({ ...config, minWork: 4295032834n }, tip, [GENESIS_HEADER]));
  // Easy headers mined on top of it are not a mainnet chain.
  const forged = mine(tip.hash, 0x2100ffff);
  refuses('forged', 'BITCOIN_POW_INVALID', () => verifyBitcoinChainToTip({ ...config, minWork: null }, ref(1, sha256d(forged)), [GENESIS_HEADER, forged]));
});

test('Bitcoin chain: runs from the checkpoint to the tip with every anchor on it', () => {
  const { headers, refs } = bitcoinChain();
  assert.deepEqual(headers.map(bytesToHex), GOLDEN.pipeline.bitcoinHeaders);
  const [start, mid, tip] = refs;
  verifyBitcoinChainToTip({ checkpoint: start, powLimit: REGTEST_LIMIT }, tip, headers, refs);
  const bad = fill(0, 80);
  for (const [name, from, to, hs, anchor] of [
    ['wrong checkpoint', ref(100, mid.hash), tip, headers, mid],
    ['wrong tip', start, ref(102, mid.hash), headers, mid],
    ['too few', start, tip, headers.slice(1), mid],
    ['starting after the checkpoint', start, ref(101, tip.hash), headers.slice(1), mid],
    ['backwards', tip, start, headers, mid],
    ['truncated', start, tip, [headers[0], bad.slice(0, 79), headers[2]], mid],
    ['wrong parent', start, tip, [headers[0], headers[2], headers[1]], mid],
    ['bad work', ref(100, sha256d(bad)), tip, [bad, headers[1], headers[2]], mid],
    ['orphan', start, tip, headers, ref(101, start.hash)],
    ['before', start, tip, headers, ref(99, start.hash)],
    ['after', start, tip, headers, ref(103, tip.hash)],
  ]) {
    assert.throws(() => verifyBitcoinChainToTip({ checkpoint: from, powLimit: REGTEST_LIMIT }, to, hs, [anchor]), VerificationError, name);
  }
  for (const powLimit of [undefined, null, 0n, -1n, 1n << 256n, targetOf(0x207ffffe)]) {
    assert.throws(() => verifyBitcoinChainToTip({ checkpoint: start, powLimit }, tip, headers), VerificationError, `limit ${powLimit}`);
  }
});

test('Bitcoin chain: difficulty changes only at a retarget, within a factor of four', () => {
  for (const [name, height, from, to, minWork, ok] of [
    ['before boundary', 2015, 0x20100000, 0x20400000, 0n, false],
    ['after boundary', 2017, 0x20100000, 0x20400000, 0n, false],
    ['same target different bits', 2017, 0x20400000, 0x21004000, 0n, false],
    ['over limit at boundary', 2016, 0x20400000, 0x2100ffff, 0n, false],
    ['over four times', 2016, 0x20100000, 0x20400001, 0n, false],
    ['under one quarter', 2016, 0x20400000, 0x200fffff, 0n, false],
    ['one quarter', 2016, 0x20400000, 0x20100000, 0n, true],
    ['compact rounded quarter', 2016, 0x20400001, 0x20100000, 0n, true],
    ['below rounded quarter', 2016, 0x20400001, 0x200fffff, 0n, false],
    ['four times', 2016, 0x20100000, 0x20400000, 18n, true],
    ['one work short', 2016, 0x20100000, 0x20400000, 19n, false],
    ['negative floor', 2016, 0x20100000, 0x20400000, -1n, false],
  ]) {
    const first = mine(fill(0), from);
    const last = mine(sha256d(first), to);
    const config = { checkpoint: ref(height - 1, sha256d(first)), powLimit: REGTEST_LIMIT, minWork };
    const run = () => verifyBitcoinChainToTip(config, ref(height, sha256d(last)), [first, last]);
    if (ok) assert.doesNotThrow(run, name);
    else assert.throws(run, VerificationError, name);
  }
});

test('Bitcoin chain: the testnet4 minimum-difficulty exception', () => {
  const [real, limit] = [0x20100000, 0x207fffff];
  const first = mine(fill(0), real, 1000);
  for (const [name, allow, height, delay, bits, nextDelay, nextBits, ok] of [
    ['strict', false, 2014, 1201, limit, 100, real, false],
    ['before threshold', true, 2014, 1199, limit, 100, real, false],
    ['at threshold', true, 2014, 1200, limit, 100, real, false],
    ['restore real difficulty', true, 2014, 1201, limit, 100, real, true],
    ['late non-limit', true, 2014, 1201, real, 100, real, false],
    ['no early repeat', true, 2014, 1201, limit, 1200, limit, false],
    ['late repeat', true, 2014, 1201, limit, 1201, limit, true],
    ['retarget from real difficulty', true, 2015, 1201, limit, 100, 0x20080000, true],
    ['retarget too easy', true, 2015, 1201, limit, 1201, limit, false],
  ]) {
    const mid = mine(sha256d(first), bits, 1000 + delay);
    const headers = [first, mid, mine(sha256d(mid), nextBits, 1000 + delay + nextDelay)];
    // The first block after the retarget must use the new period's bits.
    if (height === 2015) headers.push(mine(sha256d(headers[2]), nextBits, 3500));
    const config = { checkpoint: ref(height - 1, sha256d(first)), powLimit: REGTEST_LIMIT, allowMinDifficulty: allow };
    const run = () => verifyBitcoinChainToTip(config, ref(height + headers.length - 2, sha256d(headers.at(-1))), headers);
    if (ok) assert.doesNotThrow(run, name);
    else assert.throws(run, VerificationError, name);
  }
});

// ---- Peer unanimity ----

test('M_BTC: at least two distinct peers, unanimous on the anchor and the tip', () => {
  const a = ref(9, hash(1));
  const tip = ref(10, hash(2));
  const peer = (peerId, anchor = a, at = tip) => ({ peerId, anchor, tip: at });
  const [p, q] = [peer('p'), peer('q')];
  assert.deepEqual(verifyBitcoinPeers([p, q], a), tip);
  for (const [name, peers, code] of [
    ['one peer', [p], 'INSUFFICIENT_PEER_QUORUM'],
    ['one peer twice', [p, p], 'INSUFFICIENT_PEER_QUORUM'],
    ['empty id', [p, q, peer('')], 'INSUFFICIENT_PEER_QUORUM'],
    ['padded id', [p, q, peer('q ')], 'INSUFFICIENT_PEER_QUORUM'],
    ['id that is no string', [p, q, peer(3)], 'INSUFFICIENT_PEER_QUORUM'],
    ['a third peer on another anchor', [p, q, peer('r', tip)], 'PEER_DISAGREEMENT'],
    ['a third peer on another tip', [p, q, peer('r', a, a)], 'PEER_DISAGREEMENT'],
    ['tip below the anchor', [peer('p', a, ref(8, hash(2))), q], 'PEER_DISAGREEMENT'],
    ['another block at the anchor height', [peer('p', a, ref(9, hash(2))), q], 'PEER_DISAGREEMENT'],
  ]) refuses(name, code, () => verifyBitcoinPeers(peers, a));
  assert.deepEqual(verifyBitcoinPeers([peer('p', a, a), peer('q', a, a)], a), a);
});

test('M_SEQ: at least three distinct peers, unanimous with the hashed header and on the tip', () => {
  const header = { block: ref(10, hash(2)), anchor: ref(100, hash(3)) };
  const peers = (edit = {}) => ['a', 'b', 'c', 'd'].map((peerId, i) => ({ peerId, ...header, tip: header.block, ...(i === 3 ? edit : {}) }));
  assert.deepEqual(verifySequentiaPeers(peers(), header), header.block);
  refuses('two peers', 'INSUFFICIENT_PEER_QUORUM', () => verifySequentiaPeers(peers().slice(0, 2), header));
  for (const [name, edit, code] of [
    ['block height', { block: ref(11, hash(2)) }, 'PEER_DISAGREEMENT'],
    ['block hash', { block: ref(10, hash(9)) }, 'PEER_DISAGREEMENT'],
    ['anchor height', { anchor: ref(101, hash(3)) }, 'PEER_DISAGREEMENT'],
    ['anchor hash', { anchor: ref(100, hash(9)) }, 'PEER_DISAGREEMENT'],
    ['tip', { tip: ref(11, hash(2)) }, 'PEER_DISAGREEMENT'],
    ['repeated id', { peerId: 'a' }, 'INSUFFICIENT_PEER_QUORUM'],
  ]) refuses(name, code, () => verifySequentiaPeers(peers(edit), header));
  refuses('tip below the block', 'PEER_DISAGREEMENT', () => verifySequentiaPeers(peers().map((p) => ({ ...p, tip: ref(9, hash(2)) })), header));
});

test('Sequentia header preimage: every byte is under the block hash', () => {
  const raw = fill(0, 113);
  [raw[4], raw[36], raw[72], raw[76], raw[80]] = [1, 2, 3, 4, 5];
  const h = parseSequentiaHeaderPreimage(raw);
  assert.deepEqual(h, { block: ref(3, sha256d(raw)), parent: hash(1), merkleRoot: hash(2), anchor: ref(4, hash(5)) });
  for (const i of [36, 76, 80, 112]) {
    assert.notDeepEqual(parseSequentiaHeaderPreimage(changed(raw, i, raw[i] + 1)).block.hash, h.block.hash, `byte ${i}`);
  }
  refuses('missing challenge', 'SEQUENTIA_HEADER_MALFORMED', () => parseSequentiaHeaderPreimage(raw.slice(0, 112)));
  refuses('null anchor', 'SEQDEX1_ANCHOR', () => parseSequentiaHeaderPreimage(changed(raw, 80, 0)));
});

// ---- posfinproof ----

const publicKey = (n) => cat(n, fill(0, 47));
const committee = (...seats) => ({ epoch: 8, validators: (seats.length ? seats : [4, 1, 1]).map((s, i) => ({ id: i + 1, publicKey: publicKey(i + 1), seats: s })) });

function finalityCase(over = {}) {
  const header = { block: ref(10, hash(2)), parent: hash(3), anchor: ref(100, hash(4)) };
  return {
    genesis: hash(1),
    header,
    committee: committee(),
    proof: { block: header.block, parent: header.parent, epoch: 8, signers: [1], signature: cat(1, fill(0, 95)) },
    blsVerify: () => true,
    ...over,
  };
}
const refusesAsync = (name, code, promise) => assert.rejects(promise, (e) => {
  assert.ok(e instanceof VerificationError, `${name}: threw ${e}`);
  assert.equal(e.code, code, `${name}: ${e.message}`);
  return true;
}, `${name}: accepted`);

test('posfinproof: the FINAL digest vector', () => {
  const bytes = Uint8Array.from({ length: 64 }, (_, i) => i);
  assert.equal(
    bytesToHex(finalityDigest(bytes.slice(0, 32), 0x12345678, 0x90abcdef, bytes.slice(32))),
    '7c49b540a8d10b3c2f6f3980746a1bf94487b71201b0df2247afcbfa04f0752a',
  );
});

test('posfinproof: seats under the consensus rule, as PosPublicQuorum counts them', async () => {
  const m = MAX_U64;
  for (const [name, seats, signers, code] of [
    ['125 of 250', [125, 1, 124], [1], 'FINALITY_QUORUM'],
    ['126 of 250', [125, 1, 124], [2, 1], null],
    ['20 of 40', [20, 1, 19], [1], 'FINALITY_QUORUM'],
    ['21 of 40', [20, 1, 19], [1, 2], null],
    ['2 of 3', [1, 1, 1], [1, 2], 'FINALITY_QUORUM'],
    ['3 of 3', [1, 1, 1], [1, 2, 3], null],
    ['1 of 1', [1], [1], null],
    ['overflow quorum', [m, m, 1], [1, 3], 'FINALITY_QUORUM'],
    ['overflow signed', [m, m, 2], [1, 3], null],
    ['no votes', [1, 1, 1], [], 'FINALITY_QUORUM'],
    ['duplicate vote', [1, 1, 1], [1, 1, 2], 'FINALITY_SIGNER_INVALID'],
    ['unknown voter', [1, 1, 1], [1, 2, 9], 'FINALITY_SIGNER_INVALID'],
    ['zero seat signer', [0, 1, 1], [1, 2, 3], 'FINALITY_COMMITTEE_INVALID'],
    ['zero seat non-signer', [1, 1, 0], [1, 2], 'FINALITY_COMMITTEE_INVALID'],
  ]) {
    const calls = [];
    const base = finalityCase();
    const run = verifyFinality({
      ...base,
      committee: committee(...seats),
      proof: { ...base.proof, signers },
      blsVerify: (args) => { calls.push(args); return true; },
      quorumRule: QUORUM_CONSENSUS,
    });
    if (code) {
      await refusesAsync(name, code, run);
      assert.equal(calls.length, 0, `${name}: signature checked before the quorum`);
      continue;
    }
    await run;
    assert.deepEqual(calls, [{
      publicKeys: signers.map(publicKey),
      digest: finalityDigest(base.genesis, 10, 8, base.header.block.hash),
      signature: base.proof.signature,
      dst: FINALITY_BLS_DST,
    }], name);
  }
});

test('posfinproof: consensus majority by default, two thirds opt-in', async () => {
  for (const [k, twoThirds, consensus] of [[1, 1n, 1n], [2, 2n, 2n], [3, 3n, 3n], [4, 3n, 3n], [5, 4n, 4n], [6, 4n, 4n], [7, 5n, 5n], [9, 6n, 6n], [40, 27n, 21n], [100, 67n, 51n], [250, 167n, 126n]]) {
    assert.equal(finalityQuorum(k), consensus, `default consensus of ${k}`);
    assert.equal(finalityQuorum(k, QUORUM_CONSENSUS), consensus, `consensus of ${k}`);
    assert.equal(finalityQuorum(k, QUORUM_TWO_THIRDS), twoThirds, `two thirds of ${k}`);
  }
  refuses('no seats', 'FINALITY_COMMITTEE_INVALID', () => finalityQuorum(0));
  refuses('unsafe number', 'FINALITY_COMMITTEE_INVALID', () => finalityQuorum(9007199254740993));
  assert.equal(finalityQuorum(9007199254740993n), 4503599627370498n);
  refuses('unknown rule', 'SEQDEX1_POLICY', () => finalityQuorum(3, 'half'));

  const signedBy = (seats, quorumRule) => {
    const base = finalityCase();
    return verifyFinality({
      ...base,
      committee: committee(seats, 250 - seats),
      proof: { ...base.proof, signers: [1] },
      ...(quorumRule ? { quorumRule } : {}),
    });
  };
  await refusesAsync('below consensus', 'FINALITY_QUORUM', signedBy(125));
  assert.deepEqual(await signedBy(126), { signedSeats: 126n, totalSeats: 250n, quorum: 126n });
  await refusesAsync('two-thirds refuses a bare majority', 'FINALITY_QUORUM', signedBy(126, QUORUM_TWO_THIRDS));
  await refusesAsync('two-thirds one seat short', 'FINALITY_QUORUM', signedBy(166, QUORUM_TWO_THIRDS));
  assert.deepEqual(await signedBy(167, QUORUM_TWO_THIRDS), { signedSeats: 167n, totalSeats: 250n, quorum: 167n });
});

test('posfinproof: bound to its block, parent, epoch and anchor, with distinct members', async () => {
  const edited = (edit) => {
    const c = detached(finalityCase());
    edit(c);
    return verifyFinality({ ...c, blsVerify: () => assert.fail('signature checked') });
  };
  const TARGET = 'FINALITY_TARGET_MISMATCH';
  const COMMITTEE = 'FINALITY_COMMITTEE_INVALID';
  for (const [name, code, edit] of [
    ['epoch', TARGET, (c) => { c.proof.epoch += 1; }],
    ['parent', TARGET, (c) => { c.proof.parent[0] += 1; }],
    ['block hash', TARGET, (c) => { c.proof.block = ref(10, hash(9)); }],
    ['height', TARGET, (c) => { c.proof.block = ref(11, hash(2)); }],
    ['anchor height', TARGET, (c) => { c.proof.anchor = ref(101, hash(4)); }],
    ['anchor hash', TARGET, (c) => { c.proof.anchor = ref(100, hash(5)); }],
    ['null genesis', TARGET, (c) => { c.genesis = fill(0); }],
    ['no committee', TARGET, (c) => { c.committee = undefined; }],
    ['no proof', TARGET, (c) => { c.proof = null; }],
    ['empty committee', COMMITTEE, (c) => { c.committee.validators = []; }],
    ['repeated id', COMMITTEE, (c) => { c.committee.validators[1].id = 1; }],
    ['repeated key', COMMITTEE, (c) => { c.committee.validators[1].publicKey = publicKey(1); }],
    ['null key', COMMITTEE, (c) => { c.committee.validators[1].publicKey = fill(0, 48); }],
    ['null signature', 'FINALITY_SIGNATURE_MISSING', (c) => { c.proof.signature = fill(0, 96); }],
    ['short signature', 'SEQDEX1_INPUT', (c) => { c.proof.signature = fill(1, 95); }],
    ['signer id as text', 'FINALITY_SIGNER_INVALID', (c) => { c.proof.signers = ['1']; }],
  ]) await refusesAsync(name, code, edited(edit));
  const base = finalityCase();
  await verifyFinality({ ...base, proof: { ...base.proof, anchor: base.header.anchor } });
});

test('posfinproof: only a BLS verdict of true passes', async () => {
  await verifyFinality(finalityCase({ blsVerify: async () => true }));
  for (const verdict of [false, undefined, 1, 'true', {}, Promise.resolve(false)]) {
    await refusesAsync(`verdict ${verdict}`, 'FINALITY_SIGNATURE_INVALID', verifyFinality(finalityCase({ blsVerify: () => verdict })));
  }
  await refusesAsync('a throw', 'FINALITY_SIGNATURE_INVALID', verifyFinality(finalityCase({ blsVerify: () => { throw new Error('bad point'); } })));
  await refusesAsync('a rejection', 'FINALITY_SIGNATURE_INVALID', verifyFinality(finalityCase({ blsVerify: async () => { throw new Error('bad point'); } })));
  await refusesAsync('no verifier', 'FINALITY_SIGNATURE_MISSING', verifyFinality(finalityCase({ blsVerify: null })));
});

// ---- Merkle branch and funding transaction ----

const branch = (left, right) => sha256d(cat(left, right));

test('Merkle branch: width, omitted tails and ambiguous siblings', () => {
  const [a, b, c] = [fill(1), fill(2), fill(3)];
  const ab = hexToBytes('39ce20bede82c96b8908bec4a157b09c549b3db90b9b474bda9ae9b9030310b4');
  const root = hexToBytes('223e023fadf1f053df26988871f893c821c28edf77d64a955e6c2a02d547bdac');
  const cc = branch(c, c);
  const proof = (index, txCount, siblings = []) => ({ index, txCount, siblings });
  for (const [name, leaf, top, p, ok] of [
    ['single', a, a, proof(0, 1), true],
    ['left', a, root, proof(0, 3, [b, cc]), true],
    ['right', b, root, proof(1, 3, [a, cc]), true],
    ['odd tail', c, root, proof(2, 3, [ab]), true],
    ['explicit tail', c, root, proof(2, 3, [c, ab]), false],
    ['mutated tail', c, root, proof(2, 4, [c, ab]), false],
    ['duplicate subtree', a, branch(ab, ab), proof(0, 4, [b, ab]), false],
    ['wrong leaf', b, ab, proof(0, 2, [a]), false],
    ['unused bits', a, ab, proof(2, 2, [b]), false],
    ['no transactions', a, a, proof(0, 0), false],
    ['short', a, root, proof(0, 3, [b]), false],
    ['long', a, a, proof(0, 1, [b]), false],
    ['too deep', a, a, proof(0, 1, Array(25).fill(fill(0))), false],
    ['too wide', a, a, proof(0, 2 ** 24 + 1), false],
  ]) check(name, ok ? null : 'MERKLE_PROOF_INVALID', () => verifyMerkleBranch(leaf, top, p));
  const path = Array.from({ length: 24 }, (_, i) => hash(i + 1));
  verifyMerkleBranch(a, path.reduce(branch, a), proof(0, 2 ** 24, path));
});

test('funding transaction: reads issuances with a 1-byte denomination and refuses malformed bytes', () => {
  const output = cat(1, fill(4), 1, be8(777), 0, 0);
  const build = (amount, keys, denomination) => cat(
    le4(2), 0, 1, fill(9), le4(0x80000000), 0, le4(MAX_U32), fill(0, 64), amount, keys, denomination, 1, output, le4(0),
  );
  const thousand = cat(1, be8(1000));
  for (const denomination of [0x00, 0x08, 0xfc, 0xfd, 0xfe, 0xff]) {
    const { inputCount, outputs } = readStrippedTransaction(build(thousand, 0, denomination));
    assert.equal(inputCount, 1);
    assert.deepEqual(outputs, [{ asset: fill(4), value: 777n, hasNonce: false, script: new Uint8Array(0) }]);
  }
  const good = build(thousand, 0, 8);
  refuses('null issuance', 'TX_MALFORMED', () => readStrippedTransaction(build(0, 0, 8)));
  refuses('witness flag', 'TX_MALFORMED', () => readStrippedTransaction(changed(good, 4, 1)));
  refuses('trailing byte', 'TX_MALFORMED', () => readStrippedTransaction(cat(good, 0)));
  for (let n = 0; n < good.length; n++) refuses(`prefix of ${n}`, 'TX_MALFORMED', () => readStrippedTransaction(good.slice(0, n)));
});

test('whole transaction: a witness flag needs a witness, in any of its places', () => {
  const head = cat(1, fill(9), le4(0), 0, le4(MAX_U32), 1, 1, fill(4), 1, be8(777), 0, 0, le4(0));
  // For the input its two issuance proofs, its stack and its peg-in stack; for the output two proofs.
  const whole = (...witness) => cat(le4(2), 1, head, ...witness);
  refuses('no witness', 'TX_MALFORMED', () => readTransaction(whole(0, 0, 0, 0, 0, 0)));
  const txid = bytesToHex(readTransaction(cat(le4(2), 0, head)).txid);
  for (let i = 0; i < 6; i++) {
    const held = i === 2 || i === 3 ? [1, 0] : [1, 7];   // a stack of one empty item, or a proof of one byte
    const t = readTransaction(whole(...Array.from({ length: 6 }, (_, k) => (k === i ? held : 0)).flat()));
    assert.deepEqual([bytesToHex(t.txid), t.witnesses[0].length], [txid, i === 2 ? 1 : 0], `place ${i}`);
  }
});

test('a disclosure is held to its form and its terms wherever it is used', () => {
  const ALL = [TEMPLATE_ORDER, TEMPLATE_POOL, TEMPLATE_ROUND_ORDER];
  const coins = (d) => {
    const script = deriveCovenantOutput(canonicalCmr(d.template), d.tapData).scriptPubKey;
    const coin = (asset) => ({ asset, value: 500000n, hasNonce: false, script });
    return [coin(fill(9)), coin(d.tapData.slice(0, 32)), coin(d.tapData.slice(32, 64))];
  };
  for (const id of ALL) {
    const good = disclosure(id), put = (at, v) => { const t = Uint8Array.from(good.tapData); t.set(typeof v === 'bigint' ? be8(v) : v, at); return { ...good, tapData: t }; };
    verifyFundingOutput({ terms: good }, coins(good));
    // Hex reads as bytes do, as everywhere else.
    verifyFundingOutput({ terms: plain(good) }, coins(good));
    assert.deepEqual(readDisclosure(plain(good)).terms, decodeTapData(id, good.tapData));
    const pool = id === TEMPLATE_POOL, [num, den, lot] = pool ? [80, 88, 96] : [64, 72, 80];
    const bad = [
      ['no object', null, 'SEQDEX1_INPUT'], ['vout', { ...good, vout: -1 }, 'SEQDEX1_INPUT'], ['short TapData', { ...good, tapData: good.tapData.slice(1) }, 'SEQDEX1_TAPDATA_LENGTH'],
      ['template', { ...good, template: 9 }, 'SEQDEX1_TEMPLATE'],
      ['one asset', put(32, good.tapData.slice(0, 32)), 'SEQDEX1_TERMS'], ['no rate', put(num, 0n), 'SEQDEX1_TERMS'], ['a rate over nothing', put(den, 0n), 'SEQDEX1_TERMS'],
      ['no minimum lot', put(lot, 0n), 'SEQDEX1_TERMS'],
      ...(pool ? [
        ['a bid over nothing', put(72, 0n), 'SEQDEX1_TERMS'], ['one output twice', { ...good, pairVout: 1 }, 'SEQDEX1_PAIR_VOUT'], ['no second output', { ...good, pairVout: 255 }, 'SEQDEX1_PAIR_VOUT'],
        ['a payout script', { ...good, makerPayoutSpk: P2WPKH }, 'SEQDEX1_PAYOUT_PRESENCE'],
      ] : [['a second output', { ...good, pairVout: 2 }, 'SEQDEX1_PAIR_VOUT'], ['no payout script', { ...good, makerPayoutSpk: null }, 'SEQDEX1_PAYOUT_PRESENCE']]),
    ];
    for (const [name, terms, code] of bad) {
      refuses(`${id} ${name}`, code, () => readDisclosure(terms));
      // Its outputs are those of these very terms: nothing else is wrong.
      refuses(`${id} ${name}, funded`, code, () => verifyFundingOutput({ terms }, coins(code === 'SEQDEX1_TERMS' || code === 'SEQDEX1_PAIR_VOUT' ? terms : good)));
    }
    // A minimum lot that owes no fee at the minimum rate, 5 bps or the relay's own.
    const small = put(lot, pool ? 1999n : 1332n);
    refuses(`${id} minimum lot`, 'SEQDEX1_MIN_LOT', () => verifyFundingOutput({ terms: small }, coins(small)));
    verifyFundingOutput({ terms: small, minFeeBps: 10 }, coins(small));
    refuses(`${id} a lower minimum fee`, 'SEQDEX1_MIN_LOT', () => verifyFundingOutput({ terms: good, minFeeBps: 1 }, coins(good)));
    for (const outputs of [null, {}, 'ab']) refuses(`${id} outputs`, 'SEQDEX1_INPUT', () => verifyFundingOutput({ terms: good }, outputs));
    refuses(`${id} no outputs`, 'TX_FUNDING', () => verifyFundingOutput({ terms: good }, []));
    refuses(`${id} empty outputs`, 'SEQDEX1_FUNDING_OUTPUT', () => verifyFundingOutput({ terms: good }, [null, null, null]));
  }
});

// ---- The six-step pipeline ----

const PIPELINE_DRIP = hexToBytes(TEMPLATE_VECTORS.drip_script);
const CHAIN = bitcoinChain();
const READY = ['x', 'y', 'z'];

// Stands in for BLS: one signer, whose signature starts with the digest.
const fakeBls = ({ publicKeys, digest, signature }) => publicKeys.length === 1 && publicKeys[0][0] === 1
  && bytesToHex(signature.slice(0, 32)) === bytesToHex(digest);

const setup = () => ({
  genesis: hash(8),
  checkpoint: CHAIN.refs[0],
  powLimit: REGTEST_LIMIT,
  minAnchorDepth: 3,
  committees: new Map(),
  blsVerify: fakeBls,
  policy: { dripScript: PIPELINE_DRIP },
});

function makeTerms(id, num, edit = () => {}) {
  const raw = fill(0, tapDataLength(id));
  const put = (at, v) => raw.set(be8(v), at);
  [raw[0], raw[32]] = [1, 2];
  const d = { vout: 0, pairVout: 255, template: id, tapData: raw, makerPayoutSpk: new Uint8Array(0), optionalKey: null };
  if (id === TEMPLATE_POOL) {
    d.pairVout = 1;
    [2, 3, num, 1, 2000, 1, 1].forEach((v, i) => put(64 + 8 * i, v));
    raw.set(NUMS, 120);
  } else {
    [num, 1, 2000].forEach((v, i) => put(64 + 8 * i, v));
    d.makerPayoutSpk = cat(0, 20, fill(3, 20));
    if (id === TEMPLATE_ROUND_ORDER) {
      d.makerPayoutSpk = cat(0x51, 32, taprootOutputKey(NUMS).outputKey);
      d.optionalKey = NUMS;
      raw.set(NUMS, 156);
    }
    raw.set(sha256(d.makerPayoutSpk), 88);
    raw.set([0, 0, 0x27, 0x10], 120);
    raw.set(NUMS, 124);
  }
  put(raw.length - 40, 5);
  raw.set(sha256(PIPELINE_DRIP), raw.length - 32);
  edit(d, put);
  return d;
}

// The evidence of an offer funded with 10000 atoms a side, in a two-transaction block.
function funded(config, terms, height, editOutputs = (outs) => outs) {
  const cmr = hexToBytes(canonicalCmr(terms.template));
  const script = deriveCovenantOutput(cmr, terms.tapData).scriptPubKey;
  const coin = (asset) => cat(1, asset, 1, be8(10000), 0, script.length, script);
  const outs = editOutputs([coin(hash(1)), coin(hash(2))].slice(0, terms.template === TEMPLATE_POOL ? 2 : 1));
  const strippedTx = cat(le4(2), 0, 1, hash(9), le4(height), 0, le4(MAX_U32), outs.length, ...outs, le4(0));
  const txid = sha256d(strippedTx);
  const sibling = hash(0xab);
  const parent = hash(height, 1);
  config.committees.set(bytesToHex(parent), committee());
  const checkpoint = config.checkpoint;
  const header = cat(fill(0, 4), parent, branch(sibling, txid), fill(0, 4), le4(height), le4(checkpoint.height), checkpoint.hash, 0);
  const block = ref(height, sha256d(header));
  const witness = [fill(0, 64), buildDisclosureTapscript(terms, NUMS), cat(0xc4, NUMS)];
  return {
    header,
    finality: { block, parent, epoch: 8, signers: [1], signature: cat(finalityDigest(config.genesis, height, 8, block.hash), fill(0, 64)) },
    txid,
    strippedTx,
    proof: { index: 1, txCount: 2, siblings: [sibling] },
    cmr,
    terms,
    poolBuy: false,
    bitcoinPeers: ['a', 'b'].map((peerId) => ({ peerId, anchor: checkpoint, tip: CHAIN.refs[2] })),
    sequentiaPeers: ['c', 'd', 'e'].map((peerId) => ({
      peerId, block, tip: ref(200, hash(77)), anchor: checkpoint, anchorDepth: 3,
      posFinal: true, chainOperational: true, unresolvedConflict: false, anchorStatus: 'standing',
      txid, txIndex: 1, txCount: 2, vout: terms.vout, pairVout: terms.pairVout, unspent: true, witness,
    })),
  };
}

const snapshot = (...offers) => ({ bitcoinHeaders: CHAIN.headers, offers, readyPeers: READY });
const verifyOne = (config, offer, readyPeers = READY) => verifyOrderOffer(config, { bitcoinHeaders: CHAIN.headers, offer, readyPeers });
const refusesAt = (name, step, code, promise, cause = null) => assert.rejects(promise, (e) => {
  assert.ok(e instanceof VerificationError, `${name}: threw ${e}`);
  assert.deepEqual([e.details.step, e.code], [step, code], `${name}: ${e.message}`);
  if (cause) assert.equal(e.cause.code, cause, name);
  return true;
}, `${name}: accepted`);

const withHex = (v) => (v instanceof Uint8Array ? bytesToHex(v)
  : Array.isArray(v) ? v.map(withHex)
    : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, withHex(x)])) : v);
const asText = (offers) => offers.map((o) => ({ ...o, want: String(o.want), offer: String(o.offer) }));

test('pipeline: the golden snapshot, built here byte for byte, gives the Go walk', async () => {
  const { config: c, offers, expected, bitcoinHeaders, readyPeers } = GOLDEN.pipeline;
  const local = setup();
  const built = [
    funded(local, makeTerms(TEMPLATE_ORDER, 2), 20),
    funded(local, makeTerms(TEMPLATE_ROUND_ORDER, 1), 30),
    funded(local, makeTerms(TEMPLATE_POOL, 2), 10),
  ];
  assert.deepEqual(withHex(built), offers);

  const config = {
    genesis: c.genesis, checkpoint: c.checkpoint, powLimit: BigInt(c.powLimit), minAnchorDepth: c.minAnchorDepth,
    committees: c.committees, policy: { dripScript: c.dripScript }, blsVerify: fakeBls,
  };
  for (const order of [[0, 1, 2], [2, 0, 1], [1, 2, 0]]) {
    const got = await verifySwapSnapshot(config, { bitcoinHeaders, readyPeers, offers: order.map((i) => offers[i]) });
    assert.deepEqual(asText(got.walk), expected.walk);
    assert.deepEqual(asText(got.roundOffers), expected.roundOffers);
  }
  for (const offer of offers) await verifyOrderOffer(config, { bitcoinHeaders, offer, readyPeers });

  const buy = { ...offers[2], poolBuy: true };
  const bid = await verifyOrderOffer(config, { bitcoinHeaders, offer: buy, readyPeers });
  assert.deepEqual(asText(bid.walk), expected.poolBuyWalk);
  assert.deepEqual(bid.roundOffers, []);
  await refusesAt('mixed directions', 6, 'market', verifySwapSnapshot(config, { bitcoinHeaders, readyPeers, offers: [buy, offers[1]] }));
});

test('pipeline: each step refuses its own tampering', async () => {
  const peer = (i, edit) => (o) => edit(o.sequentiaPeers[i]);
  for (const [name, step, code, edit] of [
    ['truncated header', 1, 'header', (o) => { o.header = o.header.slice(0, 100); }],
    ['substituted Merkle root', 1, 'seq_quorum', (o) => { o.header[36] ^= 1; }],
    ['substituted anchor', 1, 'seq_quorum', (o) => { o.header[80] ^= 1; }],
    ['two Sequentia peers', 1, 'seq_quorum', (o) => { o.sequentiaPeers.pop(); }],
    ['Sequentia peer on another tip', 1, 'seq_quorum', peer(2, (p) => { p.tip = ref(201, hash(77)); })],
    ['one Bitcoin peer', 1, 'btc_quorum', (o) => { o.bitcoinPeers.pop(); }],
    ['duplicate Bitcoin peer', 1, 'btc_quorum', (o) => { o.bitcoinPeers[0].peerId = 'b'; }],
    ['wrong tip', 1, 'btc_quorum', (o) => { o.bitcoinPeers[1].tip = ref(103, CHAIN.refs[2].hash); }],
    ['offer depth', 2, 'anchor_depth', (o) => { o.minAnchorDepth = 4; }],
    ['not final', 2, 'anchor_status', peer(2, (p) => { p.posFinal = false; })],
    ['conflict', 2, 'anchor_status', peer(1, (p) => { p.unresolvedConflict = true; })],
    ['conflict not reported', 2, 'anchor_status', peer(1, (p) => { delete p.unresolvedConflict; })],
    ['stalled', 2, 'anchor_status', peer(0, (p) => { p.chainOperational = false; })],
    ['orphan', 2, 'anchor_status', peer(1, (p) => { p.anchorStatus = 'orphaned'; })],
    ['insufficient depth', 2, 'anchor_status', peer(2, (p) => { p.anchorDepth = 2; })],
    ['signature', 2, 'posfinproof', (o) => { o.finality.signature[0] ^= 1; }],
    ['proof for a different block', 2, 'posfinproof', (o) => { o.finality.block.hash[1] ^= 1; }],
    ['proof at another height', 2, 'posfinproof', (o) => { o.finality.block = ref(11, o.finality.block.hash); }],
    ['proof of another epoch', 2, 'posfinproof', (o) => { o.finality.epoch = 9; }],
    ['proof on another anchor', 2, 'posfinproof', (o) => { o.finality.anchor = CHAIN.refs[1]; }],
    ['repeated signer', 2, 'posfinproof', (o) => { o.finality.signers = [1, 1]; }],
    ['too few seats', 2, 'posfinproof', (o) => { o.finality.signers = [2, 3]; }],
    ['coinbase', 3, 'inclusion', (o) => { o.proof.index = 0; for (const p of o.sequentiaPeers) p.txIndex = 0; }],
    ['spent', 3, 'inclusion', peer(2, (p) => { p.unspent = false; })],
    ['wrong count', 3, 'inclusion', peer(0, (p) => { p.txCount += 1; })],
    ['wrong output', 3, 'inclusion', peer(0, (p) => { p.vout += 1; })],
    ['absent output', 3, 'inclusion', (o) => { o.terms.vout = 1; for (const p of o.sequentiaPeers) p.vout = 1; }],
    ['wrong branch', 3, 'inclusion', (o) => { o.proof.siblings[0][0] ^= 1; }],
    ['txid mismatch', 3, 'inclusion', (o) => { o.strippedTx[0] ^= 1; }],
    ['witness flag', 3, 'inclusion', (o) => { o.strippedTx[4] = 1; }],
    ['unknown template', 4, 'covenant', (o) => { o.terms.template = 255; }],
    ['wrong CMR', 4, 'covenant', (o) => { o.cmr[1] ^= 1; }],
    ['below fee', 4, 'covenant', (o) => { o.terms.tapData[163] = 4; }],
    ['wrong drip', 4, 'covenant', (o) => { o.terms.tapData[164] ^= 1; }],
    ['wrong maker', 4, 'covenant', (o) => { o.terms.makerPayoutSpk[2] ^= 1; }],
    ['wrong program', 4, 'covenant', (o) => { o.terms.tapData[121] ^= 1; }],
    ['spurious bid', 4, 'covenant', (o) => { o.poolBuy = true; }],
    ['wrong leaf version', 5, 'disclosure', peer(0, (p) => { p.witness[2][0] = 0xc0; })],
    ['bad magic', 5, 'disclosure', peer(0, (p) => { p.witness[1][2] ^= 1; })],
    ['wrong signature size', 5, 'disclosure', peer(0, (p) => { p.witness[0] = fill(0, 65); })],
    ['annex', 5, 'disclosure', peer(2, (p) => { p.witness.push(cat(0x50)); })],
    ['disagreeing witnesses', 5, 'disclosure', peer(1, (p) => { p.witness[0][1] ^= 1; })],
    ['different disclosure', 5, 'disclosure', (o) => { for (const p of o.sequentiaPeers) p.witness[1][9] ^= 1; }],
  ]) {
    const config = setup();
    const offer = detached(funded(config, makeTerms(TEMPLATE_ORDER, 1), 10));
    edit(offer);
    await refusesAt(name, step, code, verifyOne(config, offer));
  }
  const config = setup();
  const offer = funded(config, makeTerms(TEMPLATE_ORDER, 1), 10);
  offer.sequentiaPeers[2].anchorDepth += 1; // a peer one Bitcoin block ahead
  await verifyOne(config, offer);
});

test('pipeline: a snapshot is refused whole', async () => {
  const config = setup();
  const a = funded(config, makeTerms(TEMPLATE_ORDER, 1), 10);
  const b = funded(config, makeTerms(TEMPLATE_ORDER, 2), 10);
  await refusesAt('no offers', 1, 'empty_snapshot', verifySwapSnapshot(config, snapshot()));
  await refusesAt('no snapshot', 1, 'input', verifySwapSnapshot(config, null));
  await refusesAt('offer that is no object', 1, 'input', verifySwapSnapshot(config, snapshot(a, null)));
  await refusesAt('two blocks at one height', 1, 'snapshot_block', verifySwapSnapshot(config, snapshot(a, b)));
  const ahead = { ...b, sequentiaPeers: b.sequentiaPeers.map((p) => ({ ...p, tip: ref(201, hash(77)) })) };
  await refusesAt('two tips', 1, 'snapshot_tip', verifySwapSnapshot(config, snapshot(a, ahead)));
  await refusesAt('one output twice', 6, 'duplicate_output', verifySwapSnapshot(config, snapshot(a, a)));
  await refusesAt('no local depth', 2, 'anchor_depth', verifyOne({ ...config, minAnchorDepth: 0 }, a));
  await refusesAt('local depth', 2, 'anchor_depth', verifyOne({ ...config, minAnchorDepth: 4 }, a));
  await refusesAt('no committee', 2, 'posfinproof', verifyOne({ ...config, committees: new Map() }, a));
  await refusesAt('no BLS verifier', 2, 'posfinproof', verifyOne({ ...config, blsVerify: undefined }, a), 'FINALITY_SIGNATURE_MISSING');
  const headers = CHAIN.headers.map((h, i) => (i === 1 ? changed(h, 4, h[4] ^ 1) : h));
  await refusesAt('broken Bitcoin chain', 2, 'bitcoin_chain', verifySwapSnapshot(config, { ...snapshot(a), bitcoinHeaders: headers }));
});

test('pipeline: the quorum rule is consensus by default and two thirds when opted in', async () => {
  const config = setup();
  const offer = funded(config, makeTerms(TEMPLATE_ORDER, 1), 10);
  config.committees.set(bytesToHex(offer.finality.parent), committee(126, 124));
  await verifyOne(config, offer);
  await refusesAt('126 of 250 under two-thirds', 2, 'posfinproof', verifyOne({ ...config, quorumRule: QUORUM_TWO_THIRDS }, offer), 'FINALITY_QUORUM');
});

test('N_comp: at least three distinct completion peers, all of them ready', async () => {
  const config = setup();
  const offer = funded(config, makeTerms(TEMPLATE_ORDER, 1), 10);
  const report = (peerId, ready = true) => ({ peerId, ready });
  await verifyOne(config, offer, READY.map((id) => report(id)));
  for (const [name, peers, cause] of [
    ['none', undefined, 'SEQDEX1_INPUT'],
    ['two', ['1', '2'], 'INSUFFICIENT_PEER_QUORUM'],
    ['one repeated', ['1', '1', '2'], 'INSUFFICIENT_PEER_QUORUM'],
    ['one repeated across forms', ['1', report('1'), '2'], 'INSUFFICIENT_PEER_QUORUM'],
    ['a dissenter beyond the minimum', [...READY, report('w', false)], 'PEER_DISAGREEMENT'],
    ['no verdict', [...READY, { peerId: 'w' }], 'PEER_DISAGREEMENT'],
  ]) await refusesAt(name, 6, 'completion', verifyOrderOffer(config, { bitcoinHeaders: CHAIN.headers, offer, readyPeers: peers }), cause);
});

test('pipeline: covenant policy on offers funded for real', async () => {
  for (const [name, id, edit, cause] of [
    ['pool buy', TEMPLATE_POOL, (d, put) => put(96, 1999), 'SEQDEX1_MIN_LOT'],
    ['pool sell', TEMPLATE_POOL, (d, put) => put(88, 3), 'SEQDEX1_MIN_LOT'],
    ['ask only', TEMPLATE_POOL, (d, put) => { put(64, 0); put(96, 1000); }, null],
    ['floor at minimum bps', TEMPLATE_ORDER, (d, put) => { put(80, 999); put(156, 10); }, 'SEQDEX1_MIN_LOT'],
    ['round limit', TEMPLATE_ROUND_ORDER, (d, put) => put(72, 3), 'SEQDEX1_MIN_LOT'],
    ['key only', TEMPLATE_ROUND_ORDER, (d) => {
      d.makerPayoutSpk = cat(0x51, 32, d.optionalKey);
      d.tapData.set(sha256(d.makerPayoutSpk), 88);
    }, 'SEQDEX1_NOT_KEY_ONLY'],
  ]) {
    const config = setup();
    const run = verifyOne(config, funded(config, makeTerms(id, 2, edit), 10));
    if (cause) await refusesAt(name, 4, 'covenant', run, cause);
    else await run;
  }
});

test('pipeline: a pool lists only what it holds above its reserves', async () => {
  // Each output holds 10000 and the minimum lot is 2000.
  for (const [name, poolBuy, base, quote, ok] of [
    ['sell below reserve', false, 10001, 1, false],
    ['sell at reserve', false, 10000, 1, false],
    ['sell short lot', false, 8001, 1, false],
    ['sell exact lot', false, 8000, 10000, true],
    ['buy below reserve', true, 1, 10001, false],
    ['buy at reserve', true, 1, 10000, false],
    ['buy one atom', true, 10000, 9999, true],
  ]) {
    const config = setup();
    const offer = funded(config, makeTerms(TEMPLATE_POOL, 2, (d, put) => { put(104, base); put(112, quote); }), 10);
    const run = verifyOne(config, { ...offer, poolBuy });
    if (ok) assert.equal((await run).walk.length, 1, name);
    else await refusesAt(name, 4, 'covenant', run, 'SEQDEX1_POOL_DEPTH');
  }
});

test('pipeline: a funding output must be the explicit coin of the derived script', async () => {
  const script = (n) => cat(0x51, 32, fill(n));
  for (const index of [0, 1]) {
    for (const [name, edit] of [
      ['no value', (o) => cat(o.slice(0, 34), be8(0), o.slice(42))],
      ['another asset', (o) => changed(o, 1, 0x55)],
      ['confidential asset', (o) => changed(o, 0, 10)],
      ['confidential value', (o) => cat(o.slice(0, 33), 8, fill(1), o.slice(42))],
      ['a nonce', (o) => cat(o.slice(0, 42), 2, fill(1), o.slice(43))],
      ['another script', (o) => cat(o.slice(0, 44), script(6))],
      ['no script', (o) => cat(o.slice(0, 43), 0)],
    ]) {
      const config = setup();
      const offer = funded(config, makeTerms(TEMPLATE_POOL, 2), 10, (outs) => outs.map((o, i) => (i === index ? edit(o) : o)));
      await refusesAt(`output ${index}: ${name}`, 4, 'covenant', verifyOne(config, offer), 'SEQDEX1_FUNDING_OUTPUT');
    }
  }
});

test('pipeline: adjacent blocks must link and anchors never move backwards', async () => {
  const config = setup();
  const a = funded(config, makeTerms(TEMPLATE_ORDER, 1), 10);
  const b = funded(config, makeTerms(TEMPLATE_ROUND_ORDER, 2), 11);
  await refusesAt('unlinked', 1, 'snapshot_block', verifySwapSnapshot(config, snapshot(b, a)), 'SEQDEX1_BLOCK_SEQUENCE');

  const later = { ...config, checkpoint: CHAIN.refs[1] };
  const high = funded(later, makeTerms(TEMPLATE_ORDER, 1), 20);
  const low = funded(config, makeTerms(TEMPLATE_ROUND_ORDER, 2), 30);
  await refusesAt('backwards', 1, 'snapshot_block', verifySwapSnapshot(config, snapshot(high, low)), 'SEQDEX1_BLOCK_SEQUENCE');
});

test('pipeline: evidence changed while a signature is checked has no effect', async () => {
  const config = setup();
  const offer = funded(config, makeTerms(TEMPLATE_ORDER, 1), 10);
  const evidence = snapshot(offer);
  const got = await verifySwapSnapshot({
    ...config,
    blsVerify: async (args) => {
      offer.terms.tapData.fill(0);
      offer.strippedTx.fill(0);
      offer.sequentiaPeers.length = 0;
      evidence.readyPeers = [];
      config.policy.dripScript = P2WPKH;
      return fakeBls(args);
    },
  }, evidence);
  assert.deepEqual([got.walk.length, got.walk[0].want, got.walk[0].offer], [1, 1n, 1n]);
});
