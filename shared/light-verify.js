// Pure, zero-dependency client-side light verifier for Sequentia & Bitcoin:
// - FIPS 180-4 SHA-256 / SHA256d
// - Raw Sequentia block header parsing, SHA256d verification & direct 36-byte
//   Bitcoin anchor extraction from verified raw header bytes (never /anchorstatus)
// - Bitcoin 80-byte PoW header-chain verification from checkpoint (consensus
//   mainnet/testnet4 powLimit, epoch difficulty continuity, 2016-block [0.25x, 4x]
//   retarget bounds, testnet4 20-minute min-difficulty rule, optional minChainWork)
//   and client-side Bitcoin anchoring supremacy check (orphaned anchors -> undone)
// - Transaction Merkle inclusion proof verification against verified merkle_root
// - Multi-peer cross-check quorum (M >= 3 distinct Sequentia hosts / >= 2 distinct
//   Bitcoin hosts, or trusted 127.0.0.1 / localhost loopback override) halting on
//   ANY peer disagreement

export const MIN_SEQUENTIA_QUORUM = 3;
export const MIN_BITCOIN_QUORUM = 2;

export const BITCOIN_POW_LIMIT_MAINNET = 0x00000000ffffffffffffffffffffffffffffffffffffffffffffffffffffffffn;
export const BITCOIN_POW_LIMIT_REGTEST = 0x7fffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffn;

export const BITCOIN_RETARGET_INTERVAL = 2016;
export const BITCOIN_TARGET_SPACING_SEC = 600;
export const BITCOIN_TARGET_TIMESPAN_SEC = BITCOIN_RETARGET_INTERVAL * BITCOIN_TARGET_SPACING_SEC; // 1,209,600s
export const DEFAULT_VERIFY_TIMEOUT_MS = 10_000;

const MAX_COMPACT_SIZE = 0x02000000; // 32 MiB consensus serialization cap
const MAX_BITCOIN_CACHE_ENTRIES = 16;

// Per-network, per-checkpoint verified Bitcoin raw header cache for incremental tip extension.
const bitcoinHeaderChainCache = new Map();

export function clearBitcoinHeaderCache() {
  bitcoinHeaderChainCache.clear();
}

function makeBitcoinCacheKey({
  checkpoint,
  isTestnet,
  allowMinDifficultyBlocks,
  enforceDifficulty,
  powLimit,
}) {
  const net = isTestnet ? 'testnet' : 'mainnet';
  const cpHash = String(checkpoint.hash || '').toLowerCase();
  const cpBits = checkpoint.bits != null ? String(checkpoint.bits >>> 0) : '';
  const cpEpochBits = checkpoint.epochBits != null ? String(checkpoint.epochBits >>> 0) : '';
  const cpTime = Number.isInteger(checkpoint.timestamp) ? String(checkpoint.timestamp) : '';
  return `${net}|minDiff=${allowMinDifficultyBlocks ? 1 : 0}|enfDiff=${enforceDifficulty ? 1 : 0}|pow=${powLimit.toString(16)}|cp=${checkpoint.height}:${cpHash}:${cpBits}:${cpEpochBits}:${cpTime}`;
}

export class VerificationError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'VerificationError';
    this.code = code;
    this.details = details;
    this.retryable = Boolean(details && details.retryable);
    if (details && typeof details.status === 'string') {
      this.status = details.status;
    }
  }
}

// ---- FIPS 180-4 SHA-256 & SHA256d (pure, zero-dependency) ----

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function toUint8Array(data) {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  throw new TypeError('Expected Uint8Array or ArrayBuffer');
}

export function sha256(input) {
  const bytes = toUint8Array(input);
  const len = bytes.length;
  const paddedLen = Math.ceil((len + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[len] = 0x80;

  const dv = new DataView(padded.buffer);
  const bitLenHi = Math.floor(len / 0x20000000);
  const bitLenLo = (len << 3) >>> 0;
  dv.setUint32(paddedLen - 8, bitLenHi, false);
  dv.setUint32(paddedLen - 4, bitLenLo, false);

  let h0 = 0x6a09e667 | 0;
  let h1 = 0xbb67ae85 | 0;
  let h2 = 0x3c6ef372 | 0;
  let h3 = 0xa54ff53a | 0;
  let h4 = 0x510e527f | 0;
  let h5 = 0x9b05688c | 0;
  let h6 = 0x1f83d9ab | 0;
  let h7 = 0x5be0cd19 | 0;

  const w = new Int32Array(64);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = dv.getInt32(off + i * 4, false);
    }
    for (let i = 16; i < 64; i++) {
      const w15 = w[i - 15];
      const w2 = w[i - 2];
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3);
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
    }

    let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ ((~e) & g);
      const temp1 = (h + S1 + ch + (SHA256_K[i] | 0) + w[i]) | 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) | 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) | 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) | 0;
    }

    h0 = (h0 + a) | 0;
    h1 = (h1 + b) | 0;
    h2 = (h2 + c) | 0;
    h3 = (h3 + d) | 0;
    h4 = (h4 + e) | 0;
    h5 = (h5 + f) | 0;
    h6 = (h6 + g) | 0;
    h7 = (h7 + h) | 0;
  }

  const out = new Uint8Array(32);
  const outView = new DataView(out.buffer);
  outView.setInt32(0, h0, false);
  outView.setInt32(4, h1, false);
  outView.setInt32(8, h2, false);
  outView.setInt32(12, h3, false);
  outView.setInt32(16, h4, false);
  outView.setInt32(20, h5, false);
  outView.setInt32(24, h6, false);
  outView.setInt32(28, h7, false);
  return out;
}

export function sha256d(input) {
  return sha256(sha256(input));
}

// ---- Byte & Hex Helpers ----

export function isHashHex(s) {
  return typeof s === 'string' && /^[0-9a-fA-F]{64}$/.test(s);
}

export function hexToBytes(hex) {
  if (typeof hex !== 'string') {
    throw new VerificationError('INVALID_HEX', 'Expected hex string');
  }
  const s = hex.trim();
  if (s.length % 2 !== 0 || !/^[0-9a-fA-F]*$/.test(s)) {
    throw new VerificationError('INVALID_HEX', 'Malformed hex string');
  }
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function bytesToHex(bytes) {
  const b = toUint8Array(bytes);
  let out = '';
  for (let i = 0; i < b.length; i++) {
    out += b[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function reverseBytes(bytes) {
  const b = toUint8Array(bytes);
  const out = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) {
    out[i] = b[b.length - 1 - i];
  }
  return out;
}

export function bytesEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export function toRawBytes(raw) {
  if (typeof raw === 'string') return hexToBytes(raw);
  return toUint8Array(raw);
}

// Canonical Bitcoin CompactSize varint reader (rejects non-canonical encodings).
export function readCompactSize(bytes, offset) {
  if (offset >= bytes.length) {
    throw new VerificationError('SEQUENTIA_HEADER_MALFORMED', 'Unexpected end of header reading CompactSize');
  }
  const ch = bytes[offset];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (ch < 0xfd) {
    return { value: ch, nextOffset: offset + 1 };
  }
  if (ch === 0xfd) {
    if (offset + 3 > bytes.length) {
      throw new VerificationError('SEQUENTIA_HEADER_MALFORMED', 'Truncated 2-byte CompactSize');
    }
    const v = dv.getUint16(offset + 1, true);
    if (v < 0xfd) {
      throw new VerificationError('SEQUENTIA_HEADER_MALFORMED', 'Non-canonical 2-byte CompactSize');
    }
    return { value: v, nextOffset: offset + 3 };
  }
  if (ch === 0xfe) {
    if (offset + 5 > bytes.length) {
      throw new VerificationError('SEQUENTIA_HEADER_MALFORMED', 'Truncated 4-byte CompactSize');
    }
    const v = dv.getUint32(offset + 1, true);
    if (v < 0x10000 || v > MAX_COMPACT_SIZE) {
      throw new VerificationError('SEQUENTIA_HEADER_MALFORMED', 'Non-canonical or oversized 4-byte CompactSize');
    }
    return { value: v, nextOffset: offset + 5 };
  }
  throw new VerificationError('SEQUENTIA_HEADER_MALFORMED', 'Oversized 8-byte CompactSize in header');
}

export function readVarBytes(bytes, offset) {
  const { value: len, nextOffset } = readCompactSize(bytes, offset);
  if (nextOffset + len > bytes.length) {
    throw new VerificationError('SEQUENTIA_HEADER_MALFORMED', 'Truncated variable-length slice in header');
  }
  return {
    data: bytes.subarray(nextOffset, nextOffset + len),
    nextOffset: nextOffset + len,
  };
}

function readDynafedEntry(bytes, offset) {
  if (offset >= bytes.length) {
    throw new VerificationError('SEQUENTIA_HEADER_MALFORMED', 'Truncated DynaFedParamEntry');
  }
  const serializeType = bytes[offset];
  let cur = offset + 1;
  if (serializeType === 0) {
    return { serializeType, nextOffset: cur };
  }
  if (serializeType === 1) {
    const script = readVarBytes(bytes, cur);
    cur = script.nextOffset;
    if (cur + 4 + 32 > bytes.length) {
      throw new VerificationError('SEQUENTIA_HEADER_MALFORMED', 'Truncated pruned DynaFedParamEntry');
    }
    return { serializeType, nextOffset: cur + 36 };
  }
  if (serializeType === 2) {
    const sbs = readVarBytes(bytes, cur);
    cur = sbs.nextOffset;
    if (cur + 4 > bytes.length) {
      throw new VerificationError('SEQUENTIA_HEADER_MALFORMED', 'Truncated full DynaFedParamEntry witness limit');
    }
    cur += 4;
    const prog = readVarBytes(bytes, cur);
    cur = prog.nextOffset;
    const fedpeg = readVarBytes(bytes, cur);
    cur = fedpeg.nextOffset;
    const extCount = readCompactSize(bytes, cur);
    cur = extCount.nextOffset;
    for (let i = 0; i < extCount.value; i++) {
      const item = readVarBytes(bytes, cur);
      cur = item.nextOffset;
    }
    return { serializeType, nextOffset: cur };
  }
  throw new VerificationError('SEQUENTIA_HEADER_MALFORMED', `Invalid DynaFedParamEntry type ${serializeType}`);
}

// ---- 1. Raw Sequentia Block Header Verification & 36-Byte Bitcoin Anchor Extraction ----
//
// Sequentia CBlockHeader layout:
//   [0..4]    int32_t  nVersion (MSB 0x80000000 indicates dynamic federation framing)
//   [4..36]   uint256  hashPrevBlock (internal LE)
//   [36..68]  uint256  hashMerkleRoot (internal LE)
//   [68..72]  uint32_t nTime (LE)
//   [72..76]  uint32_t block_height (LE)
//   [76..80]  uint32_t m_anchor_height (LE)   \  36-byte Bitcoin anchor committed
//   [80..112] uint256  m_anchor_hash (LE)     /  under the block's SHA256d hash
//   [112..]   CProof (challenge + witness-excluded solution [+ 0/114-byte pos_witness])
//             OR DynaFedParams (current + proposed) + witness-excluded signblock_witness
export function parseSequentiaHeader(rawHeader, {
  expectedHash = null,
  posFinalityHeight = null,
  untrustedAnchor = null,
} = {}) {
  const bytes = toRawBytes(rawHeader);
  if (bytes.length < 114) {
    throw new VerificationError(
      'SEQUENTIA_HEADER_MALFORMED',
      `Sequentia block header too short (${bytes.length} bytes, minimum 114)`,
    );
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const rawVersion = dv.getUint32(0, true);
  const isDynafed = (rawVersion & 0x80000000) !== 0;
  const version = (rawVersion & 0x7fffffff) >>> 0;
  const prevBlockHash = bytesToHex(reverseBytes(bytes.subarray(4, 36)));
  const merkleRoot = bytesToHex(reverseBytes(bytes.subarray(36, 68)));
  const timestamp = dv.getUint32(68, true);
  const height = dv.getUint32(72, true);

  // Extract 36-byte Bitcoin anchor directly from raw header bytes [76..112].
  const anchorRaw = bytes.subarray(76, 112);
  const anchorHeight = dv.getUint32(76, true);
  const anchorHash = bytesToHex(reverseBytes(bytes.subarray(80, 112)));

  let hashEnd = 0;
  let cursor = 112;

  if (isDynafed) {
    const current = readDynafedEntry(bytes, cursor);
    const proposed = readDynafedEntry(bytes, current.nextOffset);
    hashEnd = proposed.nextOffset;
    const witStack = readCompactSize(bytes, hashEnd);
    cursor = witStack.nextOffset;
    for (let i = 0; i < witStack.value; i++) {
      const item = readVarBytes(bytes, cursor);
      cursor = item.nextOffset;
    }
  } else {
    const challenge = readVarBytes(bytes, cursor);
    // Consensus SER_GETHASH commits through proof.challenge and excludes proof.solution & pos_witness.
    hashEnd = challenge.nextOffset;
    const solution = readVarBytes(bytes, hashEnd);
    cursor = solution.nextOffset;

    if (posFinalityHeight != null) {
      // Consensus rule: posFinalityHeight === 0 means PoS round witness is disabled.
      if (posFinalityHeight > 0 && height >= posFinalityHeight) {
        const pw = readVarBytes(bytes, cursor);
        if (pw.data.length !== 0 && pw.data.length !== 114) {
          throw new VerificationError('SEQUENTIA_HEADER_MALFORMED', `Invalid round witness length ${pw.data.length}`);
        }
        cursor = pw.nextOffset;
      }
    } else if (cursor < bytes.length) {
      const pw = readVarBytes(bytes, cursor);
      if (pw.data.length !== 0 && pw.data.length !== 114) {
        throw new VerificationError('SEQUENTIA_HEADER_MALFORMED', `Invalid round witness length ${pw.data.length}`);
      }
      cursor = pw.nextOffset;
    }
  }

  if (cursor !== bytes.length) {
    throw new VerificationError(
      'SEQUENTIA_HEADER_MALFORMED',
      `Unexpected trailing bytes in Sequentia header (${bytes.length - cursor} extra bytes)`,
    );
  }

  const blockHash = bytesToHex(reverseBytes(sha256d(bytes.subarray(0, hashEnd))));

  if (expectedHash != null) {
    if (!isHashHex(expectedHash)) {
      throw new VerificationError('INVALID_HEX', 'Expected 64-character hex expectedHash');
    }
    if (blockHash !== expectedHash.toLowerCase()) {
      throw new VerificationError(
        'SEQUENTIA_HEADER_HASH_MISMATCH',
        `Sequentia header hash mismatch: computed ${blockHash}, expected ${expectedHash.toLowerCase()}`,
        { computed: blockHash, expected: expectedHash.toLowerCase() },
      );
    }
  }

  if (untrustedAnchor != null && typeof untrustedAnchor === 'object') {
    const reportedHeight = Number(untrustedAnchor.height ?? untrustedAnchor.anchorheight);
    const reportedHash = String(untrustedAnchor.hash ?? untrustedAnchor.anchorhash ?? '').toLowerCase();
    if (reportedHeight !== anchorHeight || reportedHash !== anchorHash) {
      throw new VerificationError(
        'ANCHOR_TAMPERED',
        'Server JSON anchor metadata disagrees with verified 36-byte raw header anchor',
        {
          headerAnchor: { height: anchorHeight, hash: anchorHash },
          reportedAnchor: { height: reportedHeight, hash: reportedHash },
        },
      );
    }
  }

  return Object.freeze({
    blockHash,
    version,
    isDynafed,
    prevBlockHash,
    merkleRoot,
    timestamp,
    height,
    anchor: Object.freeze({
      height: anchorHeight,
      hash: anchorHash,
      rawHex: bytesToHex(anchorRaw),
    }),
  });
}

// ---- 2. Bitcoin 80-Byte PoW Header, Difficulty Continuity & Checkpoint Chain Verification ----

// Matches Bitcoin Core `arith_uint256::SetCompact`, defaulting to mainnet/testnet4 powLimit.
export function compactBitsToTarget(bits, { powLimit = BITCOIN_POW_LIMIT_MAINNET } = {}) {
  if (!Number.isInteger(bits) || bits < 0 || bits > 0xffffffff) {
    throw new VerificationError('BITCOIN_POW_INVALID', 'Invalid compact nBits integer');
  }
  const size = (bits >>> 24) & 0xff;
  const word = bits & 0x007fffff;
  const isNegative = word !== 0 && (bits & 0x00800000) !== 0;
  if (word === 0 || isNegative) {
    throw new VerificationError('BITCOIN_POW_INVALID', 'Zero or negative PoW target in nBits');
  }
  if (size > 34 || (word > 0xff && size > 33) || (word > 0xffff && size > 32)) {
    throw new VerificationError('BITCOIN_POW_INVALID', 'PoW target overflows 256 bits');
  }
  const target = size <= 3
    ? BigInt(word >>> (8 * (3 - size)))
    : BigInt(word) << BigInt(8 * (size - 3));
  if (target <= 0n || target > powLimit) {
    throw new VerificationError('BITCOIN_POW_INVALID', 'PoW target exceeds network powLimit');
  }
  return target;
}

// Matches Bitcoin Core `arith_uint256::GetCompact(false)` bit-for-bit.
export function targetToCompactBits(target) {
  if (typeof target !== 'bigint' || target < 0n || target >= (1n << 256n)) {
    throw new VerificationError('BITCOIN_POW_INVALID', 'Target out of 256-bit unsigned range');
  }
  if (target === 0n) return 0;
  const hex = target.toString(16);
  const firstNib = parseInt(hex[0], 16);
  const topNibBits = firstNib >= 8 ? 4 : firstNib >= 4 ? 3 : firstNib >= 2 ? 2 : 1;
  const bitLen = (hex.length - 1) * 4 + topNibBits;
  let nSize = Math.floor((bitLen + 7) / 8);
  let nCompact;
  if (nSize <= 3) {
    nCompact = Number(target << BigInt(8 * (3 - nSize)));
  } else {
    nCompact = Number((target >> BigInt(8 * (nSize - 3))) & 0xffffffffn);
  }
  if ((nCompact & 0x00800000) !== 0) {
    nCompact >>>= 8;
    nSize += 1;
  }
  return (((nSize & 0xff) << 24) | (nCompact & 0x007fffff)) >>> 0;
}

// Matches Bitcoin Core `CalculateNextWorkRequired` (clamped [0.25x, 4x] timespan retarget).
export function calculateNextWorkRequired(oldBits, lastBlockTime, firstBlockTime, powLimit = BITCOIN_POW_LIMIT_MAINNET) {
  let actualTimespan = Number(lastBlockTime) - Number(firstBlockTime);
  const minTimespan = BITCOIN_TARGET_TIMESPAN_SEC / 4;
  const maxTimespan = BITCOIN_TARGET_TIMESPAN_SEC * 4;
  if (actualTimespan < minTimespan) actualTimespan = minTimespan;
  if (actualTimespan > maxTimespan) actualTimespan = maxTimespan;

  const oldTarget = compactBitsToTarget(oldBits, { powLimit });
  let newTarget = (oldTarget * BigInt(actualTimespan)) / BigInt(BITCOIN_TARGET_TIMESPAN_SEC);
  if (newTarget > powLimit) newTarget = powLimit;
  if (newTarget <= 0n) newTarget = 1n;
  return targetToCompactBits(newTarget);
}

export function computeBlockWork(target) {
  if (typeof target !== 'bigint' || target <= 0n) {
    throw new VerificationError('BITCOIN_POW_INVALID', 'Invalid target for work computation');
  }
  const maxUint256 = (1n << 256n) - 1n;
  return ((maxUint256 - target) / (target + 1n)) + 1n;
}

export function parseBitcoinHeader(rawHeader, {
  expectedHash = null,
  powLimit = BITCOIN_POW_LIMIT_MAINNET,
} = {}) {
  const bytes = toRawBytes(rawHeader);
  if (bytes.length !== 80) {
    throw new VerificationError(
      'BITCOIN_HEADER_INVALID_LENGTH',
      `Bitcoin block header must be exactly 80 bytes (got ${bytes.length})`,
    );
  }
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getInt32(0, true);
  const prevBlockHash = bytesToHex(reverseBytes(bytes.subarray(4, 36)));
  const merkleRoot = bytesToHex(reverseBytes(bytes.subarray(36, 68)));
  const timestamp = dv.getUint32(68, true);
  const bits = dv.getUint32(72, true);
  const nonce = dv.getUint32(76, true);

  const blockHash = bytesToHex(reverseBytes(sha256d(bytes)));
  if (expectedHash != null) {
    if (!isHashHex(expectedHash)) {
      throw new VerificationError('INVALID_HEX', 'Expected 64-character hex expectedHash');
    }
    if (blockHash !== expectedHash.toLowerCase()) {
      throw new VerificationError(
        'BITCOIN_HEADER_HASH_MISMATCH',
        `Bitcoin header hash mismatch: computed ${blockHash}, expected ${expectedHash.toLowerCase()}`,
        { computed: blockHash, expected: expectedHash.toLowerCase() },
      );
    }
  }

  const target = compactBitsToTarget(bits, { powLimit });
  const hashValue = BigInt('0x' + blockHash);
  if (hashValue > target) {
    throw new VerificationError(
      'BITCOIN_POW_INVALID',
      `Bitcoin header ${blockHash} fails proof-of-work target`,
      { blockHash, bits },
    );
  }

  const work = computeBlockWork(target);
  return Object.freeze({
    blockHash,
    version,
    prevBlockHash,
    merkleRoot,
    timestamp,
    bits,
    nonce,
    target,
    work,
  });
}

function unwrapHeaderInput(item) {
  if (
    item &&
    typeof item === 'object' &&
    !(item instanceof Uint8Array) &&
    !ArrayBuffer.isView(item) &&
    !(item instanceof ArrayBuffer)
  ) {
    const raw = item.header ?? item.rawHex ?? item.raw;
    const declaredHeight = item.height != null ? Number(item.height) : null;
    return { raw, declaredHeight };
  }
  return { raw: item, declaredHeight: null };
}

// Verifies a contiguous chain of 80-byte Bitcoin PoW headers anchored at `checkpoint`:
// - Connects either at `checkpoint.height` (`first.blockHash === checkpoint.hash`) or
//   at `checkpoint.height + 1` (`first.prevBlockHash === checkpoint.hash`), never shifting `byHeight`.
// - Enforces `nBits` difficulty continuity within 2016-block epochs (with optional testnet4
//   20-minute min-difficulty rule when `allowMinDifficultyBlocks` / `isTestnet` is true)
//   and Bitcoin's [0.25x, 4x] bounded adjustment factor at 2016-block retarget boundaries.
// - Enforces optional `minChainWork`.
export function verifyBitcoinHeaderChain({
  checkpoint,
  headers,
  powLimit = BITCOIN_POW_LIMIT_MAINNET,
  isTestnet = false,
  allowMinDifficultyBlocks = isTestnet,
  enforceDifficulty = true,
  minChainWork = null,
} = {}) {
  if (!checkpoint || !Number.isSafeInteger(checkpoint.height) || checkpoint.height < 0 || !isHashHex(checkpoint.hash)) {
    throw new VerificationError('BITCOIN_CHECKPOINT_INVALID', 'Valid Bitcoin checkpoint { height, hash } is required');
  }
  if (!Array.isArray(headers) || headers.length === 0) {
    throw new VerificationError('BITCOIN_CHAIN_EMPTY', 'At least one Bitcoin header is required');
  }

  const cpHash = checkpoint.hash.toLowerCase();
  const powLimitBits = targetToCompactBits(powLimit);
  const firstInput = unwrapHeaderInput(headers[0]);
  const first = parseBitcoinHeader(firstInput.raw, { powLimit });

  let startHeight;
  if (first.blockHash === cpHash) {
    if (firstInput.declaredHeight != null && firstInput.declaredHeight !== checkpoint.height) {
      throw new VerificationError(
        'BITCOIN_CHECKPOINT_MISMATCH',
        `Checkpoint header declared height ${firstInput.declaredHeight} !== checkpoint height ${checkpoint.height}`,
      );
    }
    if (checkpoint.bits != null && first.bits !== (checkpoint.bits >>> 0)) {
      throw new VerificationError(
        'BITCOIN_DIFFICULTY_INVALID',
        `Checkpoint header nBits 0x${first.bits.toString(16)} !== expected checkpoint nBits 0x${(checkpoint.bits >>> 0).toString(16)}`,
      );
    }
    startHeight = checkpoint.height;
  } else if (first.prevBlockHash === cpHash) {
    if (firstInput.declaredHeight != null && firstInput.declaredHeight !== checkpoint.height + 1) {
      throw new VerificationError(
        'BITCOIN_CHECKPOINT_MISMATCH',
        `First post-checkpoint header declared height ${firstInput.declaredHeight} !== ${checkpoint.height + 1}`,
      );
    }
    startHeight = checkpoint.height + 1;
  } else {
    throw new VerificationError(
      'BITCOIN_CHECKPOINT_MISMATCH',
      `First Bitcoin header (${first.blockHash}) does not connect to checkpoint ${cpHash}`,
      { checkpointHash: cpHash, firstHash: first.blockHash, firstPrevHash: first.prevBlockHash },
    );
  }

  const byHeight = new Map();
  const byHash = new Map();
  const verifiedHeaders = [];
  let totalWork = 0n;
  let addedWork = 0n;

  let prevEntry = null;
  let epochBits = checkpoint.epochBits != null ? (checkpoint.epochBits >>> 0) : null;
  if (epochBits != null) compactBitsToTarget(epochBits, { powLimit });

  if (startHeight === checkpoint.height + 1) {
    let cpBits = null;
    let cpWork = 0n;
    if (checkpoint.bits != null) {
      cpBits = checkpoint.bits >>> 0;
      const cpTarget = compactBitsToTarget(cpBits, { powLimit });
      cpWork = computeBlockWork(cpTarget);
      totalWork += cpWork;
      if (epochBits == null) {
        const cpIsMinDiffMidEpoch = allowMinDifficultyBlocks
          && cpBits === powLimitBits
          && (checkpoint.height % BITCOIN_RETARGET_INTERVAL !== 0);
        if (!cpIsMinDiffMidEpoch) epochBits = cpBits;
      }
    }
    const cpTime = Number.isInteger(checkpoint.timestamp) ? checkpoint.timestamp : null;
    const cpEntry = Object.freeze({
      height: checkpoint.height,
      blockHash: cpHash,
      bits: cpBits,
      timestamp: cpTime,
      work: cpWork,
      isCheckpointOnly: true,
    });
    byHeight.set(checkpoint.height, cpEntry);
    byHash.set(cpHash, cpEntry);
    prevEntry = cpEntry;
  }

  for (let i = 0; i < headers.length; i++) {
    const item = i === 0 ? firstInput : unwrapHeaderInput(headers[i]);
    const height = startHeight + i;
    if (item.declaredHeight != null && item.declaredHeight !== height) {
      throw new VerificationError(
        'BITCOIN_CHAIN_BROKEN_LINK',
        `Bitcoin header at index ${i} declared height ${item.declaredHeight} !== expected height ${height}`,
      );
    }

    const parsed = i === 0 ? first : parseBitcoinHeader(item.raw, { powLimit });
    if (prevEntry && parsed.prevBlockHash !== prevEntry.blockHash) {
      throw new VerificationError(
        'BITCOIN_CHAIN_BROKEN_LINK',
        `Bitcoin header at height ${height} prevHash ${parsed.prevBlockHash} !== ${prevEntry.blockHash}`,
        { height, expectedPrevHash: prevEntry.blockHash, actualPrevHash: parsed.prevBlockHash },
      );
    }

    if (enforceDifficulty) {
      if (!prevEntry) {
        // `parsed` is the checkpoint block itself at `checkpoint.height`.
        if (epochBits == null) {
          const isMinDiffMidEpoch = allowMinDifficultyBlocks
            && parsed.bits === powLimitBits
            && (height % BITCOIN_RETARGET_INTERVAL !== 0);
          if (!isMinDiffMidEpoch) epochBits = parsed.bits;
        }
      } else if (height > 0 && height % BITCOIN_RETARGET_INTERVAL === 0) {
        // 2016-block difficulty adjustment boundary (including Testnet4 BIP 94 rules).
        if (
          allowMinDifficultyBlocks
          && Number.isInteger(prevEntry.timestamp)
          && parsed.timestamp < prevEntry.timestamp - BITCOIN_TARGET_SPACING_SEC
        ) {
          throw new VerificationError(
            'BITCOIN_TIMESTAMP_INVALID',
            `Testnet4 retarget block at height ${height} violates BIP 94 timestamp floor (${parsed.timestamp} < ${prevEntry.timestamp} - 600)`,
            { height, timestamp: parsed.timestamp, prevTimestamp: prevEntry.timestamp },
          );
        }
        const prevIsUnobservedMinDiff = allowMinDifficultyBlocks
          && prevEntry.bits === powLimitBits
          && (prevEntry.height % BITCOIN_RETARGET_INTERVAL !== 0);
        const baseBits = epochBits ?? (prevIsUnobservedMinDiff ? null : prevEntry.bits);
        if (baseBits != null) {
          const epochStart = byHeight.get(height - BITCOIN_RETARGET_INTERVAL);
          if (epochStart && Number.isInteger(epochStart.timestamp) && Number.isInteger(prevEntry.timestamp)) {
            const expectedBits = calculateNextWorkRequired(baseBits, prevEntry.timestamp, epochStart.timestamp, powLimit);
            if (parsed.bits !== expectedBits) {
              throw new VerificationError(
                'BITCOIN_DIFFICULTY_INVALID',
                `Bitcoin retarget mismatch at height ${height}: got 0x${parsed.bits.toString(16)}, expected 0x${expectedBits.toString(16)}`,
                { height, actualBits: parsed.bits, expectedBits },
              );
            }
          } else {
            // Checkpoint started mid-epoch: enforce Bitcoin's consensus [0.25x, 4x] adjustment bound.
            const oldTarget = compactBitsToTarget(baseBits, { powLimit });
            const hardestCompact = targetToCompactBits(oldTarget / 4n > 0n ? oldTarget / 4n : 1n);
            const minTarget = compactBitsToTarget(hardestCompact, { powLimit });
            const easiestRaw = oldTarget * 4n > powLimit ? powLimit : oldTarget * 4n;
            const easiestCompact = targetToCompactBits(easiestRaw);
            const maxTarget = compactBitsToTarget(easiestCompact, { powLimit });
            if (parsed.target < minTarget || parsed.target > maxTarget) {
              throw new VerificationError(
                'BITCOIN_DIFFICULTY_INVALID',
                `Bitcoin retarget at height ${height} violates [0.25x, 4x] adjustment bound`,
                { height, actualBits: parsed.bits, previousEpochBits: baseBits },
              );
            }
          }
        }
        epochBits = parsed.bits;
      } else if (!allowMinDifficultyBlocks) {
        // Mainnet intra-epoch: nBits must stay identical across all 2016 blocks.
        if (epochBits != null && parsed.bits !== epochBits) {
          throw new VerificationError(
            'BITCOIN_DIFFICULTY_INVALID',
            `Bitcoin difficulty changed mid-epoch at height ${height}: got 0x${parsed.bits.toString(16)}, expected 0x${epochBits.toString(16)}`,
            { height, actualBits: parsed.bits, expectedBits: epochBits },
          );
        }
        if (epochBits == null) epochBits = parsed.bits;
      } else {
        // Testnet4 intra-epoch: min-difficulty powLimitBits permitted ONLY when timestamp > prev.timestamp + 1200s;
        // otherwise difficulty resets immediately to the epoch's real `epochBits`.
        const prevTimeKnown = Number.isInteger(prevEntry.timestamp);
        if (prevTimeKnown) {
          const allowMinDiff = parsed.timestamp > prevEntry.timestamp + BITCOIN_TARGET_SPACING_SEC * 2;
          if (allowMinDiff) {
            if (parsed.bits !== powLimitBits) {
              throw new VerificationError(
                'BITCOIN_DIFFICULTY_INVALID',
                `Testnet block at height ${height} (>20m gap) expected min-difficulty 0x${powLimitBits.toString(16)}, got 0x${parsed.bits.toString(16)}`,
                { height, actualBits: parsed.bits, expectedBits: powLimitBits },
              );
            }
          } else if (epochBits != null) {
            if (parsed.bits !== epochBits) {
              throw new VerificationError(
                'BITCOIN_DIFFICULTY_INVALID',
                `Testnet block at height ${height} (<=20m gap) must reset to epoch difficulty 0x${epochBits.toString(16)}, got 0x${parsed.bits.toString(16)}`,
                { height, actualBits: parsed.bits, expectedBits: epochBits },
              );
            }
          } else {
            epochBits = parsed.bits;
          }
        } else {
          if (epochBits != null && parsed.bits !== epochBits && parsed.bits !== powLimitBits) {
            throw new VerificationError(
              'BITCOIN_DIFFICULTY_INVALID',
              `Testnet block at height ${height} nBits 0x${parsed.bits.toString(16)} mismatches epoch difficulty 0x${epochBits.toString(16)}`,
            );
          }
          if (epochBits == null && parsed.bits !== powLimitBits) {
            epochBits = parsed.bits;
          }
        }
      }
    }

    const entry = Object.freeze({ ...parsed, height });
    verifiedHeaders.push(entry);
    byHeight.set(height, entry);
    byHash.set(entry.blockHash, entry);
    totalWork += entry.work;
    if (height > checkpoint.height) addedWork += entry.work;
    prevEntry = entry;
  }

  if (minChainWork != null) {
    const requiredWork = BigInt(minChainWork);
    if (totalWork < requiredWork) {
      throw new VerificationError(
        'BITCOIN_INSUFFICIENT_CHAINWORK',
        `Verified Bitcoin chain work (${totalWork}) is below required minimum (${requiredWork})`,
        { totalWork, minChainWork: requiredWork },
      );
    }
  }

  const tip = verifiedHeaders[verifiedHeaders.length - 1];
  return Object.freeze({
    checkpoint: Object.freeze({ height: checkpoint.height, hash: cpHash }),
    startHeight,
    tipHeight: tip.height,
    tipHash: tip.blockHash,
    totalWork,
    addedWork,
    headers: Object.freeze(verifiedHeaders),
    byHeight,
    byHash,
  });
}

// Selects the highest-cumulative-PoW valid chain among competing candidate branches
// from the same checkpoint (comparing `addedWork` strictly above `checkpoint.height`
// so including or omitting the checkpoint block itself never skews fork choice).
export function selectBestBitcoinChain(checkpoint, candidateHeaderChains, {
  powLimit = BITCOIN_POW_LIMIT_MAINNET,
  isTestnet = false,
  allowMinDifficultyBlocks = isTestnet,
  enforceDifficulty = true,
  minChainWork = null,
} = {}) {
  if (!Array.isArray(candidateHeaderChains) || candidateHeaderChains.length === 0) {
    throw new VerificationError('BITCOIN_CHAIN_EMPTY', 'No candidate Bitcoin header chains supplied');
  }
  const validChains = [];
  let lastError = null;
  for (const rawChain of candidateHeaderChains) {
    try {
      validChains.push(verifyBitcoinHeaderChain({
        checkpoint,
        headers: rawChain,
        powLimit,
        isTestnet,
        allowMinDifficultyBlocks,
        enforceDifficulty,
        minChainWork,
      }));
    } catch (e) {
      lastError = e;
    }
  }
  if (!validChains.length) {
    throw lastError || new VerificationError('BITCOIN_POW_INVALID', 'No valid Bitcoin header chain');
  }

  let best = validChains[0];
  let equalWorkConflict = false;
  for (let i = 1; i < validChains.length; i++) {
    const cand = validChains[i];
    if (cand.addedWork > best.addedWork) {
      best = cand;
      equalWorkConflict = false;
    } else if (cand.addedWork === best.addedWork && cand.tipHash !== best.tipHash) {
      equalWorkConflict = true;
    }
  }

  if (equalWorkConflict) {
    throw new VerificationError(
      'BITCOIN_EQUAL_WORK_SPLIT',
      'Competing Bitcoin branches have identical cumulative proof-of-work; halting until resolved',
    );
  }

  return Object.freeze({
    best,
    validCount: validChains.length,
    reorgDetected: validChains.some((c) => c.tipHash !== best.tipHash),
  });
}

// Client-side Bitcoin anchoring supremacy check:
// A Sequentia block whose 36-byte Bitcoin anchor is not on Bitcoin's verified
// best PoW chain (e.g. orphaned by a Bitcoin reorganization) is treated as `undone`.
export function verifySequentiaAnchorSupremacy(sequentiaHeader, verifiedBitcoinChain, {
  minAnchorConfirmations = 1,
} = {}) {
  if (!sequentiaHeader || !sequentiaHeader.anchor || !isHashHex(sequentiaHeader.anchor.hash)) {
    throw new VerificationError('SEQUENTIA_HEADER_MALFORMED', 'Verified Sequentia header with 36-byte anchor is required');
  }
  if (!verifiedBitcoinChain || !(verifiedBitcoinChain.byHeight instanceof Map)) {
    throw new VerificationError('BITCOIN_CHECKPOINT_INVALID', 'Verified Bitcoin header chain is required');
  }

  const { height: anchorHeight, hash: anchorHash } = sequentiaHeader.anchor;
  const targetAnchorHash = anchorHash.toLowerCase();
  const cpHeight = verifiedBitcoinChain.checkpoint.height;
  const cpHash = verifiedBitcoinChain.checkpoint.hash;

  if (anchorHeight <= cpHeight) {
    if (anchorHeight === cpHeight && targetAnchorHash !== cpHash) {
      return Object.freeze({
        valid: false,
        status: 'undone',
        reason: 'ANCHOR_ORPHANED_BY_BITCOIN_REORG',
        anchorHeight,
        anchorHash: targetAnchorHash,
        bestChainHashAtHeight: cpHash,
        anchorDepth: 0,
      });
    }
    const anchorDepth = verifiedBitcoinChain.tipHeight - anchorHeight + 1;
    if (anchorDepth < minAnchorConfirmations) {
      return Object.freeze({
        valid: false,
        status: 'insufficient_depth',
        reason: 'ANCHOR_DEPTH_BELOW_MINIMUM',
        anchorHeight,
        anchorHash: targetAnchorHash,
        anchorDepth,
        requiredDepth: minAnchorConfirmations,
      });
    }
    return Object.freeze({
      valid: true,
      status: 'below_checkpoint_final',
      reason: null,
      anchorHeight,
      anchorHash: targetAnchorHash,
      anchorDepth,
      bitcoinTipHeight: verifiedBitcoinChain.tipHeight,
      bitcoinTipHash: verifiedBitcoinChain.tipHash,
    });
  }

  const onBest = verifiedBitcoinChain.byHeight.get(anchorHeight);
  if (anchorHeight > verifiedBitcoinChain.tipHeight || !onBest) {
    return Object.freeze({
      valid: false,
      retryable: true,
      status: 'pending_visibility',
      reason: 'ANCHOR_NOT_YET_VISIBLE',
      anchorHeight,
      anchorHash: targetAnchorHash,
      bitcoinTipHeight: verifiedBitcoinChain.tipHeight,
      anchorDepth: 0,
    });
  }

  if (onBest.blockHash !== targetAnchorHash) {
    return Object.freeze({
      valid: false,
      status: 'undone',
      reason: 'ANCHOR_ORPHANED_BY_BITCOIN_REORG',
      anchorHeight,
      anchorHash: targetAnchorHash,
      bestChainHashAtHeight: onBest.blockHash,
      anchorDepth: 0,
    });
  }

  const anchorDepth = verifiedBitcoinChain.tipHeight - anchorHeight + 1;
  if (anchorDepth < minAnchorConfirmations) {
    return Object.freeze({
      valid: false,
      status: 'insufficient_depth',
      reason: 'ANCHOR_DEPTH_BELOW_MINIMUM',
      anchorHeight,
      anchorHash: targetAnchorHash,
      anchorDepth,
      requiredDepth: minAnchorConfirmations,
    });
  }

  return Object.freeze({
    valid: true,
    status: 'anchored',
    reason: null,
    anchorHeight,
    anchorHash: targetAnchorHash,
    anchorDepth,
    bitcoinTipHeight: verifiedBitcoinChain.tipHeight,
    bitcoinTipHash: verifiedBitcoinChain.tipHash,
  });
}

export function assertSequentiaAnchorSupremacy(sequentiaHeader, verifiedBitcoinChain, opts = {}) {
  const verdict = verifySequentiaAnchorSupremacy(sequentiaHeader, verifiedBitcoinChain, opts);
  if (!verdict.valid) {
    const code = verdict.status === 'undone' ? 'ANCHOR_UNDONE' : verdict.reason;
    const suffix = verdict.retryable
      ? `${verdict.reason} (Bitcoin peers at height ${verdict.bitcoinTipHeight}; retry in a moment)`
      : verdict.reason;
    throw new VerificationError(
      code,
      `Sequentia block ${sequentiaHeader.blockHash} anchor (${verdict.anchorHeight}:${verdict.anchorHash}) rejected: ${suffix}`,
      verdict,
    );
  }
  return verdict;
}

// ---- 3. Transaction Merkle Inclusion Proof Verification ----

export function computeMerkleRoot(txid, merkle, pos) {
  if (!isHashHex(txid)) {
    throw new VerificationError('MERKLE_PROOF_INVALID', 'Invalid 64-character hex txid');
  }
  if (!Array.isArray(merkle)) {
    throw new VerificationError('MERKLE_PROOF_INVALID', 'Merkle branch must be an array of sibling hashes');
  }
  if (merkle.length > 32) {
    throw new VerificationError('MERKLE_PROOF_INVALID', 'Merkle branch depth exceeds maximum');
  }
  if (!Number.isSafeInteger(pos) || pos < 0) {
    throw new VerificationError('MERKLE_PROOF_INVALID', 'Merkle position must be a non-negative integer');
  }
  const maxPos = 2 ** merkle.length;
  if (pos >= maxPos) {
    throw new VerificationError(
      'MERKLE_PROOF_INVALID',
      `Merkle position ${pos} out of bounds for tree depth ${merkle.length}`,
    );
  }

  let cur = reverseBytes(hexToBytes(txid));
  let idx = pos;
  const buf = new Uint8Array(64);

  for (let depth = 0; depth < merkle.length; depth++) {
    const sibHex = merkle[depth];
    if (!isHashHex(sibHex)) {
      throw new VerificationError('MERKLE_PROOF_INVALID', `Malformed sibling hash at Merkle level ${depth}`);
    }
    const sibling = reverseBytes(hexToBytes(sibHex));
    const isRight = (idx & 1) === 1;
    // Guard against CVE-2012-2459 duplicate-subtree malleability: a right child
    // can never legitimately equal its left sibling in a valid unique-tx tree.
    if (isRight && bytesEqual(cur, sibling)) {
      throw new VerificationError('MERKLE_PROOF_INVALID', 'Duplicate Merkle sibling on right branch');
    }
    if (isRight) {
      buf.set(sibling, 0);
      buf.set(cur, 32);
    } else {
      buf.set(cur, 0);
      buf.set(sibling, 32);
    }
    cur = sha256d(buf);
    idx = Math.floor(idx / 2);
  }

  return bytesToHex(reverseBytes(cur));
}

export function verifyMerkleProof({ txid, merkle, pos, merkleRoot }) {
  if (!isHashHex(merkleRoot)) return false;
  try {
    const computed = computeMerkleRoot(txid, merkle, pos);
    return computed === merkleRoot.toLowerCase();
  } catch {
    return false;
  }
}

export function assertMerkleProof({ txid, merkle, pos, merkleRoot }) {
  if (!isHashHex(merkleRoot)) {
    throw new VerificationError('MERKLE_PROOF_INVALID', 'Invalid expected 64-character hex merkleRoot');
  }
  const computed = computeMerkleRoot(txid, merkle, pos);
  const expected = merkleRoot.toLowerCase();
  if (computed !== expected) {
    throw new VerificationError(
      'MERKLE_PROOF_INVALID',
      `Transaction ${txid} Merkle proof computed ${computed}, expected header merkle_root ${expected}`,
      { txid: txid.toLowerCase(), computed, expected },
    );
  }
  return Object.freeze({
    txid: txid.toLowerCase(),
    merkleRoot: expected,
    pos,
    depth: merkle.length,
  });
}

// ---- 4. Multi-Peer Cross-Check Quorum & Disagreement Halt ----

function normalizePeerPathname(pathname) {
  if (typeof pathname !== 'string' || !pathname) return '';
  if (/%2f|%5c|%00/i.test(pathname)) return null;
  let decoded = '';
  for (let i = 0; i < pathname.length; i++) {
    if (pathname[i] === '%') {
      const hex = pathname.slice(i + 1, i + 3);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null;
      const code = parseInt(hex, 16);
      if (code <= 0x20 || code === 0x7f) return null;
      const isUnreserved = (code >= 0x41 && code <= 0x5a)
        || (code >= 0x61 && code <= 0x7a)
        || (code >= 0x30 && code <= 0x39)
        || code === 0x2d || code === 0x2e || code === 0x5f || code === 0x7e;
      decoded += isUnreserved ? String.fromCharCode(code) : '%' + hex.toUpperCase();
      i += 2;
    } else {
      decoded += pathname[i];
    }
  }
  const collapsed = decoded.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  if (collapsed.split('/').some((seg) => seg === '..' || seg === '.')) return null;
  return collapsed;
}

function normalizePeerUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512 || /[\u0000-\u0020\u007F]/.test(trimmed)) return null;
  let u;
  try { u = new URL(trimmed); } catch { return null; }
  if (u.username || u.password || u.search || u.hash || !u.hostname) return null;
  const host = u.hostname.toLowerCase().replace(/\.+$/, '');
  if (!host || /^\.+$/.test(host) || host.includes('..')) return null;
  const isLoop = host === '127.0.0.1' || host === 'localhost';
  if (u.protocol === 'https:') {
    // valid HTTPS host
  } else if (u.protocol === 'http:') {
    if (!isLoop) return null;
  } else {
    return null;
  }
  const cleanPath = normalizePeerPathname(u.pathname);
  if (cleanPath === null) return null;
  const defaultPort = (u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80');
  const portPart = u.port && !defaultPort ? `:${u.port}` : '';
  return {
    url: `${u.protocol}//${host}${portPart}${cleanPath}`,
    host,
    isLoopback: isLoop,
  };
}

function validatePeerSet(endpoints, { minQuorum, localOverride, label }) {
  if (!Array.isArray(endpoints)) {
    throw new VerificationError('INSUFFICIENT_PEER_QUORUM', `${label}: endpoint array required`);
  }
  const peers = [];
  const seenUrls = new Set();
  const distinctHosts = new Set();
  for (const raw of endpoints) {
    const p = normalizePeerUrl(raw);
    if (!p) {
      throw new VerificationError('INVALID_ENDPOINT_URL', `${label}: invalid endpoint URL "${String(raw)}"`);
    }
    if (localOverride && !p.isLoopback) {
      throw new VerificationError(
        'INVALID_LOOPBACK_OVERRIDE',
        `${label}: localOverride requires 127.0.0.1 or localhost endpoint (got "${p.url}")`,
      );
    }
    distinctHosts.add(p.host);
    if (!seenUrls.has(p.url)) {
      seenUrls.add(p.url);
      peers.push(p);
    }
  }

  const required = localOverride ? 1 : minQuorum;
  const hostCount = localOverride ? peers.length : distinctHosts.size;
  if (hostCount < required) {
    throw new VerificationError(
      'INSUFFICIENT_PEER_QUORUM',
      `${label}: requires at least ${required} distinct peer hostnames (configured ${hostCount})`,
      { required, configured: hostCount, localOverride },
    );
  }
  return { peers, required };
}

// Queries every configured peer in parallel and enforces strict unanimity:
// - Standard quorum: requires >= minQuorum distinct canonical hostnames (default 3 for
//   Sequentia, 2 for Bitcoin) so `https://a.com/1`, `https://a.com/2`, `https://a.com./api`,
//   and `https://a.com/%61pi` count as at most 1 host, and HALTS immediately on ANY peer
//   disagreement (including 2-vs-1).
// - Local override: permits a single trusted 127.0.0.1 / localhost loopback endpoint
//   (rejecting any non-loopback endpoint passed under localOverride).
export async function verifyPeerQuorum(endpoints, queryFn, {
  minQuorum = MIN_SEQUENTIA_QUORUM,
  localOverride = false,
  label = 'peer',
  digestOf = (v) => JSON.stringify(v),
} = {}) {
  const { peers, required } = validatePeerSet(endpoints, { minQuorum, localOverride, label });

  const settled = await Promise.all(peers.map(async (peer) => {
    try {
      const value = await queryFn(peer.url);
      const digest = String(digestOf(value));
      return { endpoint: peer.url, host: peer.host, ok: true, value, digest };
    } catch (err) {
      return { endpoint: peer.url, host: peer.host, ok: false, error: err };
    }
  }));

  // Cryptographic tampering / malformed consensus payloads on ANY peer halt immediately.
  const fatalCodes = new Set([
    'SEQUENTIA_HEADER_HASH_MISMATCH',
    'SEQUENTIA_HEADER_MALFORMED',
    'ANCHOR_TAMPERED',
    'BITCOIN_POW_INVALID',
    'BITCOIN_DIFFICULTY_INVALID',
    'BITCOIN_TIMESTAMP_INVALID',
    'BITCOIN_INSUFFICIENT_CHAINWORK',
    'BITCOIN_HEADER_HASH_MISMATCH',
    'BITCOIN_HEADER_INVALID_LENGTH',
    'BITCOIN_CHAIN_BROKEN_LINK',
    'BITCOIN_CHECKPOINT_MISMATCH',
    'ANCHOR_UNDONE',
    'MERKLE_PROOF_INVALID',
    'OFFER_TXID_INVALID',
  ]);
  for (const r of settled) {
    if (!r.ok && r.error instanceof VerificationError && fatalCodes.has(r.error.code)) {
      throw r.error;
    }
  }

  const succeeded = settled.filter((r) => r.ok);
  const stateDisagreements = settled.filter((r) => !r.ok && r.error && r.error.isStateDisagreement);

  if (succeeded.length > 0 && stateDisagreements.length > 0) {
    throw new VerificationError(
      'PEER_DISAGREEMENT',
      `${label}: peer disagreement detected (${stateDisagreements[0].endpoint}: ${stateDisagreements[0].error.message})`,
      {
        agreedEndpoints: succeeded.map((s) => s.endpoint),
        conflictingEndpoint: stateDisagreements[0].endpoint,
      },
    );
  }

  if (succeeded.length > 1) {
    const firstDigest = succeeded[0].digest;
    for (let i = 1; i < succeeded.length; i++) {
      if (succeeded[i].digest !== firstDigest) {
        throw new VerificationError(
          'PEER_DISAGREEMENT',
          `${label}: peer disagreement between ${succeeded[0].endpoint} and ${succeeded[i].endpoint}; halting swap`,
          {
            peers: succeeded.map((s) => ({ endpoint: s.endpoint, digest: s.digest })),
          },
        );
      }
    }
  }

  const distinctSucceededHosts = localOverride
    ? succeeded.length
    : new Set(succeeded.map((s) => s.host)).size;

  if (succeeded.length === 0 && stateDisagreements.length >= required) {
    throw new VerificationError(
      'RESOURCE_NOT_CONFIRMED',
      stateDisagreements[0].error.message,
      { endpoints: stateDisagreements.map((s) => s.endpoint) },
    );
  }

  if (distinctSucceededHosts < required) {
    const firstErr = settled.find((r) => !r.ok)?.error;
    throw new VerificationError(
      'INSUFFICIENT_PEER_QUORUM',
      `${label}: only ${distinctSucceededHosts} of ${required} required distinct peers responded (${firstErr ? firstErr.message : 'unreachable'})`,
      { responded: distinctSucceededHosts, required, localOverride },
    );
  }

  return Object.freeze({
    value: succeeded[0].value,
    digest: succeeded[0].digest,
    peersChecked: distinctSucceededHosts,
    endpoints: Object.freeze(succeeded.map((s) => s.endpoint)),
    localOverride,
  });
}

function fetchInitWithTimeout(timeoutMs = DEFAULT_VERIFY_TIMEOUT_MS) {
  if (!(timeoutMs > 0) || typeof AbortSignal === 'undefined' || typeof AbortSignal.timeout !== 'function') {
    return { cache: 'no-store' };
  }
  return { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) };
}

async function fetchTextStrict(fetchFn, url, label, timeoutMs = DEFAULT_VERIFY_TIMEOUT_MS) {
  const r = await fetchFn(url, fetchInitWithTimeout(timeoutMs));
  if (r.status === 404) {
    const err = new Error(`${label} not found (HTTP 404)`);
    err.isStateDisagreement = true;
    throw err;
  }
  if (!r.ok) throw new Error(`${label} HTTP ${r.status}`);
  return (await r.text()).trim();
}

async function fetchJsonStrict(fetchFn, url, label, timeoutMs = DEFAULT_VERIFY_TIMEOUT_MS) {
  const r = await fetchFn(url, fetchInitWithTimeout(timeoutMs));
  if (r.status === 404) {
    const err = new Error(`${label} not found (HTTP 404)`);
    err.isStateDisagreement = true;
    throw err;
  }
  if (!r.ok) throw new Error(`${label} HTTP ${r.status}`);
  return await r.json();
}

// Resolves a common confirmed tip height (`Math.min(...heights)`) across peers so a
// 1-2 block propagation lag between honest nodes never triggers a false disagreement halt,
// while an eclipsed/stalled peer lagging by > `maxTipLag` blocks halts immediately.
async function resolveCommonTipHeight(endpoints, {
  minQuorum,
  localOverride,
  label,
  fetchFn,
  timeoutMs = DEFAULT_VERIFY_TIMEOUT_MS,
  maxTipLag = 2,
} = {}) {
  const { peers, required } = validatePeerSet(endpoints, { minQuorum, localOverride, label });
  const settled = await Promise.all(peers.map(async (peer) => {
    try {
      const txt = await fetchTextStrict(fetchFn, `${peer.url}/blocks/tip/height`, `${label} tip height`, timeoutMs);
      if (!/^\d+$/.test(txt)) throw new Error(`Malformed ${label} tip height`);
      const height = Number(txt);
      if (!Number.isSafeInteger(height) || height < 0) throw new Error(`Invalid ${label} tip height`);
      return { endpoint: peer.url, host: peer.host, ok: true, height };
    } catch (error) {
      return { endpoint: peer.url, host: peer.host, ok: false, error };
    }
  }));

  const succeeded = settled.filter((r) => r.ok);
  const distinctHosts = localOverride ? succeeded.length : new Set(succeeded.map((s) => s.host)).size;
  if (distinctHosts < required) {
    const firstErr = settled.find((r) => !r.ok)?.error;
    throw new VerificationError(
      'INSUFFICIENT_PEER_QUORUM',
      `${label}: only ${distinctHosts} of ${required} required distinct peers reported tip height (${firstErr ? firstErr.message : 'unreachable'})`,
      { responded: distinctHosts, required, localOverride },
    );
  }

  let minHeight = succeeded[0].height;
  let maxHeight = succeeded[0].height;
  for (const s of succeeded) {
    if (s.height < minHeight) minHeight = s.height;
    if (s.height > maxHeight) maxHeight = s.height;
  }
  if (maxHeight - minHeight > maxTipLag) {
    throw new VerificationError(
      'PEER_DISAGREEMENT',
      `${label}: peer tip heights diverge by ${maxHeight - minHeight} blocks (min ${minHeight}, max ${maxHeight})`,
      { heights: succeeded.map((s) => ({ endpoint: s.endpoint, height: s.height })), maxTipLag },
    );
  }
  return minHeight;
}

// Cross-checks a Sequentia block header & its 36-byte Bitcoin anchor across M >= 3
// Sequentia Esplora peers (or 127.0.0.1 loopback override). Never calls /anchorstatus.
export async function verifySequentiaBlockAcrossPeers({
  blockHash = null,
  blockHeight = null,
  sequentiaEndpoints,
  localOverride = false,
  minQuorum = MIN_SEQUENTIA_QUORUM,
  fetchFn = globalThis.fetch,
  posFinalityHeight = null,
  timeoutMs = DEFAULT_VERIFY_TIMEOUT_MS,
} = {}) {
  if (blockHash == null && blockHeight == null) {
    throw new VerificationError('SEQUENTIA_HEADER_MALFORMED', 'Specify blockHash or blockHeight');
  }
  if (blockHash != null && !isHashHex(blockHash)) {
    throw new VerificationError('INVALID_HEX', 'Invalid 64-character hex blockHash');
  }
  if (blockHeight != null && (!Number.isSafeInteger(blockHeight) || blockHeight < 0)) {
    throw new VerificationError('SEQUENTIA_HEADER_MALFORMED', 'Invalid blockHeight');
  }

  return await verifyPeerQuorum(
    sequentiaEndpoints,
    async (endpoint) => {
      let targetHash = blockHash ? blockHash.toLowerCase() : null;
      if (!targetHash) {
        targetHash = (await fetchTextStrict(fetchFn, `${endpoint}/block-height/${blockHeight}`, 'Sequentia block-height', timeoutMs)).toLowerCase();
        if (!isHashHex(targetHash)) {
          throw new VerificationError('SEQUENTIA_HEADER_MALFORMED', `Invalid block hash at height ${blockHeight}`);
        }
      }
      const rawHeaderHex = await fetchTextStrict(fetchFn, `${endpoint}/block/${targetHash}/header`, 'Sequentia raw header', timeoutMs);
      const header = parseSequentiaHeader(rawHeaderHex, {
        expectedHash: targetHash,
        posFinalityHeight,
      });
      if (blockHeight != null && header.height !== blockHeight) {
        throw new VerificationError(
          'SEQUENTIA_HEADER_MALFORMED',
          `Sequentia header height ${header.height} !== requested height ${blockHeight}`,
        );
      }
      return header;
    },
    {
      minQuorum,
      localOverride,
      label: 'Sequentia Esplora',
      digestOf: (h) => `${h.blockHash}:${h.height}:${h.merkleRoot}:${h.anchor.height}:${h.anchor.hash}`,
    },
  );
}

// Cross-checks a Bitcoin 80-byte PoW header chain from `checkpoint` across >= 2
// distinct Bitcoin Esplora peers (or 127.0.0.1 loopback override) up to a common
// confirmed height (avoiding spurious halts from 1-block propagation lag).
export async function verifyBitcoinChainAcrossPeers({
  checkpoint,
  targetHeight = null,
  bitcoinEndpoints,
  localOverride = false,
  minQuorum = MIN_BITCOIN_QUORUM,
  fetchFn = globalThis.fetch,
  powLimit = BITCOIN_POW_LIMIT_MAINNET,
  isTestnet = false,
  allowMinDifficultyBlocks = isTestnet,
  enforceDifficulty = true,
  minChainWork = null,
  maxHeaders = 2016,
  maxTipLag = 2,
  timeoutMs = DEFAULT_VERIFY_TIMEOUT_MS,
  useCache = true,
} = {}) {
  if (!checkpoint || !Number.isSafeInteger(checkpoint.height) || checkpoint.height < 0 || !isHashHex(checkpoint.hash)) {
    throw new VerificationError('BITCOIN_CHECKPOINT_INVALID', 'Valid Bitcoin checkpoint { height, hash } is required');
  }

  const endHeight = targetHeight != null
    ? targetHeight
    : await resolveCommonTipHeight(bitcoinEndpoints, {
      minQuorum,
      localOverride,
      label: 'Bitcoin Esplora',
      fetchFn,
      timeoutMs,
      maxTipLag,
    });

  if (!Number.isSafeInteger(endHeight) || endHeight < checkpoint.height) {
    throw new VerificationError(
      'BITCOIN_CHECKPOINT_MISMATCH',
      `Bitcoin height ${endHeight} is below checkpoint ${checkpoint.height}`,
    );
  }
  const span = endHeight - checkpoint.height;
  if (span > maxHeaders) {
    throw new VerificationError(
      'BITCOIN_CHAIN_SPAN_EXCEEDED',
      `Bitcoin verification span (${span} blocks) exceeds maxHeaders (${maxHeaders}); advance checkpoint`,
    );
  }

  const cacheKey = makeBitcoinCacheKey({
    checkpoint,
    isTestnet,
    allowMinDifficultyBlocks,
    enforceDifficulty,
    powLimit,
  });
  const cachedEntries = useCache ? bitcoinHeaderChainCache.get(cacheKey) : null;
  const candidateRawByTip = new Map();

  const quorumResult = await verifyPeerQuorum(
    bitcoinEndpoints,
    async (endpoint) => {
      let rawHeaders = null;
      if (cachedEntries && cachedEntries.length > 0) {
        const cachedTipHeight = cachedEntries[cachedEntries.length - 1].height;
        const checkH = Math.min(endHeight, cachedTipHeight);
        const checkIdx = checkH - checkpoint.height;
        if (checkIdx >= 0 && checkIdx < cachedEntries.length) {
          const peerHashAtCheck = (await fetchTextStrict(
            fetchFn,
            `${endpoint}/block-height/${checkH}`,
            `Bitcoin block-height ${checkH}`,
            timeoutMs,
          )).toLowerCase();
          if (!isHashHex(peerHashAtCheck)) {
            throw new VerificationError('BITCOIN_HEADER_HASH_MISMATCH', `Invalid Bitcoin hash at height ${checkH}`);
          }
          if (peerHashAtCheck === cachedEntries[checkIdx].blockHash) {
            rawHeaders = cachedEntries
              .slice(0, checkIdx + 1)
              .map((e) => ({ height: e.height, blockHash: e.blockHash, rawHex: e.rawHex }));
            for (let h = checkH + 1; h <= endHeight; h++) {
              const bHash = (await fetchTextStrict(fetchFn, `${endpoint}/block-height/${h}`, `Bitcoin block-height ${h}`, timeoutMs)).toLowerCase();
              if (!isHashHex(bHash)) {
                throw new VerificationError('BITCOIN_HEADER_HASH_MISMATCH', `Invalid Bitcoin hash at height ${h}`);
              }
              const rawHex = await fetchTextStrict(fetchFn, `${endpoint}/block/${bHash}/header`, `Bitcoin header ${h}`, timeoutMs);
              parseBitcoinHeader(rawHex, { expectedHash: bHash, powLimit });
              rawHeaders.push({ height: h, blockHash: bHash, rawHex });
            }
          }
        }
      }

      if (!rawHeaders) {
        rawHeaders = [];
        for (let h = checkpoint.height; h <= endHeight; h++) {
          const bHash = (await fetchTextStrict(fetchFn, `${endpoint}/block-height/${h}`, `Bitcoin block-height ${h}`, timeoutMs)).toLowerCase();
          if (!isHashHex(bHash)) {
            throw new VerificationError('BITCOIN_HEADER_HASH_MISMATCH', `Invalid Bitcoin hash at height ${h}`);
          }
          const rawHex = await fetchTextStrict(fetchFn, `${endpoint}/block/${bHash}/header`, `Bitcoin header ${h}`, timeoutMs);
          parseBitcoinHeader(rawHex, { expectedHash: bHash, powLimit });
          rawHeaders.push({ height: h, blockHash: bHash, rawHex });
        }
      }

      const chain = verifyBitcoinHeaderChain({
        checkpoint,
        headers: rawHeaders,
        powLimit,
        isTestnet,
        allowMinDifficultyBlocks,
        enforceDifficulty,
        minChainWork,
      });
      candidateRawByTip.set(chain.tipHash, rawHeaders);
      return chain;
    },
    {
      minQuorum,
      localOverride,
      label: 'Bitcoin Esplora',
      digestOf: (chain) => `${chain.checkpoint.height}:${chain.tipHeight}:${chain.tipHash}:${chain.headers.map((h) => h.blockHash).join(',')}`,
    },
  );

  const verifiedRaw = candidateRawByTip.get(quorumResult.value.tipHash);
  if (useCache && verifiedRaw && verifiedRaw.length > 0) {
    const prev = bitcoinHeaderChainCache.get(cacheKey);
    const sameShorterPrefix = prev
      && prev.length > verifiedRaw.length
      && prev[verifiedRaw.length - 1].blockHash === verifiedRaw[verifiedRaw.length - 1].blockHash;
    if (!sameShorterPrefix) {
      if (!bitcoinHeaderChainCache.has(cacheKey) && bitcoinHeaderChainCache.size >= MAX_BITCOIN_CACHE_ENTRIES) {
        const oldestKey = bitcoinHeaderChainCache.keys().next().value;
        bitcoinHeaderChainCache.delete(oldestKey);
      }
      bitcoinHeaderChainCache.set(
        cacheKey,
        Object.freeze(verifiedRaw.map((e) => Object.freeze({
          height: e.height,
          blockHash: e.blockHash,
          rawHex: e.rawHex,
        }))),
      );
    }
  }

  return quorumResult;
}

// End-to-end pre-swap verification for a Sequentia transaction:
// 1. Queries M >= 3 distinct Sequentia Esplora hosts (or 127.0.0.1 loopback override)
//    for tx status, raw Sequentia block header, and Merkle inclusion proof — halting on ANY disagreement.
// 2. Verifies SHA256d(rawHeader) == block_hash, extracts the 36-byte Bitcoin anchor from
//    raw header bytes (rejecting if server JSON bitcoin_anchor was tampered), and verifies
//    the transaction's Merkle proof against header.merkleRoot.
// 3. Uses a pre-verified `verifiedBitcoinChain` (or verifies Bitcoin headers from `checkpoint`
//    across >= 2 distinct Bitcoin Esplora hosts) and enforces Bitcoin anchoring supremacy.
export async function verifyTransactionBeforeSwap({
  txid,
  checkpoint = null,
  verifiedBitcoinChain = null,
  sequentiaEndpoints,
  bitcoinEndpoints = [],
  localOverride = false,
  localSequentiaOverride = localOverride,
  localBitcoinOverride = localOverride,
  minSequentiaPeers = MIN_SEQUENTIA_QUORUM,
  minBitcoinPeers = MIN_BITCOIN_QUORUM,
  minAnchorConfirmations = 1,
  fetchFn = globalThis.fetch,
  powLimit = BITCOIN_POW_LIMIT_MAINNET,
  isTestnet = false,
  allowMinDifficultyBlocks = isTestnet,
  enforceDifficulty = true,
  minChainWork = null,
  posFinalityHeight = null,
  maxBitcoinHeaders = 2016,
  maxBitcoinTipLag = 2,
  timeoutMs = DEFAULT_VERIFY_TIMEOUT_MS,
} = {}) {
  if (!isHashHex(txid)) {
    throw new VerificationError('INVALID_HEX', 'Valid 64-character hex txid is required');
  }
  const normTxid = txid.toLowerCase();

  const seqQuorum = await verifyPeerQuorum(
    sequentiaEndpoints,
    async (endpoint) => {
      const status = await fetchJsonStrict(fetchFn, `${endpoint}/tx/${normTxid}/status`, 'Sequentia tx status', timeoutMs);
      if (!status || !status.confirmed || !isHashHex(status.block_hash) || !Number.isSafeInteger(status.block_height)) {
        const err = new Error(`Transaction ${normTxid} is unconfirmed on ${endpoint}`);
        err.isStateDisagreement = true;
        throw err;
      }
      const blockHash = status.block_hash.toLowerCase();
      const [rawHeaderHex, merkleProof] = await Promise.all([
        fetchTextStrict(fetchFn, `${endpoint}/block/${blockHash}/header`, 'Sequentia raw header', timeoutMs),
        fetchJsonStrict(fetchFn, `${endpoint}/tx/${normTxid}/merkle-proof`, 'Sequentia tx merkle-proof', timeoutMs),
      ]);

      const header = parseSequentiaHeader(rawHeaderHex, {
        expectedHash: blockHash,
        posFinalityHeight,
        untrustedAnchor: status.bitcoin_anchor || null,
      });

      if (header.height !== status.block_height) {
        throw new VerificationError(
          'SEQUENTIA_HEADER_MALFORMED',
          `Header height ${header.height} disagrees with tx status height ${status.block_height}`,
        );
      }
      if (!merkleProof || merkleProof.block_height !== header.height) {
        throw new VerificationError(
          'MERKLE_PROOF_INVALID',
          'Merkle proof block_height disagrees with verified raw block header height',
        );
      }

      const merkle = assertMerkleProof({
        txid: normTxid,
        merkle: merkleProof.merkle,
        pos: merkleProof.pos,
        merkleRoot: header.merkleRoot,
      });

      return Object.freeze({ header, merkle });
    },
    {
      minQuorum: minSequentiaPeers,
      localOverride: localSequentiaOverride,
      label: 'Sequentia Esplora',
      digestOf: (v) => `${normTxid}:${v.header.blockHash}:${v.header.height}:${v.header.merkleRoot}:${v.header.anchor.height}:${v.header.anchor.hash}`,
    },
  );

  const verifiedHeader = seqQuorum.value.header;
  let bitcoinChain = verifiedBitcoinChain;
  let anchorVerdict = null;

  if (!bitcoinChain && checkpoint != null) {
    const btcQuorum = await verifyBitcoinChainAcrossPeers({
      checkpoint,
      bitcoinEndpoints,
      localOverride: localBitcoinOverride,
      minQuorum: minBitcoinPeers,
      fetchFn,
      powLimit,
      isTestnet,
      allowMinDifficultyBlocks,
      enforceDifficulty,
      minChainWork,
      maxHeaders: maxBitcoinHeaders,
      maxTipLag: maxBitcoinTipLag,
      timeoutMs,
    });
    bitcoinChain = btcQuorum.value;
  }

  if (bitcoinChain) {
    anchorVerdict = assertSequentiaAnchorSupremacy(verifiedHeader, bitcoinChain, {
      minAnchorConfirmations,
    });
  }

  return Object.freeze({
    txid: normTxid,
    sequentiaHeader: verifiedHeader,
    anchor: verifiedHeader.anchor,
    merkle: seqQuorum.value.merkle,
    sequentiaPeersChecked: seqQuorum.peersChecked,
    bitcoinChain,
    anchorVerdict,
    localOverride: localSequentiaOverride,
  });
}

// Cross-checks a common confirmed Sequentia chain block's raw header & 36-byte Bitcoin
// anchor across M >= 3 Sequentia peers (avoiding 1-block propagation lag false halts),
// plus optional Bitcoin 80-byte PoW checkpoint chain & anchoring supremacy across >= 2 Bitcoin peers.
export async function verifyChainTipBeforeSwap({
  checkpoint = null,
  verifiedBitcoinChain = null,
  sequentiaEndpoints,
  bitcoinEndpoints = [],
  localOverride = false,
  localSequentiaOverride = localOverride,
  localBitcoinOverride = localOverride,
  minSequentiaPeers = MIN_SEQUENTIA_QUORUM,
  minBitcoinPeers = MIN_BITCOIN_QUORUM,
  minAnchorConfirmations = 1,
  fetchFn = globalThis.fetch,
  powLimit = BITCOIN_POW_LIMIT_MAINNET,
  isTestnet = false,
  allowMinDifficultyBlocks = isTestnet,
  enforceDifficulty = true,
  minChainWork = null,
  posFinalityHeight = null,
  maxBitcoinHeaders = 2016,
  maxSequentiaTipLag = 2,
  maxBitcoinTipLag = 2,
  timeoutMs = DEFAULT_VERIFY_TIMEOUT_MS,
} = {}) {
  const commonHeight = await resolveCommonTipHeight(sequentiaEndpoints, {
    minQuorum: minSequentiaPeers,
    localOverride: localSequentiaOverride,
    label: 'Sequentia Esplora',
    fetchFn,
    timeoutMs,
    maxTipLag: maxSequentiaTipLag,
  });

  const seqQuorum = await verifySequentiaBlockAcrossPeers({
    blockHeight: commonHeight,
    sequentiaEndpoints,
    localOverride: localSequentiaOverride,
    minQuorum: minSequentiaPeers,
    fetchFn,
    posFinalityHeight,
    timeoutMs,
  });

  const verifiedHeader = seqQuorum.value;
  let bitcoinChain = verifiedBitcoinChain;
  let anchorVerdict = null;

  if (!bitcoinChain && checkpoint != null) {
    const btcQuorum = await verifyBitcoinChainAcrossPeers({
      checkpoint,
      bitcoinEndpoints,
      localOverride: localBitcoinOverride,
      minQuorum: minBitcoinPeers,
      fetchFn,
      powLimit,
      isTestnet,
      allowMinDifficultyBlocks,
      enforceDifficulty,
      minChainWork,
      maxHeaders: maxBitcoinHeaders,
      maxTipLag: maxBitcoinTipLag,
      timeoutMs,
    });
    bitcoinChain = btcQuorum.value;
  }

  if (bitcoinChain) {
    anchorVerdict = assertSequentiaAnchorSupremacy(verifiedHeader, bitcoinChain, {
      minAnchorConfirmations,
    });
  }

  return Object.freeze({
    commonHeight,
    sequentiaHeader: verifiedHeader,
    anchor: verifiedHeader.anchor,
    sequentiaPeersChecked: seqQuorum.peersChecked,
    bitcoinChain,
    anchorVerdict,
    localOverride: localSequentiaOverride,
  });
}

// ---- 5. SEQDEX1 disclosures, relay policy, order walk & posfinproof finality ----
//
// The two modules import each other; seqdex1-verify.js uses nothing from here until it is called.
export {
  DEFAULT_MIN_FEE_BPS,
  FINALITY_BLS_DST,
  MAX_MERKLE_DEPTH,
  MIN_COMPLETION_QUORUM,
  QUORUM_CONSENSUS,
  QUORUM_TWO_THIRDS,
  SEQDEX1_LEAF_VERSION,
  SEQDEX1_MAGIC,
  SEQDEX1_MAX_PAYLOAD_LEN,
  SEQDEX1_NO_PAIR,
  TEMPLATE_ORDER,
  TEMPLATE_POOL,
  TEMPLATE_ROUND_ORDER,
  buildDisclosureTapscript,
  canonicalCmr,
  checkAnchorDepth,
  checkMinimumLot,
  comparePrice,
  decodeTapData,
  deriveCovenantOutput,
  encodeDisclosurePayload,
  finalityDigest,
  finalityQuorum,
  parseAnchor,
  parseDisclosurePayload,
  parseDisclosureTapscript,
  parseDisclosureWitness,
  parseSequentiaHeaderPreimage,
  readDisclosure,
  readStrippedTransaction,
  readTransaction,
  sortFundedOffers,
  sortUnfundedOffers,
  tapDataLength,
  taprootOutputKey,
  validateDisclosure,
  validateTapData,
  verifyBitcoinChainToTip,
  verifyBitcoinPeers,
  verifyFinality,
  verifyFundingOutput,
  verifyMakerPayout,
  verifyMerkleBranch,
  verifyOrderOffer,
  verifySequentiaPeers,
  verifySwapSnapshot,
  walkOrderBook,
} from './seqdex1-verify.js';
