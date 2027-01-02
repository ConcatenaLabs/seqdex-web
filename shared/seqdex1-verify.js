// Pure, zero-dependency client-side verifier for funded SeqDEX offers:
// - SEQDEX1 self-disclosure payload, its 0xc4 tapscript leaf and the witness carrying it
// - Relay policy on the disclosed terms (fee floor, drip script, MIN_LOT, single-holder payout)
// - Template CMR + TapData output derivation (TapTweak/elements)
// - The deterministic order walk every client computes from the same book
// - posfinproof committee quorum, with the BLS12-381 check supplied by the caller
// - The six-step light-peer offer and snapshot pipeline
//
// It follows pkg/seqdex1 and pkg/lightverify of the seqdex daemon. It does no I/O.
//
// Byte order: every 32-byte hash here (txid, block hash, Merkle root, anchor, asset, genesis)
// is in serialized (internal) order, as Uint8Array or hex. light-verify.js reports hashes in
// display order; reverse those before passing them in.
//
// Amounts and rate terms are uint64 and returned as BigInt.
//
// light-verify.js re-exports this module, so the two import each other. Nothing imported may be
// used while this module is being evaluated, only inside functions.
import {
  MIN_BITCOIN_QUORUM,
  MIN_SEQUENTIA_QUORUM,
  VerificationError,
  bytesEqual,
  bytesToHex,
  readCompactSize,
  readVarBytes,
  reverseBytes,
  sha256,
  sha256d,
  toRawBytes,
  verifyBitcoinHeaderChain,
} from './light-verify.js';

export const SEQDEX1_MAGIC = 'SEQDEX1';
export const SEQDEX1_MAX_PAYLOAD_LEN = 450;
export const SEQDEX1_LEAF_VERSION = 0xc4;
export const SEQDEX1_NO_PAIR = 0xff;

export const TEMPLATE_ORDER = 0x01; // seqdex/order version 4
export const TEMPLATE_POOL = 0x02; // seqdex/pool version 3
export const TEMPLATE_ROUND_ORDER = 0x03; // seqdex/round-order version 2

export const DEFAULT_MIN_FEE_BPS = 5;
export const MIN_COMPLETION_QUORUM = 3;
export const MAX_MERKLE_DEPTH = 24;

// Hash-to-curve suite of the FINAL vote domain, handed to the BLS verifier.
export const FINALITY_BLS_DST = 'SEQ_FINAL_BLS12381G2_XMD:SHA-256_SSWU_RO_POP_';

// How many committee seats a certificate needs.
// - CONSENSUS (default): Sequentia Core's PosPublicQuorum(K) = min(K, K/2 + 1 + K%2), a strict majority.
// - TWO_THIRDS: opt-in stricter rule requiring at least 2/3 of the seats, never fewer than consensus.
// A block certified by a majority below 2/3 is final on the network and refused by TWO_THIRDS.
export const QUORUM_TWO_THIRDS = 'two-thirds';
export const QUORUM_CONSENSUS = 'consensus';

const HEADER_LEN = SEQDEX1_MAGIC.length + 3; // magic, vout, pair_vout, template_id
const MAX_U32 = 0xffffffff;
const MAX_U64 = (1n << 64n) - 1n;
const BPS_DENOMINATOR = 10_000n;

// Data leaf sizes and Simplicity roots of the published templates (sequentia-contracts a9f7a36).
// A template whose data leaf or program changes takes a new id.
const TEMPLATES = new Map([
  [TEMPLATE_ORDER, { tapDataLen: 196, cmr: '1bf47c88e48638d779cd99cfc6b4f269c983830e24ae6b964ed7ff7a3e02c28e' }],
  [TEMPLATE_POOL, { tapDataLen: 192, cmr: 'a77b101a3b0be6b9acfa9c954a21462ba09b76f67326b19066b4afd688893ace' }],
  [TEMPLATE_ROUND_ORDER, { tapDataLen: 228, cmr: 'e3658075e537d10ae63e82bb00fb5f5160818e4da3795afc40c75dd2f5d8694e' }],
]);

const OP_DROP = 0x75;
const OP_CHECKSIG = 0xac;
const SIMPLICITY_LEAF_VERSION = 0xbe;
// BIP341's point with no known discrete logarithm: the internal key of every covenant output.
const NUMS_HEX = '50929b74c1a04954b78b4b6035e97a5e078a5a0f28ec96d547bfee9ace803ac0';

// ---- Input helpers ----

function fail(code, message, details) {
  throw new VerificationError(code, message, details);
}

// A private copy, so that no caller can change bytes between two checks.
function toBytes(value, label, length = null) {
  let bytes;
  try {
    bytes = new Uint8Array(toRawBytes(value)); // slice() of a Node Buffer would share its memory
  } catch {
    fail('SEQDEX1_INPUT', `${label} is neither bytes nor hex`);
  }
  if (length != null && bytes.length !== length) {
    fail('SEQDEX1_INPUT', `${label} is ${bytes.length} bytes, not ${length}`);
  }
  return bytes;
}

function toUint(value, max, label) {
  if (!Number.isInteger(value) || value < 0 || value > max) {
    fail('SEQDEX1_INPUT', `${label} is not an integer from 0 to ${max}`);
  }
  return value;
}

function toU64(value, label) {
  const ok = typeof value === 'bigint' || Number.isSafeInteger(value);
  const v = ok ? BigInt(value) : -1n;
  if (v < 0n || v > MAX_U64) fail('SEQDEX1_INPUT', `${label} is not a uint64`);
  return v;
}

function toList(value, label) {
  if (!Array.isArray(value)) fail('SEQDEX1_INPUT', `${label} is not an array`);
  return value;
}

const isZero = (bytes) => bytes.every((b) => b === 0);

function concatBytes(...parts) {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const utf8 = (s) => new TextEncoder().encode(s);

function compareBytes(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return Math.sign(a.length - b.length);
}

const compareNumbers = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function bytesToBigInt(bytes) {
  return BigInt(`0x${bytesToHex(bytes)}`);
}

function bigIntToBytes32(v) {
  return toRawBytes(v.toString(16).padStart(64, '0'));
}

function taggedHash(tag, ...parts) {
  const th = sha256(utf8(tag));
  return sha256(concatBytes(th, th, ...parts));
}

// ---- secp256k1: lifting an x-only key and tweaking it. Public data only, so not constant time ----

const P = 2n ** 256n - 2n ** 32n - 977n;
const N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
const G = [
  0x79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798n,
  0x483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8n,
  1n,
];
const INFINITY = [0n, 1n, 0n];

const mod = (v) => {
  const r = v % P;
  return r < 0n ? r + P : r;
};

function powMod(base, exponent) {
  let result = 1n;
  let b = mod(base);
  for (let e = exponent; e > 0n; e >>= 1n) {
    if (e & 1n) result = mod(result * b);
    b = mod(b * b);
  }
  return result;
}

// Jacobian coordinates: x = X/Z^2, y = Y/Z^3.
function pointDouble([x, y, z]) {
  if (z === 0n) return INFINITY;
  const yy = mod(y * y);
  const s = mod(4n * x * yy);
  const m = mod(3n * x * x);
  const x3 = mod(m * m - 2n * s);
  return [x3, mod(m * (s - x3) - 8n * yy * yy), mod(2n * y * z)];
}

function pointAdd(p, q) {
  if (p[2] === 0n) return q;
  if (q[2] === 0n) return p;
  const z1z1 = mod(p[2] * p[2]);
  const z2z2 = mod(q[2] * q[2]);
  const u1 = mod(p[0] * z2z2);
  const u2 = mod(q[0] * z1z1);
  const s1 = mod(p[1] * q[2] * z2z2);
  const s2 = mod(q[1] * p[2] * z1z1);
  const h = mod(u2 - u1);
  const r = mod(s2 - s1);
  if (h === 0n) return r === 0n ? pointDouble(p) : INFINITY;
  const hh = mod(h * h);
  const hhh = mod(h * hh);
  const v = mod(u1 * hh);
  const x3 = mod(r * r - hhh - 2n * v);
  return [x3, mod(r * (v - x3) - s1 * hhh), mod(h * p[2] * q[2])];
}

function pointMultiply(p, scalar) {
  let result = INFINITY;
  let addend = p;
  for (let k = scalar; k > 0n; k >>= 1n) {
    if (k & 1n) result = pointAdd(result, addend);
    addend = pointDouble(addend);
  }
  return result;
}

// BIP340 lift_x: the point of even y, or null when x is on no point of the curve.
function liftX(key) {
  const x = bytesToBigInt(key);
  if (x >= P) return null;
  const yy = mod(x * x * x + 7n);
  const y = powMod(yy, (P + 1n) / 4n);
  if (mod(y * y) !== yy) return null;
  return [x, y & 1n ? P - y : y, 1n];
}

// Q = P_internal + t*G with t = TapTweak/elements(P_internal || root), as its x-only key and the
// parity of its y. With no root the output has no script path: only the internal key spends it.
export function taprootOutputKey(internalKey, merkleRoot = null) {
  const key = toBytes(internalKey, 'internal key', 32);
  const root = merkleRoot == null ? new Uint8Array(0) : toBytes(merkleRoot, 'Merkle root', 32);
  const internal = liftX(key);
  if (!internal) fail('SEQDEX1_INVALID_KEY', 'Internal key is not an x-only point');
  const t = bytesToBigInt(taggedHash('TapTweak/elements', key, root));
  if (t >= N) fail('SEQDEX1_INVALID_KEY', 'Taproot tweak is not below the curve order');
  const [x, y, z] = pointAdd(pointMultiply(G, t), internal);
  if (z === 0n) fail('SEQDEX1_INVALID_KEY', 'Taproot output key is the point at infinity');
  const inverse = powMod(z, P - 2n);
  const inverse2 = mod(inverse * inverse);
  return {
    outputKey: bigIntToBytes32(mod(x * inverse2)),
    parity: Number(mod(y * inverse2 * inverse) & 1n),
  };
}

// ---- 1. Templates and their data leaves ----

function templateOf(id) {
  const template = TEMPLATES.get(id);
  if (!template) fail('SEQDEX1_TEMPLATE', `Unknown template id ${String(id)}`);
  return template;
}

export function tapDataLength(templateId) {
  return templateOf(templateId).tapDataLen;
}

// The Simplicity root of a published template, as hex.
export function canonicalCmr(templateId) {
  return templateOf(templateId).cmr;
}

// Reads the terms of a data leaf. It checks only the length; validateTapData judges the terms.
//   order:       ASSET_A:32 ASSET_B:32 RATE_NUM:8 RATE_DEN:8 MIN_LOT:8 MAKER:32
//                EXPIRY:4 REFUND_KEY:32 FEE_BPS:8 FEE_SCRIPT:32
//   pool:        BASE:32 QUOTE:32 BID_NUM:8 BID_DEN:8 ASK_NUM:8 ASK_DEN:8 MIN_LOT:8
//                RESERVE_BASE:8 RESERVE_QUOTE:8 MAKER_KEY:32 FEE_BPS:8 FEE_SCRIPT:32
//   round-order: ASSET_A:32 ASSET_B:32 LIMIT_NUM:8 LIMIT_DEN:8 MIN_LOT:8 MAKER:32
//                EXPIRY:4 REFUND_KEY:32 CLEARER:32 FEE_BPS:8 FEE_SCRIPT:32
// Every integer is big-endian. rateNum atoms of assetB are asked for every rateDen atoms of
// assetA: an order's rate, a round order's limit, a pool's ask. A pool's bid is in the same units.
export function decodeTapData(templateId, rawTapData) {
  const n = tapDataLength(templateId);
  const raw = toBytes(rawTapData, 'TapData');
  if (raw.length !== n) {
    fail('SEQDEX1_TAPDATA_LENGTH', `TapData is ${raw.length} bytes for template ${templateId}, not ${n}`);
  }
  const view = new DataView(raw.buffer);
  const u64 = (at) => view.getBigUint64(at, false);
  const pool = templateId === TEMPLATE_POOL;
  return Object.freeze({
    template: templateId,
    assetA: raw.slice(0, 32),
    assetB: raw.slice(32, 64),
    rateNum: u64(pool ? 80 : 64),
    rateDen: u64(pool ? 88 : 72),
    bidNum: pool ? u64(64) : 0n,
    bidDen: pool ? u64(72) : 0n,
    minLot: u64(pool ? 96 : 80),
    reserveBase: pool ? u64(104) : 0n,
    reserveQuote: pool ? u64(112) : 0n,
    makerHash: pool ? null : raw.slice(88, 120), // SHA256(maker_payout_spk)
    makerKey: pool ? raw.slice(120, 152) : raw.slice(124, 156), // a pool's MAKER_KEY, else REFUND_KEY
    feeBps: u64(n - 40),
    feeScript: raw.slice(n - 32),
  });
}

// The output of a template beside its data leaf:
//   P2TR(NUMS, TapBranch(TapLeaf_0xbe(CMR), H_TapData(terms)))
export function deriveCovenantOutput(cmr, tapData) {
  const program = taggedHash(
    'TapLeaf/elements',
    Uint8Array.of(SIMPLICITY_LEAF_VERSION, 32),
    toBytes(cmr, 'CMR', 32),
  );
  const terms = taggedHash('TapData', toBytes(tapData, 'TapData'));
  const [lo, hi] = compareBytes(program, terms) <= 0 ? [program, terms] : [terms, program];
  const merkleRoot = taggedHash('TapBranch/elements', lo, hi);
  const { outputKey, parity } = taprootOutputKey(NUMS_HEX, merkleRoot);
  return { merkleRoot, outputKey, parity, scriptPubKey: concatBytes(Uint8Array.of(0x51, 32), outputKey) };
}

// ---- 2. The SEQDEX1 disclosure ----

// Payload:
//   "SEQDEX1" || vout_u8 || pair_vout_u8 || template_id_u8 || raw_tapdata_bytes
//   || spk_len_u8 || maker_payout_spk || optional_key_32B
// template_id fixes the length of raw_tapdata_bytes, and exactly 0 or 32 bytes follow the payout
// script, so a payload has one reading. An absent key is no bytes and a zero key is refused, so a
// disclosure has one encoding.

function normalizeDisclosure(d) {
  if (!d || typeof d !== 'object') fail('SEQDEX1_INPUT', 'Disclosure is not an object');
  const key = d.optionalKey == null ? null : toBytes(d.optionalKey, 'optional key', 32);
  return {
    vout: toUint(d.vout, 0xff, 'vout'),
    pairVout: toUint(d.pairVout, 0xff, 'pair_vout'),
    template: d.template,
    tapData: toBytes(d.tapData, 'TapData'),
    makerPayoutSpk: d.makerPayoutSpk == null ? new Uint8Array(0) : toBytes(d.makerPayoutSpk, 'payout script'),
    optionalKey: key && !isZero(key) ? key : null,
  };
}

// The rules the encoder and the decoder share. They judge neither the terms nor the payout script.
function checkDisclosureForm(d) {
  const n = tapDataLength(d.template);
  if (d.tapData.length !== n) {
    fail('SEQDEX1_TAPDATA_LENGTH', `TapData is ${d.tapData.length} bytes for template ${d.template}, not ${n}`);
  }
  if (d.template === TEMPLATE_POOL) {
    if (d.pairVout === SEQDEX1_NO_PAIR || d.pairVout === d.vout) {
      fail('SEQDEX1_PAIR_VOUT', `A pool needs a second output, not ${d.pairVout}`);
    }
    if (d.makerPayoutSpk.length !== 0 || d.optionalKey) {
      fail('SEQDEX1_PAYOUT_PRESENCE', 'A pool has no payout script or key');
    }
    return;
  }
  if (d.pairVout !== SEQDEX1_NO_PAIR) {
    fail('SEQDEX1_PAIR_VOUT', `pair_vout is ${d.pairVout} on an unpaired template, not 255`);
  }
  if (d.makerPayoutSpk.length === 0) {
    fail('SEQDEX1_PAYOUT_PRESENCE', 'An order needs its payout script');
  }
}

// What the terms of any offer must be, whatever the relay's policy.
function checkIntrinsicTerms(t) {
  if (bytesEqual(t.assetA, t.assetB)) fail('SEQDEX1_TERMS', 'Terms have one asset on both sides');
  if (t.rateNum === 0n || t.rateDen === 0n) fail('SEQDEX1_TERMS', `Terms have a rate of ${t.rateNum}/${t.rateDen}`);
  // BID_NUM = 0 is an ask-only pool.
  if (t.template === TEMPLATE_POOL && t.bidDen === 0n) fail('SEQDEX1_TERMS', `Terms have a bid of ${t.bidNum}/0`);
  if (t.minLot === 0n) fail('SEQDEX1_TERMS', 'MIN_LOT is zero');
}

// A disclosure and its decoded terms, once its form and its terms hold by themselves. It judges
// neither the payout script nor the fee, and sees no transaction.
export function readDisclosure(disclosure) {
  const d = normalizeDisclosure(disclosure);
  checkDisclosureForm(d);
  const terms = decodeTapData(d.template, d.tapData);
  checkIntrinsicTerms(terms);
  return { disclosure: d, terms };
}

export function encodeDisclosurePayload(disclosure) {
  const d = normalizeDisclosure(disclosure);
  checkDisclosureForm(d);
  const n = HEADER_LEN + d.tapData.length + 1 + d.makerPayoutSpk.length + (d.optionalKey ? 32 : 0);
  // The bound also keeps the payout script's length within its one byte.
  if (n > SEQDEX1_MAX_PAYLOAD_LEN) {
    fail('SEQDEX1_OVERSIZED', `Payload is ${n} bytes, above ${SEQDEX1_MAX_PAYLOAD_LEN}`);
  }
  return concatBytes(
    utf8(SEQDEX1_MAGIC),
    Uint8Array.of(d.vout, d.pairVout, d.template),
    d.tapData,
    Uint8Array.of(d.makerPayoutSpk.length),
    d.makerPayoutSpk,
    d.optionalKey ?? new Uint8Array(0),
  );
}

// Accepts exactly what encodeDisclosurePayload writes.
export function parseDisclosurePayload(rawPayload) {
  const b = toBytes(rawPayload, 'payload');
  if (b.length > SEQDEX1_MAX_PAYLOAD_LEN) {
    fail('SEQDEX1_OVERSIZED', `Payload is ${b.length} bytes, above ${SEQDEX1_MAX_PAYLOAD_LEN}`);
  }
  if (b.length < HEADER_LEN) fail('SEQDEX1_TRUNCATED', `Payload is only ${b.length} bytes`);
  const m = SEQDEX1_MAGIC.length;
  if (!bytesEqual(b.subarray(0, m), utf8(SEQDEX1_MAGIC))) {
    fail('SEQDEX1_MAGIC', 'Payload does not start with SEQDEX1');
  }
  const template = b[m + 2];
  const spkLenAt = HEADER_LEN + tapDataLength(template);
  if (b.length < spkLenAt + 1) {
    fail('SEQDEX1_TRUNCATED', 'Payload has no room for its TapData and spk_len');
  }
  const spkEnd = spkLenAt + 1 + b[spkLenAt];
  if (b.length < spkEnd) fail('SEQDEX1_TRUNCATED', 'Payload ends inside its payout script');
  const key = b.slice(spkEnd);
  if (key.length !== 0 && key.length !== 32) {
    fail('SEQDEX1_PAYOUT_LENGTH', `${key.length} bytes follow the payout script, not 0 or 32`);
  }
  if (key.length === 32 && isZero(key)) fail('SEQDEX1_ZERO_KEY', 'Optional key is present but zero');
  const d = {
    vout: b[m],
    pairVout: b[m + 1],
    template,
    tapData: b.slice(HEADER_LEN, spkLenAt),
    makerPayoutSpk: b.slice(spkLenAt + 1, spkEnd),
    optionalKey: key.length === 32 ? key : null,
  };
  checkDisclosureForm(d);
  return Object.freeze(d);
}

// The minimal push of data no shorter than two bytes.
function minimalPush(data) {
  const n = data.length;
  if (n <= 75) return concatBytes(Uint8Array.of(n), data);
  if (n <= 0xff) return concatBytes(Uint8Array.of(0x4c, n), data);
  return concatBytes(Uint8Array.of(0x4d, n & 0xff, n >> 8), data);
}

function buildDisclosureLeaf(payload, discloser) {
  return concatBytes(minimalPush(payload), Uint8Array.of(OP_DROP), minimalPush(discloser), Uint8Array.of(OP_CHECKSIG));
}

// <payload> OP_DROP <discloser> OP_CHECKSIG, with minimal pushes.
export function buildDisclosureTapscript(disclosure, discloserKey) {
  const payload = encodeDisclosurePayload(disclosure);
  const discloser = toBytes(discloserKey, 'discloser key', 32);
  if (!liftX(discloser)) fail('SEQDEX1_DISCLOSER_KEY', 'Discloser key is not an x-only point');
  return buildDisclosureLeaf(payload, discloser);
}

// One push opcode at `at`, minimal or not; null for anything else or a push cut short.
function readPush(script, at) {
  const op = script[at];
  let start = at + 1;
  let n;
  if (op >= 1 && op <= 75) {
    n = op;
  } else if (op >= 0x4c && op <= 0x4e) {
    const width = 1 << (op - 0x4c);
    if (start + width > script.length) return null;
    n = 0;
    for (let i = width - 1; i >= 0; i--) n = n * 256 + script[start + i];
    start += width;
  } else {
    return null;
  }
  if (start + n > script.length) return null;
  return { data: script.slice(start, start + n), next: start + n };
}

// Reads a leaf buildDisclosureTapscript writes and no other form of the same script: it builds the
// leaf again from what it read and compares.
export function parseDisclosureTapscript(rawScript) {
  const script = toBytes(rawScript, 'tapscript');
  const payload = readPush(script, 0);
  const key = payload && script[payload.next] === OP_DROP ? readPush(script, payload.next + 1) : null;
  if (!key || key.data.length !== 32 || script[key.next] !== OP_CHECKSIG || key.next + 1 !== script.length) {
    fail('SEQDEX1_SCRIPT_FORM', 'Tapscript is not <payload> OP_DROP <discloser> OP_CHECKSIG');
  }
  const disclosure = parseDisclosurePayload(payload.data);
  if (!bytesEqual(script, buildDisclosureLeaf(payload.data, key.data))) {
    fail('SEQDEX1_NON_MINIMAL_PUSH', 'Tapscript push is not minimal');
  }
  if (!liftX(key.data)) fail('SEQDEX1_DISCLOSER_KEY', 'Discloser key is not an x-only point');
  return { disclosure, discloser: key.data };
}

// Reads the disclosure from the witness stack [signature, tapscript, control block]. An annex makes
// a fourth item and is refused.
//
// It judges the stack's form alone. Consensus has checked the signature, and that the control block
// commits the leaf to the spent output, for a transaction in a block; for any other the caller must.
export function parseDisclosureWitness(stack) {
  const items = toList(stack, 'witness stack');
  if (items.length !== 3) fail('SEQDEX1_STACK_LENGTH', `Witness stack has ${items.length} items, not 3`);
  const signature = toBytes(items[0], 'signature');
  const control = toBytes(items[2], 'control block');
  if (signature.length !== 64) fail('SEQDEX1_SIGNATURE_LENGTH', `Signature is ${signature.length} bytes, not 64`);
  const path = control.length - 33;
  if (path < 0 || path % 32 !== 0 || path > 128 * 32) {
    fail('SEQDEX1_CONTROL_BLOCK', `Control block is ${control.length} bytes`);
  }
  if ((control[0] & 0xfe) !== SEQDEX1_LEAF_VERSION) {
    fail('SEQDEX1_LEAF_VERSION', `Leaf version is 0x${(control[0] & 0xfe).toString(16)}, not 0xc4`);
  }
  return parseDisclosureTapscript(items[1]);
}

// ---- 3. Relay policy ----

// A policy is { dripScript, minFeeBps = 5, restrictedHook = null }. dripScript is S_drip, the
// scriptPubKey every fee pays. restrictedHook({ spk, optionalKey }) recomputes the canonical holder
// script of a restricted asset and returns true only if spk is that script; without one, payout
// scripts in restricted assets are refused.

function feeFloor(policy) {
  const floor = toU64(policy?.minFeeBps ?? 0, 'minimum fee') || BigInt(DEFAULT_MIN_FEE_BPS);
  if (floor >= BPS_DENOMINATOR) fail('SEQDEX1_POLICY', `Minimum fee of ${floor} bps is the whole payment`);
  return floor;
}

// ceil(filled * rateNum / rateDen), capped at the largest uint64.
function ceilPrice(filled, rateNum, rateDen) {
  const q = (filled * rateNum + rateDen - 1n) / rateDen;
  return q > MAX_U64 ? MAX_U64 : q;
}

const feeAtoms = (payment, bps) => (payment * bps) / BPS_DENOMINATOR;

function checkFee(policy, t) {
  const floor = feeFloor(policy);
  const drip = policy?.dripScript == null ? new Uint8Array(0) : toBytes(policy.dripScript, 'drip script');
  // SHA256 of no script is the hash of a network fee output.
  if (drip.length === 0) fail('SEQDEX1_POLICY', 'Policy has no drip script');
  if (t.feeBps < floor || t.feeBps >= BPS_DENOMINATOR) {
    fail('SEQDEX1_FEE_BPS', `FEE_BPS is ${t.feeBps}, not ${floor} to ${BPS_DENOMINATOR - 1n}`);
  }
  if (!bytesEqual(t.feeScript, sha256(drip))) {
    fail('SEQDEX1_FEE_SCRIPT', 'FEE_SCRIPT is not the hash of the drip script');
  }
  // The fee is taken from the payment, so the floor is on what a fill of MIN_LOT pays. A pool is
  // paid in QUOTE when it sells and, when its bid is enabled, in at least MIN_LOT of BASE when it buys.
  const payment = ceilPrice(t.minLot, t.rateNum, t.rateDen);
  if (feeAtoms(payment, t.feeBps) === 0n) {
    fail('SEQDEX1_MIN_LOT', `A fill of MIN_LOT pays ${payment} atoms and owes no fee at ${t.feeBps} bps`);
  }
  if (t.template === TEMPLATE_POOL && t.bidNum > 0n && feeAtoms(t.minLot, t.feeBps) === 0n) {
    fail('SEQDEX1_MIN_LOT', `A buy of MIN_LOT pays ${t.minLot} atoms of BASE and owes no fee at ${t.feeBps} bps`);
  }
}

// Decodes a data leaf and judges its terms.
//
// assetARequiresFee and assetBRequiresFee are false only for an asset restricted by OpenDAMP or
// OpenAMP, whose rules bar an output to the keyless drip script. An order paid in one must commit
// FEE_BPS = 0. A pool holds and is paid in both of its assets, so it refuses a restricted one.
export function validateTapData(policy, templateId, rawTapData, {
  assetARequiresFee = true,
  assetBRequiresFee = true,
} = {}) {
  if (typeof assetARequiresFee !== 'boolean' || typeof assetBRequiresFee !== 'boolean') {
    fail('SEQDEX1_INPUT', 'assetARequiresFee and assetBRequiresFee must be booleans');
  }
  const t = decodeTapData(templateId, rawTapData);
  checkIntrinsicTerms(t);
  if (templateId === TEMPLATE_POOL && (!assetARequiresFee || !assetBRequiresFee)) {
    fail('SEQDEX1_RESTRICTED_POOL', 'A pool cannot hold a restricted asset');
  }
  if (assetBRequiresFee) {
    checkFee(policy, t);
  } else if (t.feeBps !== 0n) {
    fail('SEQDEX1_FEE_BPS', `FEE_BPS is ${t.feeBps} on a restricted payment asset, which cannot pay it`);
  }
  return t;
}

const isP2WPKH = (spk) => spk.length === 22 && spk[0] === 0x00 && spk[1] === 20;
const isP2TR = (spk) => spk.length === 34 && spk[0] === 0x51 && spk[1] === 32;

// Accepts only what the hook does, and nothing without one.
function verifyRestrictedPayout(spk, key, restrictedHook) {
  if (!isP2TR(spk)) fail('SEQDEX1_PAYOUT_SCRIPT', 'Restricted payout script is not P2TR');
  if (!key) fail('SEQDEX1_MISSING_KEY', 'P2TR payout script comes without a verification key');
  let accepted = false;
  let cause = null;
  if (typeof restrictedHook === 'function') {
    try {
      accepted = restrictedHook({ spk: spk.slice(), optionalKey: key.slice() }) === true;
    } catch (e) {
      cause = e;
    }
  }
  if (!accepted) {
    fail('SEQDEX1_RESTRICTED_PAYOUT', 'Payout script is not a validated restricted holder script', { cause });
  }
}

// Accepts a payout script one holder controls: P2WPKH with no key, or P2TR whose output key is
// optionalKey tweaked with no script tree. Any script with a hidden branch could be a covenant whose
// own outputs satisfy the maker's credit, which would let a taker keep the payment.
//
// A P2TR that is not key-only goes to restrictedHook, if there is one. No hook can admit any other
// kind of script.
export function verifyMakerPayout(payoutSpk, optionalKey = null, restrictedHook = null) {
  const spk = toBytes(payoutSpk, 'payout script');
  const given = optionalKey == null ? null : toBytes(optionalKey, 'optional key', 32);
  const key = given && !isZero(given) ? given : null;
  if (isP2WPKH(spk)) {
    if (key) fail('SEQDEX1_UNEXPECTED_KEY', 'P2WPKH payout script comes with a verification key');
    return;
  }
  if (!isP2TR(spk)) fail('SEQDEX1_PAYOUT_SCRIPT', 'Payout script is neither P2WPKH nor P2TR');
  if (!key) fail('SEQDEX1_MISSING_KEY', 'P2TR payout script comes without a verification key');
  if (bytesEqual(taprootOutputKey(key).outputKey, spk.subarray(2))) return;
  if (restrictedHook == null) {
    fail('SEQDEX1_NOT_KEY_ONLY', 'P2TR payout script is not the key-only output of its internal key');
  }
  verifyRestrictedPayout(spk, key, restrictedHook);
}

// Judges everything a disclosure says about its offer: the terms, and that the payout script is the
// preimage of the terms' MAKER and is one holder's. Returns the decoded terms.
//
// It does not see the transaction: that the output at vout is the template's output for these terms
// is for verifySwapSnapshot, or the caller, to check.
export function validateDisclosure(policy, disclosure, { assetARequiresFee = true, assetBRequiresFee = true } = {}) {
  const d = normalizeDisclosure(disclosure);
  checkDisclosureForm(d);
  const t = validateTapData(policy, d.template, d.tapData, { assetARequiresFee, assetBRequiresFee });
  if (d.template === TEMPLATE_POOL) return t;
  if (!bytesEqual(t.makerHash, sha256(d.makerPayoutSpk))) {
    fail('SEQDEX1_MAKER_HASH', 'Payout script is not the preimage of MAKER');
  }
  // A restricted payment asset is paid only to a script the hook accepts, and any other never is.
  if (assetBRequiresFee) verifyMakerPayout(d.makerPayoutSpk, d.optionalKey);
  else verifyRestrictedPayout(d.makerPayoutSpk, d.optionalKey, policy?.restrictedHook);
  return t;
}

// ---- 4. The order walk ----

function toPrice(o, label) {
  const want = toU64(o?.want, `${label} want`);
  const offer = toU64(o?.offer, `${label} offer`);
  if (offer === 0n) fail('SEQDEX1_ZERO_OFFER', `${label} has a zero offer amount`);
  return { want, offer };
}

const comparePrices = (p, q) => compareNumbers(p.want * q.offer, q.want * p.offer);

// Compares two prices { want, offer } as exact rationals want/offer. The lower one is the better
// for the taker.
export function comparePrice(p, q) {
  return comparePrices(toPrice(p, 'price'), toPrice(q, 'price'));
}

// Sorts copies by the keys each offer maps to. Strings are ordered by their UTF-8 bytes.
function sortOffers(offers, normalize, compare) {
  return toList(offers, 'offers')
    .map((o, i) => {
      const price = toPrice(o, `offer ${i}`);
      const maker = o.makerPubkey ?? '';
      const id = o.offerId ?? '';
      if (typeof maker !== 'string' || typeof id !== 'string') {
        fail('SEQDEX1_INPUT', `offer ${i} has a maker key or offer id that is not a string`);
      }
      const offer = { ...o, ...price };
      return { offer, price, maker: utf8(maker), id: utf8(id), ...normalize(o, i) };
    })
    .sort((a, b) => comparePrices(a.price, b.price) || compare(a, b))
    .map((k) => k.offer);
}

// Offers resting in confirmed outputs, one side of one market: price ascending, then block height,
// transaction index and output index. Every client with the same set computes the same walk. If a set
// names an output twice at one price, the maker key and then the offer id order the two.
// offer: { want, offer, blockHeight, txIndex, vout, makerPubkey, offerId }
export function sortFundedOffers(offers) {
  return sortOffers(
    offers,
    (o, i) => ({
      height: toUint(o.blockHeight, MAX_U32, `offer ${i} blockHeight`),
      tx: toUint(o.txIndex, MAX_U32, `offer ${i} txIndex`),
      vout: toUint(o.vout, MAX_U32, `offer ${i} vout`),
    }),
    (a, b) => a.height - b.height || a.tx - b.tx || a.vout - b.vout
      || compareBytes(a.maker, b.maker) || compareBytes(a.id, b.id),
  );
}

// Interactive or quoted offers, which only their maker settles: price ascending, then
// min(signedCreatedAt, localFirstSeen), then SHA256(offerId), then the maker key.
// offer: { want, offer, signedCreatedAt, localFirstSeen, makerPubkey, offerId }
export function sortUnfundedOffers(offers) {
  return sortOffers(
    offers,
    (o, i) => {
      const signed = toU64(o.signedCreatedAt, `offer ${i} signedCreatedAt`);
      const seen = toU64(o.localFirstSeen, `offer ${i} localFirstSeen`);
      return { time: signed < seen ? signed : seen, idHash: sha256(utf8(o.offerId ?? '')) };
    },
    (a, b) => compareNumbers(a.time, b.time) || compareBytes(a.idHash, b.idHash) || compareBytes(a.maker, b.maker),
  );
}

// The walk over one side of one market. Funded and unfunded offers have no common order, so each
// keeps its own list. The input is left as it was.
export function walkOrderBook({ funded = [], unfunded = [] } = {}) {
  return { funded: sortFundedOffers(funded), unfunded: sortUnfundedOffers(unfunded) };
}

// ---- 5. Blocks, peers and finality ----

function toBlockRef(ref, label) {
  const hash = toBytes(ref?.hash, `${label} hash`, 32);
  return { height: toUint(ref.height, MAX_U32, `${label} height`), hash };
}

const sameBlock = (a, b) => a.height === b.height && bytesEqual(a.hash, b.hash);

// The 36 bytes of a Bitcoin anchor: its height (little-endian) and its hash. Genesis height is valid
// and a null hash never is.
export function parseAnchor(raw) {
  const b = toBytes(raw, 'anchor');
  if (b.length !== 36) fail('SEQDEX1_ANCHOR', `Anchor is ${b.length} bytes, not 36`);
  const hash = b.slice(4);
  if (isZero(hash)) fail('SEQDEX1_ANCHOR', 'Anchor hash is null');
  return { height: new DataView(b.buffer).getUint32(0, true), hash };
}

// Reads the SER_GETHASH preimage of a Sequentia header: the signed bytes with the challenge or
// dynafed parameters, without solutions and witnesses. All of it is hashed, so the returned block
// hash commits to the parent, the Merkle root, the height and the anchor.
export function parseSequentiaHeaderPreimage(raw) {
  const b = toBytes(raw, 'Sequentia header');
  if (b.length <= 112) fail('SEQUENTIA_HEADER_MALFORMED', 'Truncated anchored Sequentia header');
  return {
    block: { height: new DataView(b.buffer).getUint32(72, true), hash: sha256d(b) },
    parent: b.slice(4, 36),
    merkleRoot: b.slice(36, 68),
    anchor: parseAnchor(b.slice(76, 112)),
  };
}

function toHeader(h) {
  if (!h || typeof h !== 'object') fail('SEQDEX1_INPUT', 'Sequentia header is not an object');
  return { block: toBlockRef(h.block, 'block'), parent: toBytes(h.parent, 'parent', 32) };
}

// The anchor itself counts as the first confirmation.
export function checkAnchorDepth(anchorHeight, tipHeight, minDepth) {
  toUint(anchorHeight, MAX_U32, 'anchor height');
  toUint(tipHeight, MAX_U32, 'tip height');
  toUint(minDepth, MAX_U32, 'minimum depth');
  if (minDepth === 0 || tipHeight < anchorHeight || tipHeight - anchorHeight + 1 < minDepth) {
    fail('ANCHOR_DEPTH_BELOW_MINIMUM', 'Invalid or insufficient anchor depth');
  }
}

function addPeer(seen, id) {
  if (typeof id !== 'string' || id === '' || /^[\s\u0085]|[\s\u0085]$/.test(id) || seen.has(id)) {
    fail('INSUFFICIENT_PEER_QUORUM', 'Empty, malformed or repeated peer ID');
  }
  seen.add(id);
}

// A tip must not be below the block, and is at its height only if it is that block.
function checkTip(tip, block, label) {
  if (isZero(tip.hash) || tip.height < block.height
    || (tip.height === block.height) !== bytesEqual(tip.hash, block.hash)) {
    fail('PEER_DISAGREEMENT', `Inconsistent ${label} tip`);
  }
}

// M_BTC >= 2 distinct peers { peerId, anchor, tip }, unanimous on the anchor and the tip, including
// any beyond the minimum. Returns the tip.
export function verifyBitcoinPeers(peers, anchor) {
  const want = toBlockRef(anchor, 'anchor');
  if (toList(peers, 'Bitcoin peers').length < MIN_BITCOIN_QUORUM || isZero(want.hash)) {
    fail('INSUFFICIENT_PEER_QUORUM', `Fewer than ${MIN_BITCOIN_QUORUM} Bitcoin peers, or a null anchor`);
  }
  const tip = toBlockRef(peers[0]?.tip, 'Bitcoin tip');
  checkTip(tip, want, 'Bitcoin');
  const seen = new Set();
  for (const p of peers) {
    addPeer(seen, p?.peerId);
    if (!sameBlock(toBlockRef(p.anchor, 'anchor'), want) || !sameBlock(toBlockRef(p.tip, 'Bitcoin tip'), tip)) {
      fail('PEER_DISAGREEMENT', 'Bitcoin peers disagree on the anchor or the tip');
    }
  }
  return tip;
}

// M_SEQ >= 3 distinct peers { peerId, block, anchor, tip, ... }, unanimous with the locally hashed
// header and on the tip. Returns the tip.
export function verifySequentiaPeers(peers, header) {
  const block = toBlockRef(header?.block, 'block');
  const anchor = toBlockRef(header?.anchor, 'anchor');
  if (toList(peers, 'Sequentia peers').length < MIN_SEQUENTIA_QUORUM || isZero(block.hash) || isZero(anchor.hash)) {
    fail('INSUFFICIENT_PEER_QUORUM', `Fewer than ${MIN_SEQUENTIA_QUORUM} Sequentia peers, or a null header`);
  }
  const tip = toBlockRef(peers[0]?.tip, 'Sequentia tip');
  checkTip(tip, block, 'Sequentia');
  const seen = new Set();
  for (const p of peers) {
    addPeer(seen, p?.peerId);
    if (!sameBlock(toBlockRef(p.block, 'block'), block) || !sameBlock(toBlockRef(p.anchor, 'anchor'), anchor)
      || !sameBlock(toBlockRef(p.tip, 'Sequentia tip'), tip)) {
      fail('PEER_DISAGREEMENT', 'Sequentia peers disagree on the block, the anchor or the tip');
    }
  }
  return tip;
}

// Sequentia Core's PosFinalSigDigest. The block hash it signs commits to the anchor, the parent and
// the Merkle root.
export function finalityDigest(genesis, height, epoch, blockHash) {
  const numbers = new DataView(new ArrayBuffer(8));
  numbers.setUint32(0, toUint(height, MAX_U32, 'height'), true);
  numbers.setUint32(4, toUint(epoch, MAX_U32, 'epoch'), true);
  return sha256(concatBytes(
    utf8('SEQ/FINAL/2'),
    toBytes(genesis, 'genesis', 32),
    new Uint8Array(numbers.buffer),
    toBytes(blockHash, 'block hash', 32),
  ));
}

// The least number of seats that certify a block on a committee of `totalSeats`.
export function finalityQuorum(totalSeats, rule = QUORUM_CONSENSUS) {
  if (typeof totalSeats !== 'bigint' && !Number.isSafeInteger(totalSeats)) {
    fail('FINALITY_COMMITTEE_INVALID', 'Committee seat count must be a bigint or safe integer');
  }
  const k = BigInt(totalSeats);
  if (k <= 0n) fail('FINALITY_COMMITTEE_INVALID', 'Committee has no seats');
  const majority = k / 2n + 1n + (k % 2n);
  const consensus = majority > k ? k : majority;
  if (rule === QUORUM_CONSENSUS) return consensus;
  if (rule !== QUORUM_TWO_THIRDS) fail('SEQDEX1_POLICY', `Unknown quorum rule ${String(rule)}`);
  const twoThirds = (2n * k + 2n) / 3n;
  return twoThirds > consensus ? twoThirds : consensus;
}

// Verifies a posfinproof for a Sequentia block: binds it to the block, its parent and the epoch,
// counts the distinct signers' seats, then has the aggregate signature checked.
//
// header:    { block: { height, hash }, parent }, from parseSequentiaHeaderPreimage
// committee: { epoch, validators: [{ id, publicKey (48 bytes), seats }] }, the trusted seat counts
//            for the block's parent. Public keys must have proven possession at registration.
// proof:     { block, parent, epoch, signers: [id], signature (96 bytes) } and, where the source
//            reports one, anchor: { height, hash }, which must then be the header's own.
// blsVerify: ({ publicKeys, digest, signature, dst }) => true, or a promise of it, for a valid
//            same-message aggregate. It must refuse invalid encodings, infinity and points outside
//            the right subgroups. Anything but true refuses the proof.
export async function verifyFinality({
  genesis,
  header,
  committee,
  proof,
  blsVerify,
  quorumRule = QUORUM_CONSENSUS,
} = {}) {
  const chain = toBytes(genesis, 'genesis', 32);
  const { block, parent } = toHeader(header);
  if (!committee || !proof) fail('FINALITY_TARGET_MISMATCH', 'Missing committee or finality proof');
  const epoch = toUint(committee.epoch, MAX_U32, 'committee epoch');
  if (isZero(chain) || isZero(block.hash) || isZero(parent) || block.height === 0
    || !sameBlock(toBlockRef(proof.block, 'proof block'), block)
    || !bytesEqual(toBytes(proof.parent, 'proof parent', 32), parent)
    || proof.epoch !== epoch) {
    fail('FINALITY_TARGET_MISMATCH', 'Finality proof is for another block, parent or epoch');
  }
  if (proof.anchor != null
    && !sameBlock(toBlockRef(proof.anchor, 'proof anchor'), toBlockRef(header.anchor, 'anchor'))) {
    fail('FINALITY_TARGET_MISMATCH', 'Finality proof names another Bitcoin anchor');
  }
  const signature = toBytes(proof.signature, 'aggregate signature', 96);
  if (typeof blsVerify !== 'function' || isZero(signature)) {
    fail('FINALITY_SIGNATURE_MISSING', 'Missing aggregate verifier or signature');
  }

  const unsigned = new Map();
  const keys = new Set();
  let total = 0n;
  for (const v of toList(committee.validators, 'validators')) {
    const id = toUint(v?.id, MAX_U32, 'validator id');
    const publicKey = toBytes(v.publicKey, 'validator key', 48);
    const seats = toU64(v.seats, 'validator seats');
    const hex = bytesToHex(publicKey);
    if (unsigned.has(id) || keys.has(hex) || isZero(publicKey) || seats === 0n) {
      fail('FINALITY_COMMITTEE_INVALID', `Invalid or duplicate validator ${id}`);
    }
    unsigned.set(id, { publicKey, seats });
    keys.add(hex);
    total += seats;
  }
  const quorum = finalityQuorum(total, quorumRule);

  let signed = 0n;
  const publicKeys = [];
  for (const id of toList(proof.signers, 'signers')) {
    const v = unsigned.get(id);
    if (!v) fail('FINALITY_SIGNER_INVALID', `Unknown or repeated signer ${String(id)}`);
    unsigned.delete(id);
    signed += v.seats;
    publicKeys.push(v.publicKey);
  }
  if (signed < quorum) {
    fail('FINALITY_QUORUM', `${signed} of ${total} seats signed, below the quorum of ${quorum}`);
  }

  let valid = false;
  let cause = null;
  try {
    valid = await blsVerify({
      publicKeys,
      digest: finalityDigest(chain, block.height, epoch, block.hash),
      signature,
      dst: FINALITY_BLS_DST,
    }) === true;
  } catch (e) {
    cause = e;
  }
  if (!valid) fail('FINALITY_SIGNATURE_INVALID', 'Aggregate finality signature is invalid', { cause });
  return { signedSeats: signed, totalSeats: total, quorum };
}

// ---- 6. Funding evidence ----

// Folds a SHA256d branch { index, txCount, siblings } from leaf to root. The synthetic sibling of an
// odd last node is left out. Equal real siblings are ambiguous (CVE-2012-2459) at any level. The root
// does not commit to txCount, which needs corroborating on its own.
//
// computeMerkleRoot in light-verify.js reads the Esplora form instead, which spells out the
// synthetic siblings and has no width.
export function verifyMerkleBranch(txid, merkleRoot, proof) {
  let node = toBytes(txid, 'txid', 32);
  const root = toBytes(merkleRoot, 'Merkle root', 32);
  let index = toUint(proof?.index, MAX_U32, 'Merkle index');
  let width = toUint(proof.txCount, MAX_U32, 'transaction count');
  const path = toList(proof.siblings, 'Merkle siblings');
  if (width > 2 ** MAX_MERKLE_DEPTH || index >= width || path.length > MAX_MERKLE_DEPTH) {
    fail('MERKLE_PROOF_INVALID', 'Invalid Merkle tree size, index or depth');
  }
  let used = 0;
  while (width > 1) {
    let pair = [node, node];
    if ((index ^ 1) < width) {
      const sibling = used < path.length ? toBytes(path[used], 'Merkle sibling', 32) : null;
      if (!sibling || bytesEqual(sibling, node)) {
        fail('MERKLE_PROOF_INVALID', 'Missing or duplicate Merkle sibling');
      }
      used += 1;
      pair = index & 1 ? [sibling, node] : [node, sibling];
    }
    node = sha256d(concatBytes(...pair));
    index >>>= 1;
    width = Math.ceil(width / 2);
  }
  if (used !== path.length || !bytesEqual(node, root)) {
    fail('MERKLE_PROOF_INVALID', 'Excess Merkle siblings or wrong root');
  }
}

// Reads a Sequentia transaction, with its witnesses only where `witnesses` allows them. An issuance
// carries a 1-byte denomination after its inflation keys, which Elements does not have.
function readAnyTransaction(raw, witnesses) {
  const b = toBytes(raw, 'transaction');
  const view = new DataView(b.buffer);
  let at = 0;
  const bad = (why) => fail('TX_MALFORMED', `Malformed transaction: ${why}`);
  const take = (n) => {
    if (n > b.length - at) bad(`truncated at byte ${at}`);
    at += n;
    return at - n;
  };
  const byte = () => b[take(1)];
  // light-verify.js words its CompactSize errors for headers.
  const compact = (read) => {
    try {
      const r = read(b, at);
      at = r.nextOffset;
      return r;
    } catch {
      return bad(`invalid length at byte ${at}`);
    }
  };
  const count = () => compact(readCompactSize).value;
  const script = () => compact(readVarBytes).data.slice();
  // A confidential value: null, explicit (8 bytes, big-endian) or a 33-byte commitment.
  const amount = () => {
    const prefix = byte();
    if (prefix === 0) return { isNull: true, value: null };
    if (prefix === 1) return { isNull: false, value: view.getBigUint64(take(8), false) };
    if (prefix === 8 || prefix === 9) {
      take(32);
      return { isNull: false, value: null };
    }
    return bad(`value prefix ${prefix}`);
  };

  take(4); // version
  const flag = byte();
  if (flag !== 0 && !(witnesses && flag === 1)) bad(witnesses ? `witness flag ${flag}` : 'witness flag is not zero');
  const inputCount = count();
  for (let i = 0; i < inputCount; i++) {
    take(32);
    const index = view.getUint32(take(4), true);
    script();
    take(4);
    if (index === MAX_U32 || index < 0x80000000) continue;
    take(64); // blinding nonce and entropy
    const issued = amount();
    const keys = amount();
    if (issued.isNull && keys.isNull) bad(`input ${i} has a null issuance`);
    take(1); // denomination
  }
  const outputs = [];
  const outputCount = count();
  for (let i = 0; i < outputCount; i++) {
    const assetPrefix = byte();
    if (assetPrefix !== 1 && assetPrefix !== 10 && assetPrefix !== 11) bad(`output ${i} has asset prefix ${assetPrefix}`);
    const assetAt = take(32);
    const { isNull, value } = amount();
    if (isNull) bad(`output ${i} has a null value`);
    const noncePrefix = byte();
    if (noncePrefix > 3) bad(`output ${i} has nonce prefix ${noncePrefix}`);
    if (noncePrefix !== 0) take(32);
    outputs.push({
      asset: assetPrefix === 1 ? b.slice(assetAt, assetAt + 32) : null, // null when confidential
      value, // null when confidential
      hasNonce: noncePrefix !== 0,
      script: script(),
    });
  }
  take(4); // lock time
  const end = at;
  // All witnesses come after the lock time: for each input its two issuance proofs, its stack and its
  // peg-in stack, then for each output its two proofs.
  const stacks = [];
  if (flag === 1) {
    let held = 0;
    const proof = () => { held += script().length; };
    const stack = () => {
      const items = [];
      for (let n = count(); n > 0; n--) items.push(script());
      held += items.length;
      return items;
    };
    for (let i = 0; i < inputCount; i++) {
      proof();
      proof();
      stacks.push(stack());
      stack();
    }
    for (let i = 0; i < outputCount; i++) {
      proof();
      proof();
    }
    // A node writes the flag only for a transaction that has a witness, and refuses it on any other.
    if (held === 0) bad('a witness flag with no witness');
  }
  if (at !== b.length) bad(`${b.length - at} trailing bytes`);
  return { bytes: b, end, inputCount, outputs, stacks };
}

// Reads the input count and the outputs of a stripped Sequentia transaction (witness flag 0).
export function readStrippedTransaction(raw) {
  const { inputCount, outputs } = readAnyTransaction(raw, false);
  return { inputCount, outputs };
}

// Reads a whole transaction as a node relays it: its txid, which commits to the outputs and not to the
// witnesses, its outputs, and the witness stack of each input (none without the witness flag).
export function readTransaction(raw) {
  const { bytes, end, inputCount, outputs, stacks } = readAnyTransaction(raw, true);
  const stripped = bytes.slice(0, end);
  stripped[4] = 0;
  return { txid: sha256d(stripped), strippedTx: stripped, inputCount, outputs, witnesses: stacks };
}

// ---- 7. The six-step pipeline ----

// Runs one check of the pipeline. A failure keeps the step (1 to 6) and the stable step code of
// pkg/lightverify, with the failed check's own error as its cause.
function stepFailure(step, code, error) {
  const e = new VerificationError(code, `step ${step} (${code}): ${error.message}`, { step, cause: error });
  e.cause = error;
  return e;
}

function atStep(step, code, check) {
  try {
    return check();
  } catch (error) {
    throw stepFailure(step, code, error);
  }
}

// Even when some heights are absent, anchors cannot move backwards.
function checkBlockSequence(headers) {
  const byHeight = new Map();
  for (const h of headers) {
    const prior = byHeight.get(h.block.height);
    if (prior && !sameBlock(prior.block, h.block)) fail('PEER_DISAGREEMENT', 'Conflicting blocks at one height');
    byHeight.set(h.block.height, h);
  }
  const sorted = [...byHeight.values()].sort((a, b) => a.block.height - b.block.height);
  for (let i = 1; i < sorted.length; i++) {
    const [prev, next] = [sorted[i - 1], sorted[i]];
    if (prev.anchor.height > next.anchor.height) {
      fail('SEQDEX1_BLOCK_SEQUENCE', 'Sequentia anchor height decreased');
    }
    if (next.block.height - prev.block.height === 1 && !bytesEqual(next.parent, prev.block.hash)) {
      fail('SEQDEX1_BLOCK_SEQUENCE', 'Adjacent Sequentia blocks do not link');
    }
  }
}

// Checks every 80-byte header from the trusted checkpoint through the agreed tip, inclusive, and that
// each anchor is on that chain. config: { checkpoint, powLimit, minWork, allowMinDifficulty }, as in
// verifySwapSnapshot.
export function verifyBitcoinChainToTip(config, tipRef, headers, anchors = []) {
  const tip = toBlockRef(tipRef, 'Bitcoin tip');
  const { powLimit, minWork = null } = config;
  const checkpoint = toBlockRef(config.checkpoint, 'checkpoint');
  if (typeof powLimit !== 'bigint' || powLimit <= 0n || powLimit >= 1n << 256n) {
    fail('SEQDEX1_POLICY', 'Missing or invalid proof-of-work limit');
  }
  if (minWork != null && (typeof minWork !== 'bigint' || minWork < 0n)) {
    fail('SEQDEX1_POLICY', 'Invalid minimum chain work');
  }
  if (toList(headers, 'Bitcoin headers').length !== tip.height - checkpoint.height + 1) {
    fail('BITCOIN_CHAIN_BROKEN_LINK', 'Header count does not span the checkpoint to the tip');
  }
  const display = (hash) => bytesToHex(reverseBytes(hash));
  const chain = verifyBitcoinHeaderChain({
    checkpoint: { height: checkpoint.height, hash: display(checkpoint.hash) },
    headers: headers.map((h) => toBytes(h, 'Bitcoin header', 80)),
    powLimit,
    allowMinDifficultyBlocks: config.allowMinDifficulty === true,
    minChainWork: minWork,
  });
  if (chain.startHeight !== checkpoint.height || chain.tipHash !== display(tip.hash)) {
    fail('BITCOIN_CHECKPOINT_MISMATCH', 'Headers do not run from the checkpoint to the agreed tip');
  }
  for (const a of anchors.map((ref) => toBlockRef(ref, 'anchor'))) {
    if (chain.byHeight.get(a.height)?.blockHash !== display(a.hash)) {
      fail('ANCHOR_UNDONE', `Anchor is absent from the Bitcoin chain at height ${a.height}`);
    }
  }
}

function committeeFor(committees, parent) {
  const key = bytesToHex(parent);
  if (committees instanceof Map) return committees.get(key);
  return committees && Object.hasOwn(committees, key) ? committees[key] : undefined;
}

async function checkFinality(config, o, header, tip) {
  atStep(2, 'anchor_depth', () => {
    const local = toUint(config.minAnchorDepth ?? 0, MAX_U32, 'minimum anchor depth');
    if (local === 0) fail('SEQDEX1_POLICY', 'Missing local anchor depth requirement');
    checkAnchorDepth(header.anchor.height, tip.height, Math.max(local, toUint(o.minAnchorDepth ?? 0, MAX_U32, 'offer anchor depth')));
  });
  atStep(2, 'anchor_status', () => {
    const depth = tip.height - header.anchor.height + 1;
    for (const p of o.sequentiaPeers) {
      if (p.posFinal !== true || p.chainOperational !== true || p.unresolvedConflict !== false
        || p.anchorStatus !== 'standing' || !(Number.isSafeInteger(p.anchorDepth) && p.anchorDepth >= depth)) {
        fail('FINALITY_STATUS', `Peer ${p.peerId} reports an unsafe finality status or insufficient depth`);
      }
    }
  });
  try {
    await verifyFinality({
      genesis: config.genesis,
      header,
      committee: committeeFor(config.committees, header.parent),
      proof: o.finality,
      blsVerify: config.blsVerify,
      quorumRule: config.quorumRule,
    });
  } catch (error) {
    throw stepFailure(2, 'posfinproof', error);
  }
}

function checkInclusion(o, root) {
  const { terms, proof, txid, strippedTx } = o;
  if (proof?.index === 0) fail('TX_FUNDING', 'A coinbase cannot co-spend a disclosure input');
  for (const p of o.sequentiaPeers) {
    if (p.unspent !== true || !bytesEqual(toBytes(p.txid, 'peer txid', 32), txid)
      || p.txCount !== proof?.txCount || p.txIndex !== proof?.index
      || p.vout !== terms.vout || p.pairVout !== terms.pairVout) {
      fail('TX_FUNDING', `Peer ${p.peerId} reports an unconfirmed, spent or different funding outpoint`);
    }
  }
  // A 64-byte transaction can pass for an inner Merkle node.
  if (strippedTx.length < 5 || strippedTx[4] !== 0 || strippedTx.length === 64 || !bytesEqual(sha256d(strippedTx), txid)) {
    fail('OFFER_TXID_INVALID', 'Invalid stripped funding transaction or txid');
  }
  verifyMerkleBranch(txid, root, proof);
  const { inputCount, outputs } = readStrippedTransaction(strippedTx);
  if (inputCount === 0 || terms.vout >= outputs.length
    || (terms.template === TEMPLATE_POOL && terms.pairVout >= outputs.length)) {
    fail('TX_FUNDING', 'Missing funding input or output');
  }
  return outputs;
}

function checkTerms(policy, o, outputs) {
  const d = o.terms;
  if (bytesToHex(o.cmr) !== canonicalCmr(d.template)) fail('SEQDEX1_CMR', 'Unrecognized template CMR');
  const t = validateDisclosure(policy, d);
  verifyFundingOutput({ terms: d, poolBuy: o.poolBuy, minFeeBps: policy.minFeeBps }, outputs);
  return t;
}

// A fill of MIN_LOT must owe a fee atom at the minimum rate, even if the maker committed to a higher
// one. Both enabled directions are held to it. It takes the decoded terms and sees no transaction.
export function checkMinimumLot(t, minFeeBps = DEFAULT_MIN_FEE_BPS) {
  const floor = feeFloor({ minFeeBps });
  const minPayment = (BPS_DENOMINATOR + floor - 1n) / floor;
  if (ceilPrice(t.minLot, t.rateNum, t.rateDen) < minPayment || (t.bidNum > 0n && t.minLot < minPayment)) {
    fail('SEQDEX1_MIN_LOT', `A fill of MIN_LOT owes no fee at ${floor} bps`);
  }
}

// Checks that the outputs of a transaction are the covenant a disclosure describes, under its
// template's published CMR, in the explicit assets it names and with enough in them to fill. The
// disclosure's own form and terms are checked first, whoever calls. It judges neither the fee the maker
// committed to nor the payout script: validateDisclosure does. `minFeeBps` is the relay's minimum fee.
export function verifyFundingOutput({ terms, poolBuy = false, minFeeBps = DEFAULT_MIN_FEE_BPS }, rawOutputs) {
  const { disclosure: d, terms: t } = readDisclosure(terms);
  const outputs = toList(rawOutputs, 'outputs');
  checkMinimumLot(t, minFeeBps);
  if (d.vout >= outputs.length || (d.template === TEMPLATE_POOL && d.pairVout >= outputs.length)) {
    fail('TX_FUNDING', 'Missing funding output');
  }
  if (poolBuy && t.bidNum === 0n) fail('SEQDEX1_TERMS', 'Offer has no pool bid');
  const { scriptPubKey } = deriveCovenantOutput(canonicalCmr(d.template), d.tapData);
  const matches = (out, asset) => out?.asset != null && bytesEqual(out.asset, asset)
    && out.value != null && out.value > 0n && !out.hasNonce && bytesEqual(out.script, scriptPubKey);
  const base = outputs[d.vout];
  if (!matches(base, t.assetA) || (!poolBuy && base.value < t.minLot)) {
    fail('SEQDEX1_FUNDING_OUTPUT', 'Funding output does not match the covenant or its minimum lot');
  }
  if (d.template === TEMPLATE_POOL) {
    const quote = outputs[d.pairVout];
    if (!matches(quote, t.assetB)) fail('SEQDEX1_FUNDING_OUTPUT', 'Invalid paired pool output');
    // A pool lists only what it holds above its reserves.
    if (poolBuy ? quote.value <= t.reserveQuote : base.value < t.reserveBase + t.minLot) {
      fail('SEQDEX1_POOL_DEPTH', 'Insufficient pool depth above its reserves');
    }
  }
}

// The txid leaves witnesses out. The disclosure's bytes rest on the peers that agree on them, at
// least one of which must be honest.
function checkDisclosure(o) {
  const stacks = o.sequentiaPeers.map((p) => toList(p.witness, 'witness stack').map((w) => toBytes(w, 'witness item')));
  const [first, ...rest] = stacks;
  const { disclosure: d } = parseDisclosureWitness(first);
  for (const stack of rest) {
    if (stack.length !== first.length || !stack.every((w, i) => bytesEqual(w, first[i]))) {
      fail('PEER_DISAGREEMENT', 'Peers report different disclosure witnesses');
    }
  }
  if (!bytesEqual(encodeDisclosurePayload(d), encodeDisclosurePayload(o.terms))) {
    fail('SEQDEX1_DISCLOSURE_MISMATCH', 'Disclosed terms differ from the offer');
  }
}

function checkCompletionPeers(readyPeers) {
  const seen = new Set();
  for (const p of toList(readyPeers, 'completion peers')) {
    const reported = p !== null && typeof p === 'object';
    addPeer(seen, reported ? p.peerId : p);
    if (reported && p.ready !== true) {
      fail('PEER_DISAGREEMENT', `Completion peer ${p.peerId} is not ready for this snapshot`);
    }
  }
  if (seen.size < MIN_COMPLETION_QUORUM) {
    fail('INSUFFICIENT_PEER_QUORUM', `Fewer than ${MIN_COMPLETION_QUORUM} ready completion peers`);
  }
}

function walkSnapshot(offers, checked, readyPeers) {
  atStep(6, 'completion', () => checkCompletionPeers(readyPeers));
  const claimed = new Set();
  let market = null;
  const book = offers.map((o, i) => {
    const d = o.terms;
    const { header, terms: t } = checked[i];
    const txid = bytesToHex(o.txid);
    atStep(6, 'duplicate_output', () => {
      for (const vout of d.template === TEMPLATE_POOL ? [d.vout, d.pairVout] : [d.vout]) {
        const outpoint = `${txid}:${vout}`;
        if (claimed.has(outpoint)) fail('SEQDEX1_DUPLICATE_OUTPUT', 'Funding output is claimed twice');
        claimed.add(outpoint);
      }
    });
    const assets = [bytesToHex(t.assetA), bytesToHex(t.assetB)];
    const side = (o.poolBuy ? assets.reverse() : assets).join(':');
    atStep(6, 'market', () => {
      if (market != null && side !== market) fail('SEQDEX1_MARKET', 'Snapshot mixes markets or directions');
      market = side;
    });
    return {
      want: o.poolBuy ? t.bidDen : t.rateNum,
      offer: o.poolBuy ? t.bidNum : t.rateDen,
      blockHeight: header.block.height,
      txIndex: o.proof.index,
      vout: d.vout,
      makerPubkey: bytesToHex(t.makerKey),
      offerId: `${txid}:${d.vout}`,
      template: d.template,
    };
  });
  const sorted = atStep(6, 'walk', () => walkOrderBook({ funded: book }).funded.map((o) => Object.freeze(o)));
  return Object.freeze({
    walk: Object.freeze(sorted.filter((o) => o.template !== TEMPLATE_ROUND_ORDER)),
    roundOffers: Object.freeze(sorted.filter((o) => o.template === TEMPLATE_ROUND_ORDER)),
  });
}

// A private copy of plain data, so that nothing read before the asynchronous signature checks can
// change under the steps after them.
function snapshotOf(value) {
  try {
    return structuredClone(value);
  } catch {
    return fail('SEQDEX1_INPUT', 'Evidence is not plain data');
  }
}

function toOffer(raw) {
  const o = raw && typeof raw === 'object' ? raw : fail('SEQDEX1_INPUT', 'Offer is not an object');
  return {
    ...o,
    txid: toBytes(o.txid, 'txid', 32),
    strippedTx: toBytes(o.strippedTx, 'stripped transaction'),
    cmr: toBytes(o.cmr, 'CMR', 32),
    terms: normalizeDisclosure(o.terms),
    sequentiaPeers: toList(o.sequentiaPeers, 'Sequentia peers'),
    bitcoinPeers: toList(o.bitcoinPeers, 'Bitcoin peers'),
    poolBuy: o.poolBuy === true,
  };
}

// Verifies one side of a market at one pair of chain tips, and returns { walk, roundOffers } only
// once every offer has passed each step. A failure returns no partial book: it throws a
// VerificationError with details.step and the step's code.
//   1. header, seq_quorum, btc_quorum, snapshot_tip, snapshot_block: M_SEQ >= 3 and M_BTC >= 2
//   2. bitcoin_chain, anchor_depth, anchor_status, posfinproof
//   3. inclusion: the unspent funding output in the block
//   4. covenant: the template CMR, the policy and the derived output
//   5. disclosure: the SEQDEX1 witness the peers agree on
//   6. completion (N_comp >= 3), duplicate_output, market, walk
//
// config: the local trust inputs
//   genesis, checkpoint { height, hash }, powLimit (BigInt), minWork (BigInt, optional),
//   minAnchorDepth (at least 1), committees (a Map or object from the parent's hex to a committee),
//   blsVerify and quorumRule (see verifyFinality), policy { dripScript, minFeeBps },
//   allowMinDifficulty (testnet4's 20-minute exception)
// snapshot: { bitcoinHeaders (checkpoint through tip), offers, readyPeers }
//   readyPeers: the completion peers, each an id that confirmed readiness or { peerId, ready }.
//   One that is not ready refuses the snapshot.
// offer: {
//   header (SER_GETHASH preimage), finality (see verifyFinality), minAnchorDepth, txid,
//   strippedTx (with its zero witness flag), proof { index, txCount, siblings }, cmr,
//   terms (the disclosure), poolBuy (the pool buys BASE and offers QUOTE),
//   bitcoinPeers: [{ peerId, anchor, tip }],
//   sequentiaPeers: [{ peerId, block, tip, anchor, anchorDepth, posFinal, chainOperational,
//     unresolvedConflict, anchorStatus, txid, txIndex, txCount, vout, pairVout, unspent, witness }],
// }
// Peer IDs and observations must come from connections the caller has authenticated.
export async function verifySwapSnapshot(config, snapshot) {
  if (!config || typeof config !== 'object') fail('SEQDEX1_INPUT', 'Configuration is not an object');
  const { blsVerify, policy, ...plain } = config;
  const cfg = { ...atStep(1, 'input', () => snapshotOf(plain)), blsVerify };
  const pol = { ...atStep(1, 'input', () => snapshotOf({ dripScript: policy?.dripScript, minFeeBps: policy?.minFeeBps })) };
  const { bitcoinHeaders, readyPeers, offers } = atStep(1, 'input', () => {
    const s = snapshotOf(snapshot ?? {});
    return { ...s, offers: toList(s.offers, 'offers').map(toOffer) };
  });
  atStep(1, 'empty_snapshot', () => {
    if (offers.length === 0) fail('SEQDEX1_INPUT', 'Snapshot has no offers');
  });

  let tips = null;
  const checked = offers.map((o) => {
    const header = atStep(1, 'header', () => parseSequentiaHeaderPreimage(o.header));
    const seq = atStep(1, 'seq_quorum', () => verifySequentiaPeers(o.sequentiaPeers, header));
    const btc = atStep(1, 'btc_quorum', () => verifyBitcoinPeers(o.bitcoinPeers, header.anchor));
    atStep(1, 'snapshot_tip', () => {
      if (tips && (!sameBlock(seq, tips.seq) || !sameBlock(btc, tips.btc))) {
        fail('PEER_DISAGREEMENT', 'Offers are at different chain tips');
      }
    });
    tips = { seq, btc };
    return { header };
  });
  const headers = checked.map((c) => c.header);
  atStep(1, 'snapshot_block', () => checkBlockSequence(headers));

  atStep(2, 'bitcoin_chain', () => verifyBitcoinChainToTip(cfg, tips.btc, bitcoinHeaders, headers.map((h) => h.anchor)));
  for (const [i, o] of offers.entries()) await checkFinality(cfg, o, headers[i], tips.btc);

  for (const [i, o] of offers.entries()) {
    checked[i].outputs = atStep(3, 'inclusion', () => checkInclusion(o, headers[i].merkleRoot));
  }
  for (const [i, o] of offers.entries()) {
    checked[i].terms = atStep(4, 'covenant', () => checkTerms(pol, o, checked[i].outputs));
  }
  for (const o of offers) atStep(5, 'disclosure', () => checkDisclosure(o));
  return walkSnapshot(offers, checked, readyPeers);
}

// Runs the same six steps on one offer.
export async function verifyOrderOffer(config, { bitcoinHeaders, offer, readyPeers } = {}) {
  return verifySwapSnapshot(config, { bitcoinHeaders, offers: [offer], readyPeers });
}
