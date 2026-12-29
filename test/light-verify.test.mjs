import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  BITCOIN_POW_LIMIT_MAINNET,
  BITCOIN_POW_LIMIT_REGTEST,
  VerificationError,
  clearBitcoinHeaderCache,
  sha256,
  sha256d,
  hexToBytes,
  bytesToHex,
  reverseBytes,
  parseSequentiaHeader,
  compactBitsToTarget,
  targetToCompactBits,
  calculateNextWorkRequired,
  parseBitcoinHeader,
  verifyBitcoinHeaderChain,
  selectBestBitcoinChain,
  verifySequentiaAnchorSupremacy,
  assertSequentiaAnchorSupremacy,
  computeMerkleRoot,
  verifyMerkleProof,
  assertMerkleProof,
  verifyPeerQuorum,
  verifyBitcoinChainAcrossPeers,
  verifyTransactionBeforeSwap,
  verifyChainTipBeforeSwap,
} from '../shared/light-verify.js';
import { extractCovenantTxids, verifyOfferOnChain, verifyPreSwapQuorum } from '../shared/book.js';
import { lotFitAtoms, selectMatchedBookOffers } from '../shared/market-book.js';
import { displayHex } from '../shared/pool-room.js';
import { resolveEndpoints, ENDPOINTS_STORAGE_KEY } from '../shared/endpoints.js';
import { createOrderTicket } from '../js/market-page.js';

// Real confirmed Sequentia public testnet block #274,000 golden wire vector (330 bytes).
const SEQ_TESTNET_274000_HEADER_HEX =
  '00000020e76fe8a682a0b1ac0e7cc47d99491f214551282e8a4d9ff8d18e2b40510736d1' +
  '82400fde423a3eff12365bf718d986924e6942f5f1cd3577b9bb13490cf2ad410200336b' +
  '502e040028940200acb07dc9a780c319f17a5a14cf26670f3d4c851f5eff284e7eac5307' +
  '0000000023522103115c16d8063ef5ada86d11838da79326c7d43b204f0e7be57b01538f' +
  'e72e0359b446304402203de7639a1499662aad00097b74627d99f47a1faa27bcaa7f30ab' +
  '819c7ef7b1d5022036a35f8de07ddd898d2c4c7f4b8c511311b806b2d5580e03dae10191' +
  '308217f804000000004c60b3592124bcfcd792913ecf7c4af84c9b6c54ec3917ec61ebc4' +
  'd2e11c309bee1f23b746df2e23027355300a09fab5da990d7f3c846e2eaae96bc876f6da' +
  '9bac8fbf0e43625c53a76435a370c7f51c7495e95181cd43d67c21f3d71122295b7cb303' +
  'ffff01011d00';
const SEQ_TESTNET_274000_HASH = '059d3252bc15173fca02de535236ce2d39611dbc4e6088eb401991e4b248b8f6';
const SEQ_TESTNET_274000_PREV_HASH = 'd1360751402b8ed1f89f4d8a2e285145211f49997dc47c0eacb1a082a6e86fe7';
const SEQ_TESTNET_274000_MERKLE_ROOT = '41adf20c4913bbb97735cdf1f542694e9286d918f75b3612ff3e3a42de0f4082';
const SEQ_TESTNET_274000_ANCHOR_HEIGHT = 169_000;
const SEQ_TESTNET_274000_ANCHOR_HASH = '000000000753ac7e4e28ff5e1f854c3d0f6726cf145a7af119c380a7c97db0ac';

// Real Bitcoin mainnet 80-byte headers (blocks 0, 1, 2, and 100,000).
const BTC_GENESIS_HEADER_HEX =
  '01000000' +
  '0000000000000000000000000000000000000000000000000000000000000000' +
  '3ba3edfd7a7b12b27ac72c3e67768f617fc81bc3888a51323a9fb8aa4b1e5e4a' +
  '29ab5f49' +
  'ffff001d' +
  '1dac2b7c';
const BTC_GENESIS_HASH = '000000000019d6689c085ae165831e934ff763ae46a2a6c172b3f1b60a8ce26f';

const BTC_BLOCK1_HEADER_HEX =
  '01000000' +
  '6fe28c0ab6f1b372c1a6a246ae63f74f931e8365e15a089c68d6190000000000' +
  '982051fd1e4ba744bbbe680e1fee14677ba1a3c3540bf7b1cdb606e857233e0e' +
  '61bc6649' +
  'ffff001d' +
  '01e36299';
const BTC_BLOCK1_HASH = '00000000839a8e6886ab5951d76f411475428afc90947ee320161bbf18eb6048';

const BTC_BLOCK2_HEADER_HEX =
  '01000000' +
  '4860eb18bf1b1620e37e9490fc8a427514416fd75159ab86688e9a8300000000' +
  'd5fdcc541e25de1c7a5addedf24858b8bb665c9f36ef744ee42c316022c90f9b' +
  'b0bc6649' +
  'ffff001d' +
  '08d2bd61';
const BTC_BLOCK2_HASH = '000000006a625f06636b8bb6ac7b960a8d03705d1ace08b1a19da3fdcc99ddbd';

// Real Bitcoin Block #100,000 header & its 4 actual txids.
const BTC_BLOCK_100000_HEADER_HEX =
  '01000000' +
  '50120119172a610421a6c3011dd330d9df07b63616c2cc1f1cd0020000000000' +
  '6657a9252aacd5c0b2940996ecff952228c3067cc38d4885efb5a4ac4247e9f3' +
  '37221b4d' +
  '4c86041b' +
  '0f2b5710';
const BTC_BLOCK_100000_HASH = '000000000003ba27aa200b1cecaad478d2b00432346c3f1f3986da1afd33e506';
const BTC_BLOCK_100000_MERKLE_ROOT = 'f3e94742aca4b5ef85488dc37c06c3282295ffec960994b2c0d5ac2a25a95766';
const BTC_BLOCK_100000_TXIDS = [
  '8c14f0db3df150123e6f3dbbf30f8b955a8249b62ac1d1ff16284aefa3d06d87',
  'fff2525b8931402dd09222c50775608f75787bd2b87e56995a7bdd30f79702c4',
  '6359f0868171b1d194cbee1af2f16ea598ae8fad666d9b012c8ed2b79a236ec4',
  'e9a66845e05d5abc0ad04ec80f774a7e585c6e8db975962d069a522137b80c1d',
];

function encodeCompactSize(n) {
  if (n < 0xfd) return Uint8Array.of(n);
  if (n <= 0xffff) {
    const b = new Uint8Array(3);
    b[0] = 0xfd;
    new DataView(b.buffer).setUint16(1, n, true);
    return b;
  }
  const b = new Uint8Array(5);
  b[0] = 0xfe;
  new DataView(b.buffer).setUint32(1, n, true);
  return b;
}

function concatBytes(...arrays) {
  const total = arrays.reduce((s, a) => s + a.length, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const a of arrays) {
    out.set(a, off);
    off += a.length;
  }
  return out;
}

function buildSequentiaHeader({
  version = 0x20000000,
  prevBlockHash = '11'.repeat(32),
  merkleRoot = '22'.repeat(32),
  timestamp = 1_735_000_000,
  height = 12_345,
  anchorHeight = 143_437,
  anchorHash = '0000000000332055be8f1dabdf957cdb4b02afe60097f9535b6facc75b9c6c6c',
  challengeHex = '51',
  solutionHex = 'aa'.repeat(96),
  posWitness = null,
} = {}) {
  const prefix = new Uint8Array(112);
  const dv = new DataView(prefix.buffer);
  dv.setUint32(0, version >>> 0, true);
  prefix.set(reverseBytes(hexToBytes(prevBlockHash)), 4);
  prefix.set(reverseBytes(hexToBytes(merkleRoot)), 36);
  dv.setUint32(68, timestamp >>> 0, true);
  dv.setUint32(72, height >>> 0, true);
  dv.setUint32(76, anchorHeight >>> 0, true);
  prefix.set(reverseBytes(hexToBytes(anchorHash)), 80);

  const challenge = hexToBytes(challengeHex);
  const solution = hexToBytes(solutionHex);
  const challengeEnc = concatBytes(encodeCompactSize(challenge.length), challenge);
  const solutionEnc = concatBytes(encodeCompactSize(solution.length), solution);

  const preimage = concatBytes(prefix, challengeEnc);
  const h1 = createHash('sha256').update(preimage).digest();
  const h2 = createHash('sha256').update(h1).digest();
  const expectedHash = bytesToHex(reverseBytes(new Uint8Array(h2)));

  let full = concatBytes(preimage, solutionEnc);
  if (posWitness != null) {
    full = concatBytes(full, encodeCompactSize(posWitness.length), posWitness);
  }
  return { rawBytes: full, rawHex: bytesToHex(full), expectedHash };
}

function mineBitcoinHeader({
  version = 0x20000000,
  prevBlockHash = '00'.repeat(32),
  merkleRoot = 'ab'.repeat(32),
  timestamp = 1_735_000_000,
  bits = 0x1f0fffff,
  powLimit = BITCOIN_POW_LIMIT_REGTEST,
  startNonce = 0,
} = {}) {
  const target = compactBitsToTarget(bits, { powLimit });
  const header = new Uint8Array(80);
  const dv = new DataView(header.buffer);
  dv.setInt32(0, version, true);
  header.set(reverseBytes(hexToBytes(prevBlockHash)), 4);
  header.set(reverseBytes(hexToBytes(merkleRoot)), 36);
  dv.setUint32(68, timestamp >>> 0, true);
  dv.setUint32(72, bits >>> 0, true);

  for (let nonce = startNonce; nonce <= 0xffffffff; nonce++) {
    dv.setUint32(76, nonce >>> 0, true);
    const hash = bytesToHex(reverseBytes(sha256d(header)));
    if (BigInt('0x' + hash) <= target) {
      return { rawHex: bytesToHex(header), blockHash: hash, nonce, bits, timestamp };
    }
  }
  throw new Error('Failed to mine deterministic test header');
}

function buildMerkleTreeAndProof(txids, pos) {
  let level = txids.map((h) => reverseBytes(hexToBytes(h)));
  let idx = pos;
  const branch = [];
  while (level.length > 1) {
    if (level.length % 2 === 1) {
      level = [...level, level[level.length - 1]];
    }
    const sibIdx = idx ^ 1;
    branch.push(bytesToHex(reverseBytes(level[sibIdx])));
    const next = [];
    for (let i = 0; i < level.length; i += 2) {
      next.push(sha256d(concatBytes(level[i], level[i + 1])));
    }
    level = next;
    idx = Math.floor(idx / 2);
  }
  return {
    merkleRoot: bytesToHex(reverseBytes(level[0])),
    merkle: branch,
    pos,
  };
}

test('pure sha256 and sha256d match node:crypto across boundary lengths and real Bitcoin headers', () => {
  for (const len of [0, 1, 32, 55, 56, 63, 64, 65, 80, 114, 128, 513]) {
    const buf = new Uint8Array(len);
    for (let i = 0; i < len; i++) buf[i] = (i * 131 + 17) & 0xff;
    const expected1 = createHash('sha256').update(buf).digest('hex');
    const expected2 = createHash('sha256').update(Buffer.from(expected1, 'hex')).digest('hex');
    assert.equal(bytesToHex(sha256(buf)), expected1, `sha256 len=${len}`);
    assert.equal(bytesToHex(sha256d(buf)), expected2, `sha256d len=${len}`);
  }

  // Default powLimit is BITCOIN_POW_LIMIT_MAINNET (no explicit powLimit needed):
  const genesis = parseBitcoinHeader(BTC_GENESIS_HEADER_HEX, { expectedHash: BTC_GENESIS_HASH });
  assert.equal(genesis.blockHash, BTC_GENESIS_HASH);
  assert.equal(genesis.timestamp, 1231006505);

  const b100k = parseBitcoinHeader(BTC_BLOCK_100000_HEADER_HEX, { expectedHash: BTC_BLOCK_100000_HASH });
  assert.equal(b100k.blockHash, BTC_BLOCK_100000_HASH);
  assert.equal(b100k.merkleRoot, BTC_BLOCK_100000_MERKLE_ROOT);
});

test('non-circular golden vector: real confirmed Sequentia testnet block 274000 (330 bytes) + posFinalityHeight === 0 semantics', () => {
  assert.equal(SEQ_TESTNET_274000_HEADER_HEX.length, 660);
  const realHeader = parseSequentiaHeader(SEQ_TESTNET_274000_HEADER_HEX, {
    expectedHash: SEQ_TESTNET_274000_HASH,
    posFinalityHeight: 265_500,
  });

  assert.equal(realHeader.blockHash, SEQ_TESTNET_274000_HASH);
  assert.equal(realHeader.height, 274_000);
  assert.equal(realHeader.prevBlockHash, SEQ_TESTNET_274000_PREV_HASH);
  assert.equal(realHeader.merkleRoot, SEQ_TESTNET_274000_MERKLE_ROOT);
  assert.equal(realHeader.anchor.height, SEQ_TESTNET_274000_ANCHOR_HEIGHT);
  assert.equal(realHeader.anchor.hash, SEQ_TESTNET_274000_ANCHOR_HASH);
  assert.equal(realHeader.isDynafed, false);

  // posFinalityHeight === 0 means PoS round witness is DISABLED (consensus.h:13-16):
  const noWitnessBlk = buildSequentiaHeader({ height: 500, posWitness: null });
  const parsedNoWit = parseSequentiaHeader(noWitnessBlk.rawHex, {
    expectedHash: noWitnessBlk.expectedHash,
    posFinalityHeight: 0,
  });
  assert.equal(parsedNoWit.height, 500);

  // With posFinalityHeight === 0, trailing witness bytes (like the trailing 0x00 on block 274000) are rejected:
  assert.throws(
    () => parseSequentiaHeader(SEQ_TESTNET_274000_HEADER_HEX, { posFinalityHeight: 0 }),
    (err) => err instanceof VerificationError && err.code === 'SEQUENTIA_HEADER_MALFORMED',
  );
});

test('raw Sequentia header SHA256d verification & 36-byte Bitcoin anchor extraction (valid, witness, tampered anchor, bad hash)', () => {
  const anchorHash = '0000000000332055be8f1dabdf957cdb4b02afe60097f9535b6facc75b9c6c6c';
  const built = buildSequentiaHeader({
    height: 270_123,
    anchorHeight: 143_437,
    anchorHash,
    posWitness: new Uint8Array(114).fill(0x5c),
  });

  const parsed = parseSequentiaHeader(built.rawHex, {
    expectedHash: built.expectedHash,
    posFinalityHeight: 265_500,
  });
  assert.equal(parsed.blockHash, built.expectedHash);
  assert.equal(parsed.height, 270_123);
  assert.equal(parsed.anchor.height, 143_437);
  assert.equal(parsed.anchor.hash, anchorHash);
  assert.equal(parsed.anchor.rawHex.length, 72);

  // Changing proof.solution keeps blockHash identical, whereas mutating 1 bit of the 36-byte Bitcoin anchor changes blockHash:
  const diffSolution = buildSequentiaHeader({
    height: 270_123,
    anchorHeight: 143_437,
    anchorHash,
    solutionHex: 'bb'.repeat(140),
    posWitness: new Uint8Array(0),
  });
  assert.equal(diffSolution.expectedHash, built.expectedHash);
  assert.equal(parseSequentiaHeader(diffSolution.rawHex, { expectedHash: built.expectedHash }).anchor.hash, anchorHash);

  const tamperedBytes = built.rawBytes.slice();
  tamperedBytes[76] ^= 0x01;
  assert.throws(
    () => parseSequentiaHeader(tamperedBytes, { expectedHash: built.expectedHash }),
    (err) => err instanceof VerificationError && err.code === 'SEQUENTIA_HEADER_HASH_MISMATCH',
  );

  const tamperedAnchorHashBytes = built.rawBytes.slice();
  tamperedAnchorHashBytes[95] ^= 0x80;
  assert.throws(
    () => parseSequentiaHeader(tamperedAnchorHashBytes, { expectedHash: built.expectedHash }),
    (err) => err instanceof VerificationError && err.code === 'SEQUENTIA_HEADER_HASH_MISMATCH',
  );

  assert.throws(
    () => parseSequentiaHeader(built.rawHex, {
      expectedHash: built.expectedHash,
      untrustedAnchor: { height: 143_438, hash: anchorHash },
    }),
    (err) => err instanceof VerificationError && err.code === 'ANCHOR_TAMPERED',
  );

  assert.throws(
    () => parseSequentiaHeader(built.rawHex, { expectedHash: 'ff'.repeat(32) }),
    (err) => err instanceof VerificationError && err.code === 'SEQUENTIA_HEADER_HASH_MISMATCH',
  );

  const badWitness = concatBytes(
    buildSequentiaHeader({ posWitness: null }).rawBytes,
    Uint8Array.of(50),
    new Uint8Array(50),
  );
  assert.throws(
    () => parseSequentiaHeader(badWitness),
    (err) => err instanceof VerificationError && err.code === 'SEQUENTIA_HEADER_MALFORMED',
  );

  // Dynamic federation header variant (MSB 0x80000000 set on nVersion):
  const dynaPrefix = new Uint8Array(112);
  const dynaDv = new DataView(dynaPrefix.buffer);
  dynaDv.setUint32(0, (0x20000000 | 0x80000000) >>> 0, true);
  dynaPrefix.set(reverseBytes(hexToBytes('33'.repeat(32))), 4);
  dynaPrefix.set(reverseBytes(hexToBytes('44'.repeat(32))), 36);
  dynaDv.setUint32(68, 1_736_000_000, true);
  dynaDv.setUint32(72, 42_000, true);
  dynaDv.setUint32(76, 150_000, true);
  dynaPrefix.set(reverseBytes(hexToBytes(anchorHash)), 80);
  const dynaParams = concatBytes(
    Uint8Array.of(1, 1, 0x51, 100, 0, 0, 0),
    new Uint8Array(32).fill(0x77),
    Uint8Array.of(0),
  );
  const dynaPreimage = concatBytes(dynaPrefix, dynaParams);
  const dynaHash = bytesToHex(reverseBytes(new Uint8Array(
    createHash('sha256').update(createHash('sha256').update(dynaPreimage).digest()).digest(),
  )));
  const dynaWire = concatBytes(dynaPreimage, Uint8Array.of(1, 2, 0xde, 0xad));
  const parsedDyna = parseSequentiaHeader(dynaWire, { expectedHash: dynaHash });
  assert.equal(parsedDyna.isDynafed, true);
  assert.equal(parsedDyna.height, 42_000);
  assert.equal(parsedDyna.anchor.height, 150_000);
  assert.equal(parsedDyna.anchor.hash, anchorHash);
});

test('Bitcoin PoW verification: default mainnet powLimit, difficulty continuity, testnet4 20m rule, [0.25x, 4x] retarget, checkpoint+1 alignment, & reorg supremacy', () => {
  // 1. Default powLimit is BITCOIN_POW_LIMIT_MAINNET (0x1d00ffff); regtest 0x207fffff is rejected by default!
  assert.equal(targetToCompactBits(BITCOIN_POW_LIMIT_MAINNET), 0x1d00ffff);
  assert.equal(targetToCompactBits(BITCOIN_POW_LIMIT_REGTEST), 0x207fffff);
  assert.throws(
    () => compactBitsToTarget(0x207fffff),
    (err) => err instanceof VerificationError && err.code === 'BITCOIN_POW_INVALID',
  );
  assert.throws(
    () => compactBitsToTarget(0x1d80ffff),
    (err) => err instanceof VerificationError && err.code === 'BITCOIN_POW_INVALID',
  );

  // 2. Real Bitcoin mainnet chain 0 -> 1 -> 2, and checkpoint+1 alignment check:
  const chainFrom0 = verifyBitcoinHeaderChain({
    checkpoint: { height: 0, hash: BTC_GENESIS_HASH, bits: 0x1d00ffff },
    headers: [BTC_GENESIS_HEADER_HEX, BTC_BLOCK1_HEADER_HEX, BTC_BLOCK2_HEADER_HEX],
  });
  const chainFrom1 = verifyBitcoinHeaderChain({
    checkpoint: { height: 0, hash: BTC_GENESIS_HASH, bits: 0x1d00ffff },
    headers: [BTC_BLOCK1_HEADER_HEX, BTC_BLOCK2_HEADER_HEX],
  });
  assert.equal(chainFrom0.tipHeight, 2);
  assert.equal(chainFrom1.tipHeight, 2);
  assert.equal(chainFrom1.startHeight, 1);
  assert.equal(chainFrom1.byHeight.get(0).blockHash, BTC_GENESIS_HASH);
  assert.equal(chainFrom1.byHeight.get(1).blockHash, BTC_BLOCK1_HASH);
  assert.equal(chainFrom1.byHeight.get(2).blockHash, BTC_BLOCK2_HASH);
  assert.equal(chainFrom1.addedWork, chainFrom0.addedWork);
  assert.equal(chainFrom1.totalWork, chainFrom0.totalWork);

  // minChainWork enforcement:
  assert.throws(
    () => verifyBitcoinHeaderChain({
      checkpoint: { height: 0, hash: BTC_GENESIS_HASH },
      headers: [BTC_GENESIS_HEADER_HEX, BTC_BLOCK1_HEADER_HEX],
      minChainWork: chainFrom0.totalWork + 1n,
    }),
    (err) => err instanceof VerificationError && err.code === 'BITCOIN_INSUFFICIENT_CHAINWORK',
  );

  // 3. Intra-epoch difficulty continuity & testnet4 20-minute min-difficulty rule:
  const harderBits = 0x1f07ffff; // 2x harder than 0x1f0fffff
  const easierBits = 0x1f0fffff;
  const regtestMinBits = 0x207fffff; // powLimitBits under BITCOIN_POW_LIMIT_REGTEST
  const h100 = mineBitcoinHeader({ timestamp: 1_700_000_000, bits: harderBits, merkleRoot: 'aa'.repeat(32) });
  const h101BadDrop = mineBitcoinHeader({ prevBlockHash: h100.blockHash, timestamp: 1_700_000_600, bits: easierBits });

  // Mainnet rejects mid-epoch difficulty softening even if header satisfies its own weaker nBits:
  assert.throws(
    () => verifyBitcoinHeaderChain({
      checkpoint: { height: 100, hash: h100.blockHash },
      headers: [h100.rawHex, h101BadDrop.rawHex],
      powLimit: BITCOIN_POW_LIMIT_REGTEST,
      isTestnet: false,
    }),
    (err) => err instanceof VerificationError && err.code === 'BITCOIN_DIFFICULTY_INVALID',
  );

  // Testnet4 permits min-difficulty ONLY when timestamp > prev.timestamp + 1200, and resets to epochBits afterwards:
  const h101MinDiffGap = mineBitcoinHeader({
    prevBlockHash: h100.blockHash,
    timestamp: 1_700_000_000 + 1201,
    bits: regtestMinBits,
  });
  const h102NoGapStillMin = mineBitcoinHeader({
    prevBlockHash: h101MinDiffGap.blockHash,
    timestamp: 1_700_000_000 + 1800, // +599s <= 1200s!
    bits: regtestMinBits,
  });
  const h102ResetEpoch = mineBitcoinHeader({
    prevBlockHash: h101MinDiffGap.blockHash,
    timestamp: 1_700_000_000 + 1800,
    bits: harderBits,
  });

  assert.throws(
    () => verifyBitcoinHeaderChain({
      checkpoint: { height: 100, hash: h100.blockHash },
      headers: [h100.rawHex, h101MinDiffGap.rawHex, h102NoGapStillMin.rawHex],
      powLimit: BITCOIN_POW_LIMIT_REGTEST,
      isTestnet: true,
    }),
    (err) => err instanceof VerificationError && err.code === 'BITCOIN_DIFFICULTY_INVALID',
  );

  const validTestnetChain = verifyBitcoinHeaderChain({
    checkpoint: { height: 100, hash: h100.blockHash },
    headers: [h100.rawHex, h101MinDiffGap.rawHex, h102ResetEpoch.rawHex],
    powLimit: BITCOIN_POW_LIMIT_REGTEST,
    isTestnet: true,
  });
  assert.equal(validTestnetChain.tipHeight, 102);

  // 4. 2016-block retarget boundary enforces [0.25x, 4x] adjustment bound:
  const h2015 = mineBitcoinHeader({ timestamp: 1_700_100_000, bits: 0x1f03ffff });
  const within4xBits = calculateNextWorkRequired(0x1f03ffff, 1_700_100_000 + 4_838_400, 1_700_100_000, BITCOIN_POW_LIMIT_REGTEST);
  const h2016Valid = mineBitcoinHeader({ prevBlockHash: h2015.blockHash, timestamp: 1_700_100_600, bits: within4xBits });
  const h2016Over4x = mineBitcoinHeader({ prevBlockHash: h2015.blockHash, timestamp: 1_700_100_600, bits: 0x207fffff });

  const retargetOk = verifyBitcoinHeaderChain({
    checkpoint: { height: 2015, hash: h2015.blockHash },
    headers: [h2015.rawHex, h2016Valid.rawHex],
    powLimit: BITCOIN_POW_LIMIT_REGTEST,
  });
  assert.equal(retargetOk.tipHeight, 2016);

  assert.throws(
    () => verifyBitcoinHeaderChain({
      checkpoint: { height: 2015, hash: h2015.blockHash },
      headers: [h2015.rawHex, h2016Over4x.rawHex],
      powLimit: BITCOIN_POW_LIMIT_REGTEST,
    }),
    (err) => err instanceof VerificationError && err.code === 'BITCOIN_DIFFICULTY_INVALID',
  );

  // 5. Reorg detection & client-side Bitcoin anchoring supremacy:
  const cp100 = mineBitcoinHeader({ timestamp: 1_700_000_000, merkleRoot: '10'.repeat(32) });
  const a101 = mineBitcoinHeader({ prevBlockHash: cp100.blockHash, timestamp: 1_700_000_600, merkleRoot: 'a1'.repeat(32) });
  const a102 = mineBitcoinHeader({ prevBlockHash: a101.blockHash, timestamp: 1_700_001_200, merkleRoot: 'a2'.repeat(32) });

  const b101 = mineBitcoinHeader({ prevBlockHash: cp100.blockHash, timestamp: 1_700_000_605, merkleRoot: 'b1'.repeat(32) });
  const b102 = mineBitcoinHeader({ prevBlockHash: b101.blockHash, timestamp: 1_700_001_205, merkleRoot: 'b2'.repeat(32) });
  const b103 = mineBitcoinHeader({ prevBlockHash: b102.blockHash, timestamp: 1_700_001_805, merkleRoot: 'b3'.repeat(32) });
  const b104 = mineBitcoinHeader({ prevBlockHash: b103.blockHash, timestamp: 1_700_002_405, merkleRoot: 'b4'.repeat(32) });

  const checkpoint = { height: 100, hash: cp100.blockHash };
  const selection = selectBestBitcoinChain(
    checkpoint,
    [
      [cp100.rawHex, a101.rawHex, a102.rawHex],
      [b101.rawHex, b102.rawHex, b103.rawHex, b104.rawHex], // starts at cp.height + 1!
    ],
    { powLimit: BITCOIN_POW_LIMIT_REGTEST },
  );
  assert.equal(selection.reorgDetected, true);
  assert.equal(selection.best.tipHeight, 104);
  assert.equal(selection.best.tipHash, b104.blockHash);

  const orphanedSeqRaw = buildSequentiaHeader({ height: 5000, anchorHeight: 102, anchorHash: a102.blockHash });
  const orphanedSeqHeader = parseSequentiaHeader(orphanedSeqRaw.rawHex, { expectedHash: orphanedSeqRaw.expectedHash });
  const undoneVerdict = verifySequentiaAnchorSupremacy(orphanedSeqHeader, selection.best);
  assert.equal(undoneVerdict.valid, false);
  assert.equal(undoneVerdict.status, 'undone');
  assert.throws(
    () => assertSequentiaAnchorSupremacy(orphanedSeqHeader, selection.best),
    (err) => err instanceof VerificationError && err.code === 'ANCHOR_UNDONE' && err.status === 'undone',
  );

  const canonicalSeqRaw = buildSequentiaHeader({ height: 5001, anchorHeight: 102, anchorHash: b102.blockHash });
  const canonicalSeqHeader = parseSequentiaHeader(canonicalSeqRaw.rawHex, { expectedHash: canonicalSeqRaw.expectedHash });
  const okVerdict = assertSequentiaAnchorSupremacy(canonicalSeqHeader, selection.best, { minAnchorConfirmations: 3 });
  assert.equal(okVerdict.valid, true);
  assert.equal(okVerdict.anchorDepth, 3);
});

test('transaction Merkle inclusion proof verification (real Bitcoin block 100,000, odd tree, tampered branch, CVE-2012-2459 guard)', () => {
  for (let pos = 0; pos < BTC_BLOCK_100000_TXIDS.length; pos++) {
    const proof = buildMerkleTreeAndProof(BTC_BLOCK_100000_TXIDS, pos);
    assert.equal(proof.merkleRoot, BTC_BLOCK_100000_MERKLE_ROOT);
    assert.equal(
      verifyMerkleProof({
        txid: BTC_BLOCK_100000_TXIDS[pos],
        merkle: proof.merkle,
        pos,
        merkleRoot: BTC_BLOCK_100000_MERKLE_ROOT,
      }),
      true,
    );
    assert.equal(assertMerkleProof({
      txid: BTC_BLOCK_100000_TXIDS[pos],
      merkle: proof.merkle,
      pos,
      merkleRoot: BTC_BLOCK_100000_MERKLE_ROOT,
    }).depth, 2);
  }

  const coinbaseOnly = BTC_BLOCK_100000_TXIDS[0];
  assert.equal(verifyMerkleProof({ txid: coinbaseOnly, merkle: [], pos: 0, merkleRoot: coinbaseOnly }), true);
  assert.equal(verifyMerkleProof({ txid: coinbaseOnly, merkle: [], pos: 1, merkleRoot: coinbaseOnly }), false);

  const oddTxs = BTC_BLOCK_100000_TXIDS.slice(0, 3);
  const oddProof = buildMerkleTreeAndProof(oddTxs, 2);
  assert.equal(verifyMerkleProof({ txid: oddTxs[2], merkle: oddProof.merkle, pos: 2, merkleRoot: oddProof.merkleRoot }), true);

  const validProof = buildMerkleTreeAndProof(BTC_BLOCK_100000_TXIDS, 1);
  const tamperedBranch = [('00' + validProof.merkle[0].slice(2)), validProof.merkle[1]];
  assert.equal(verifyMerkleProof({
    txid: BTC_BLOCK_100000_TXIDS[1],
    merkle: tamperedBranch,
    pos: 1,
    merkleRoot: BTC_BLOCK_100000_MERKLE_ROOT,
  }), false);

  assert.throws(
    () => computeMerkleRoot(oddTxs[0], [oddTxs[0]], 1),
    (err) => err instanceof VerificationError && err.code === 'MERKLE_PROOF_INVALID',
  );
});

test('multi-peer cross-check: distinct-host quorum, 2-vs-1 halt, 1-block lag tolerance, single-Btc-fetch batching, & loopback Esplora override', async () => {
  const btc500 = mineBitcoinHeader({ timestamp: 1_710_000_000, merkleRoot: '50'.repeat(32) });
  const btc501 = mineBitcoinHeader({ prevBlockHash: btc500.blockHash, timestamp: 1_710_000_600, merkleRoot: '51'.repeat(32) });
  const btc502 = mineBitcoinHeader({ prevBlockHash: btc501.blockHash, timestamp: 1_710_001_200, merkleRoot: '52'.repeat(32) });
  const btc503 = mineBitcoinHeader({ prevBlockHash: btc502.blockHash, timestamp: 1_710_001_800, merkleRoot: '53'.repeat(32) });
  const btcAlt501 = mineBitcoinHeader({ prevBlockHash: btc500.blockHash, timestamp: 1_710_000_601, merkleRoot: '99'.repeat(32) });
  const btcAlt502 = mineBitcoinHeader({ prevBlockHash: btcAlt501.blockHash, timestamp: 1_710_001_201, merkleRoot: '98'.repeat(32) });

  const txA = BTC_BLOCK_100000_TXIDS[1];
  const txB = BTC_BLOCK_100000_TXIDS[2];
  const proofA = buildMerkleTreeAndProof(BTC_BLOCK_100000_TXIDS, 1);
  const proofB = buildMerkleTreeAndProof(BTC_BLOCK_100000_TXIDS, 2);

  const seqBlockGood = buildSequentiaHeader({
    height: 9_001,
    merkleRoot: BTC_BLOCK_100000_MERKLE_ROOT,
    anchorHeight: 501,
    anchorHash: btc501.blockHash,
  });
  const seqBlockNext = buildSequentiaHeader({
    height: 9_002,
    prevBlockHash: seqBlockGood.expectedHash,
    merkleRoot: BTC_BLOCK_100000_MERKLE_ROOT,
    anchorHeight: 502,
    anchorHash: btc502.blockHash,
  });
  const seqBlockFork = buildSequentiaHeader({
    height: 9_001,
    merkleRoot: BTC_BLOCK_100000_MERKLE_ROOT,
    anchorHeight: 501,
    anchorHash: btcAlt501.blockHash,
  });

  const seqPeers = [
    'https://seq-1.peers.test/api',
    'https://seq-2.peers.test/api',
    'https://seq-3.peers.test/api',
  ];
  const btcPeers = [
    'https://btc-1.peers.test/api',
    'https://btc-2.peers.test/api',
  ];
  const checkpoint = { height: 500, hash: btc500.blockHash };

  function makeNetworkFetch({
    seq3Block = seqBlockGood,
    seq3NotFound = false,
    btc2AltFork = false,
    btc1Tip = 502,
    btc2Tip = 502,
    seqTips = [9001, 9001, 9001],
  } = {}) {
    const calls = [];
    let btcTipCalls = 0;
    const fetchFn = async (url) => {
      calls.push(url);
      if (url.includes('anchorstatus')) {
        throw new Error('/anchorstatus must NEVER be called');
      }
      const seqIdx = seqPeers.findIndex((p) => url.startsWith(p));
      if (seqIdx >= 0) {
        const isSeq3 = seqIdx === 2;
        const blk9001 = isSeq3 ? seq3Block : seqBlockGood;
        if (url.endsWith('/blocks/tip/height')) {
          return { ok: true, status: 200, async text() { return String(seqTips[seqIdx]); } };
        }
        if (url.endsWith('/block-height/9001')) {
          return { ok: true, status: 200, async text() { return blk9001.expectedHash; } };
        }
        if (url.endsWith('/block-height/9002')) {
          return { ok: true, status: 200, async text() { return seqBlockNext.expectedHash; } };
        }
        for (const [txid, proof] of [[txA, proofA], [txB, proofB]]) {
          if (url.endsWith(`/tx/${txid}/status`)) {
            if (isSeq3 && seq3NotFound) return { ok: false, status: 404 };
            return {
              ok: true,
              status: 200,
              async json() { return { confirmed: true, block_height: 9_001, block_hash: blk9001.expectedHash }; },
            };
          }
          if (url.endsWith(`/tx/${txid}/merkle-proof`)) {
            return {
              ok: true,
              status: 200,
              async json() { return { block_height: 9_001, merkle: proof.merkle, pos: proof.pos }; },
            };
          }
        }
        if (url.endsWith(`/block/${blk9001.expectedHash}/header`)) {
          return { ok: true, status: 200, async text() { return blk9001.rawHex; } };
        }
        if (url.endsWith(`/block/${seqBlockNext.expectedHash}/header`)) {
          return { ok: true, status: 200, async text() { return seqBlockNext.rawHex; } };
        }
      }

      const isBtc2 = url.startsWith('https://btc-2.peers.test/api');
      const chain = (isBtc2 && btc2AltFork)
        ? [btc500, btcAlt501, btcAlt502]
        : [btc500, btc501, btc502, btc503];

      if (url.endsWith('/blocks/tip/height')) {
        btcTipCalls++;
        return { ok: true, status: 200, async text() { return String(isBtc2 ? btc2Tip : btc1Tip); } };
      }
      for (let i = 0; i < chain.length; i++) {
        const h = 500 + i;
        if (url.endsWith(`/block-height/${h}`)) {
          return { ok: true, status: 200, async text() { return chain[i].blockHash; } };
        }
        if (url.endsWith(`/block/${chain[i].blockHash}/header`)) {
          return { ok: true, status: 200, async text() { return chain[i].rawHex; } };
        }
      }
      return { ok: false, status: 404 };
    };
    return { fetchFn, calls, getBtcTipCalls: () => btcTipCalls };
  }

  // 1. Unanimous quorum WITH 1-block propagation lag across both Sequentia (9002 vs 9001)
  // and Bitcoin (503 vs 502) PASSES cleanly at common confirmed height, and verifies
  // Bitcoin chain ONCE across a multi-offer swap!
  const laggedHonest = makeNetworkFetch({
    btc1Tip: 503,
    btc2Tip: 502,
    seqTips: [9002, 9001, 9002],
  });
  const tipOk = await verifyChainTipBeforeSwap({
    checkpoint,
    sequentiaEndpoints: seqPeers,
    bitcoinEndpoints: btcPeers,
    powLimit: BITCOIN_POW_LIMIT_REGTEST,
    fetchFn: laggedHonest.fetchFn,
  });
  assert.equal(tipOk.commonHeight, 9001);
  assert.equal(tipOk.bitcoinChain.tipHeight, 502);

  const batchSwap = makeNetworkFetch({ btc1Tip: 503, btc2Tip: 502 });
  const batchRes = await verifyPreSwapQuorum({
    offers: [
      { pool: { base_txid: txA, quote_txid: txB } },
    ],
    endpoints: {
      sequentiaEsplora: seqPeers,
      bitcoinEsplora: btcPeers,
      bitcoinCheckpoint: checkpoint,
      isTestnet: false,
      requireFullQuorum: true,
    },
    powLimit: BITCOIN_POW_LIMIT_REGTEST,
    fetchFn: batchSwap.fetchFn,
  });
  assert.equal(batchRes.transactions.length, 2);
  // Bitcoin tip height queried once per peer (2 peers = 2 calls total), NOT repeated per txid!
  assert.equal(batchSwap.getBtcTipCalls(), 2);

  // 2. Stalled/eclipsed peer lagging by > 2 blocks HALTS with PEER_DISAGREEMENT:
  const eclipsedLag = makeNetworkFetch({ seqTips: [9002, 8995, 9002] });
  await assert.rejects(
    verifyChainTipBeforeSwap({
      sequentiaEndpoints: seqPeers,
      fetchFn: eclipsedLag.fetchFn,
    }),
    (err) => err instanceof VerificationError && err.code === 'PEER_DISAGREEMENT',
  );

  // 3. 2-vs-1 Sequentia peer disagreement HALTS:
  const split2v1 = makeNetworkFetch({ seq3Block: seqBlockFork });
  await assert.rejects(
    verifyTransactionBeforeSwap({
      txid: txA,
      checkpoint,
      sequentiaEndpoints: seqPeers,
      bitcoinEndpoints: btcPeers,
      powLimit: BITCOIN_POW_LIMIT_REGTEST,
      fetchFn: split2v1.fetchFn,
    }),
    (err) => err instanceof VerificationError && err.code === 'PEER_DISAGREEMENT',
  );

  // 4. Same-hostname aliases (`a.com/1`, `a.com/2`, `a.com./%61pi`, `a.com//v2`) CANNOT spoof a 3-peer quorum:
  await assert.rejects(
    verifyPeerQuorum(
      [
        'https://a.com/1',
        'https://a.com/2',
        'https://A.COM./%61pi',
        'https://a.com//v2',
      ],
      async () => 'same',
      { minQuorum: 3, localOverride: false },
    ),
    (err) => err instanceof VerificationError && err.code === 'INSUFFICIENT_PEER_QUORUM',
  );

  // 5. Single-endpoint testnet default verifies raw header + Merkle proof and emits quorumWarning,
  // while 2-peer disagreement ALWAYS halts and requireFullQuorum=true enforces M=3:
  const singlePeerRes = await verifyPreSwapQuorum({
    offers: [{ covenant: { covenantTxid: txA } }],
    endpoints: {
      sequentiaEsplora: ['https://seq-1.peers.test/api'],
      bitcoinEsplora: btcPeers,
      bitcoinCheckpoint: checkpoint,
      isTestnet: false,
      requireFullQuorum: false,
    },
    powLimit: BITCOIN_POW_LIMIT_REGTEST,
    fetchFn: laggedHonest.fetchFn,
  });
  assert.equal(singlePeerRes.transactions.length, 1);
  assert.match(singlePeerRes.quorumWarning, /1 of 3 recommended Sequentia peers/);

  await assert.rejects(
    verifyPreSwapQuorum({
      offers: [{ covenant: { covenantTxid: txA } }],
      endpoints: {
        sequentiaEsplora: ['https://seq-1.peers.test/api'],
        bitcoinEsplora: btcPeers,
        requireFullQuorum: true,
      },
      powLimit: BITCOIN_POW_LIMIT_REGTEST,
      fetchFn: laggedHonest.fetchFn,
    }),
    (err) => err instanceof VerificationError && err.code === 'INSUFFICIENT_PEER_QUORUM',
  );

  // 6. Local 127.0.0.1 loopback Esplora override passes with quorum=1 regardless of wallet connector:
  const localEp = resolveEndpoints({
    storage: {
      getItem: (k) => (k === ENDPOINTS_STORAGE_KEY
        ? JSON.stringify({
          sequentiaEsplora: ['http://127.0.0.1:3003/api'],
          bitcoinEsplora: ['http://127.0.0.1:3004/api'],
        })
        : null),
    },
    loc: { hostname: 'ipfs.example', search: '' },
  });
  assert.equal(localEp.isLocalEsplora, true);
  const localFetch = async (url) => {
    if (url.startsWith('http://127.0.0.1:3003/api/')) {
      return laggedHonest.fetchFn(url.replace('http://127.0.0.1:3003/api', 'https://seq-1.peers.test/api'));
    }
    if (url.startsWith('http://127.0.0.1:3004/api/')) {
      return laggedHonest.fetchFn(url.replace('http://127.0.0.1:3004/api', 'https://btc-1.peers.test/api'));
    }
    return { ok: false, status: 404 };
  };
  const localVerified = await verifyPreSwapQuorum({
    offers: [{ covenant: { covenant_txid: txA } }],
    endpoints: localEp,
    checkpoint,
    powLimit: BITCOIN_POW_LIMIT_REGTEST,
    fetchFn: localFetch,
  });
  assert.equal(localVerified.transactions[0].localOverride, true);
  assert.equal(localVerified.quorumWarning, null);
});

test('extractCovenantTxids fails closed on malformed covenant/pool txids and selectMatchedBookOffers scopes verification strictly to lifted offers', () => {
  const validA = '11'.repeat(32);
  const validB = '22'.repeat(32);
  const validC = '33'.repeat(32);

  assert.deepEqual(
    extractCovenantTxids([
      { covenant: { covenantTxid: validA } },
      { raw: { pool: { base_txid: validB, quote_txid: validC } } },
    ]),
    [validA, validB, validC],
  );

  // Fail closed — never silently downgrade broken covenant/pool offers to tip-only!
  for (const broken of [
    { covenant: {} },
    { covenant: { covenant_txid: 'not-64-hex' } },
    { raw: { covenant: { covenantTxid: '' } } },
    { pool: { base_txid: validA } }, // missing quote_txid
    { pool: { base_txid: 'bad', quote_txid: validB } },
    { txid: '1234' },
  ]) {
    assert.throws(
      () => extractCovenantTxids(broken),
      (err) => err instanceof VerificationError && err.code === 'OFFER_TXID_INVALID',
    );
  }

  // Scoped matched-offer selection prevents bogus/uncrossed offers from DoSing swaps and skips post_only:
  const TSEQ = '00'.repeat(31) + '01';
  const USDX = '2a515539da5e6a60caa7766ecd65bac0c10d15717ddd2088844ba58f4d04b9de';
  const bestAsk = {
    offer_id: 'good-ask-0.20',
    offer_asset: TSEQ,
    want_asset: USDX,
    offer_amount: String(50n * 100_000_000n),
    covenant: { covenant_txid: validA, covenant_vout: 0, rate_num: '20', rate_den: '100' },
  };
  const deepBogusAsk = {
    offer_id: 'bogus-ask-999',
    offer_asset: TSEQ,
    want_asset: USDX,
    offer_amount: String(50n * 100_000_000n),
    covenant: { covenant_txid: 'BROKEN_TXID', covenant_vout: 0, rate_num: '99900', rate_den: '100' },
  };
  const oppositeBid = {
    offer_id: 'bid-0.19',
    offer_asset: USDX,
    want_asset: TSEQ,
    offer_amount: String(19n * 100_000_000n),
    covenant: { covenant_txid: 'ALSO_BROKEN', covenant_vout: 0, rate_num: '100', rate_den: '19' },
  };
  const allOffers = [deepBogusAsk, oppositeBid, bestAsk];

  // Post-only limit order lifts nothing -> []:
  assert.deepEqual(
    selectMatchedBookOffers(allOffers, {
      params: { type: 'limit', base: TSEQ, quote: USDX, side: 'buy', amount: String(10n * 100_000_000n), price: String(20_000_000n), post_only: true },
      basePrec: 8,
      quotePrec: 8,
    }),
    [],
  );

  // Non-crossing resting limit buy at 0.195 lifts nothing -> []:
  assert.deepEqual(
    selectMatchedBookOffers(allOffers, {
      params: { type: 'limit', base: TSEQ, quote: USDX, side: 'buy', amount: String(10n * 100_000_000n), price: String(19_500_000n) },
      basePrec: 8,
      quotePrec: 8,
    }),
    [],
  );

  // Crossing buy for 10 tSEQ at <= 0.202 selects ONLY `bestAsk`, completely excluding `deepBogusAsk` & `oppositeBid`:
  const matched = selectMatchedBookOffers(allOffers, {
    params: { type: 'limit', base: TSEQ, quote: USDX, side: 'buy', amount: String(10n * 100_000_000n), price: String(20_200_000n), rest: false },
    basePrec: 8,
    quotePrec: 8,
  });
  assert.equal(matched.length, 1);
  assert.equal(matched[0].offer_id, 'good-ask-0.20');
  assert.deepEqual(extractCovenantTxids(matched), [validA]);
});

test('order ticket halts before placeOrder when pre-swap multi-peer verification detects disagreement', async () => {
  const mkNode = (tag) => ({
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    value: '',
    checked: false,
    disabled: false,
    readOnly: false,
    hidden: false,
    style: {},
    children: [],
    attributes: new Map(),
    listeners: new Map(),
    classList: { add() {}, remove() {}, contains() { return false; } },
    appendChild(c) { this.children.push(c); return c; },
    setAttribute(k, v) { this.attributes.set(k, String(v)); },
    getAttribute(k) { return this.attributes.get(k) ?? null; },
    addEventListener(t, fn) { this.listeners.set(t, [...(this.listeners.get(t) || []), fn]); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
  });
  const orderForm = mkNode('div'); orderForm.id = 'orderForm';
  const byId = (id) => {
    const walk = (root) => {
      if (root.id === id) return root;
      for (const ch of root.children || []) {
        const hit = walk(ch);
        if (hit) return hit;
      }
      return null;
    };
    return walk(orderForm);
  };

  const TSEQ = '0000000000000000000000000000000000000000000000000000000000000001';
  const USDX = '2a515539da5e6a60caa7766ecd65bac0c10d15717ddd2088844ba58f4d04b9de';
  const placeOrderCalls = [];

  const ticket = createOrderTicket({
    getView: () => ({ base: TSEQ, quote: USDX }),
    getCanon: () => ({ base: TSEQ, quote: USDX }),
    getInv: () => false,
    getBookState: () => ({
      book: {
        bids: [{ price: 0.2, size: 500n * 100_000_000n, total: 100n * 100_000_000n, orders: 1 }],
        asks: [{ price: 0.2, size: 500n * 100_000_000n, total: 100n * 100_000_000n, orders: 1 }],
        best: { bid: 0.2, ask: 0.2 },
      },
      bookLoaded: true,
      bookError: null,
    }),
    getWalletState: () => ({
      held: { [TSEQ]: String(500n * 100_000_000n), [USDX]: String(500n * 100_000_000n) },
      spendable: { [TSEQ]: String(500n * 100_000_000n), [USDX]: String(500n * 100_000_000n) },
      features: new Set(['order-no-rest']),
    }),
    provider: {
      hasWallet: () => true,
      account: () => ({ address: 'tex1qtest' }),
      connect: async () => ({ address: 'tex1qtest' }),
      supports: async () => true,
      tryFeatures: async () => new Set(['order-no-rest']),
      features: async () => new Set(['order-no-rest']),
      request: async (method, params) => {
        placeOrderCalls.push({ method, params });
        return { filled: 1 };
      },
    },
    byId,
    createEl: (t, c, txt) => {
      const n = mkNode(t);
      if (c) n.className = c;
      if (txt != null) n.textContent = String(txt);
      return n;
    },
    getDoc: () => ({ activeElement: null }),
    onVerifyPreSwap: async () => {
      throw new VerificationError('PEER_DISAGREEMENT', 'Sequentia Esplora: peer disagreement detected; halting swap');
    },
    fmtDisplayPrice: String,
    precFn: () => 8,
    tkFn: (h) => (h === TSEQ ? 'tSEQ' : 'USDX'),
    priceUsdFn: (h) => (h === USDX ? 1 : 0.2),
    unitsFn: () => '10',
    fmtMagnitudeFn: () => '10',
  });

  ticket.resetForPair();
  const payInput = byId('fPay');
  payInput.value = '10';
  for (const fn of payInput.listeners.get('input') || []) fn();

  await ticket.submit();

  assert.equal(placeOrderCalls.length, 0, 'placeOrder must NEVER be called when pre-swap verification halts');
  assert.match(byId('fStatus').textContent, /peer disagreement detected; halting swap/);
  assert.equal(byId('fStatus').className, 'status err');
});

test('selectMatchedBookOffers enforces wallet lotFit / min_lot / resting_leaf / pool / LN semantics so decoy offers cannot bypass verification', () => {
  const TSEQ = '00'.repeat(31) + '01';
  const USDX = '2a515539da5e6a60caa7766ecd65bac0c10d15717ddd2088844ba58f4d04b9de';
  const txDecoy = 'aa'.repeat(32);
  const txRealSecond = 'bb'.repeat(32);
  const txThird = 'cc'.repeat(32);

  // Direct lotFitAtoms checks:
  assert.equal(lotFitAtoms(1000n, 1000n, 10n), 0n);     // want < min_lot -> 0n
  assert.equal(lotFitAtoms(16n, 8n, 10n), 8n);          // 0 < 16 - 10 < 8 -> clamps to 16 - 8 = 8n
  assert.equal(lotFitAtoms(15n, 8n, 10n), 0n);          // 15 - 8 = 7 < 8 -> 0n
  assert.equal(lotFitAtoms(10n, 8n, 10n), 10n);         // exact full take leaves 0 -> 10n

  // 1. Decoy high-`min_lot` covenant offer (0.18) + `resting_leaf` offer (0.19) sitting ahead of
  //    a second real covenant offer (0.20) for a 10 tSEQ buy:
  const decoyHighMinLotAsk = {
    offer_id: 'decoy-high-min-lot-0.18',
    offer_asset: TSEQ,
    want_asset: USDX,
    offer_amount: String(1000n * 100_000_000n),
    covenant: {
      covenant_txid: txDecoy,
      covenant_vout: 0,
      rate_num: '18',
      rate_den: '100',
      min_lot: String(1000n * 100_000_000n),
    },
  };
  const restingLeafAsk = {
    offer_id: 'resting-leaf-0.19',
    offer_asset: TSEQ,
    want_asset: USDX,
    offer_amount: String(50n * 100_000_000n),
    resting_leaf: {
      rate_num: '19',
      rate_den: '100',
      value: String(50n * 100_000_000n),
      min_lot: '1',
      coin: 'dd'.repeat(32),
    },
  };
  const secondCovenantAsk = {
    offer_id: 'real-covenant-2-0.20',
    offer_asset: TSEQ,
    want_asset: USDX,
    offer_amount: String(50n * 100_000_000n),
    covenant: {
      covenant_txid: txRealSecond,
      covenant_vout: 0,
      rate_num: '20',
      rate_den: '100',
      min_lot: '1',
    },
  };
  const deeperUnmatchedAsk = {
    offer_id: 'deep-covenant-3-0.25',
    offer_asset: TSEQ,
    want_asset: USDX,
    offer_amount: String(50n * 100_000_000n),
    covenant: {
      covenant_txid: txThird,
      covenant_vout: 0,
      rate_num: '25',
      rate_den: '100',
      min_lot: '1',
    },
  };

  const selected = selectMatchedBookOffers(
    [deeperUnmatchedAsk, secondCovenantAsk, restingLeafAsk, decoyHighMinLotAsk],
    {
      params: {
        type: 'market',
        base: TSEQ,
        quote: USDX,
        side: 'buy',
        amount: String(10n * 100_000_000n),
      },
      basePrec: 8,
      quotePrec: 8,
      resting: true,
    },
  );

  // Decoy high-min_lot is skipped (0n), resting_leaf is included without exhausting remaining,
  // AND the second covenant offer is STILL included!
  assert.deepEqual(
    selected.map((o) => o.offer_id),
    ['resting-leaf-0.19', 'real-covenant-2-0.20'],
  );
  assert.deepEqual(extractCovenantTxids(selected), [txRealSecond]);

  // 2. Remainder-lot clamp (locked = 16, min_lot = 8, buy = 10 -> first takes 8, second takes 2):
  const clampFirst = {
    offer_id: 'clamp-first',
    offer_asset: TSEQ,
    want_asset: USDX,
    offer_amount: '16',
    covenant: { covenant_txid: txDecoy, covenant_vout: 0, rate_num: '20', rate_den: '100', min_lot: '8' },
  };
  const clampSecond = {
    offer_id: 'clamp-second',
    offer_asset: TSEQ,
    want_asset: USDX,
    offer_amount: '20',
    covenant: { covenant_txid: txRealSecond, covenant_vout: 0, rate_num: '21', rate_den: '100', min_lot: '1' },
  };
  const clamped = selectMatchedBookOffers([clampFirst, clampSecond], {
    params: { type: 'market', base: TSEQ, quote: USDX, side: 'buy', amount: '10' },
    basePrec: 8,
    quotePrec: 8,
  });
  assert.deepEqual(clamped.map((o) => o.offer_id), ['clamp-first', 'clamp-second']);

  // 3. Pool high-min_lot decoy skipped and LN allow_partial / min_fill respected:
  const decoyPool = {
    offer_id: 'decoy-pool',
    offer_asset: TSEQ,
    want_asset: USDX,
    offer_amount: '1000',
    _active: '1000',
    pool: {
      base: displayHex(TSEQ),
      quote: displayHex(USDX),
      bid_num: '19',
      bid_den: '100',
      ask_num: '19',
      ask_den: '100',
      min_lot: '500',
      reserve_base: '1000',
      reserve_quote: '1000',
      maker_key: 'mk',
      base_txid: txDecoy,
      base_vout: 0,
      quote_txid: txThird,
      quote_vout: 1,
    },
  };
  const poolSelected = selectMatchedBookOffers([decoyPool, secondCovenantAsk], {
    params: { type: 'market', base: TSEQ, quote: USDX, side: 'buy', amount: '10' },
    basePrec: 8,
    quotePrec: 8,
    pools: true,
  });
  assert.deepEqual(poolSelected.map((o) => o.offer_id), ['real-covenant-2-0.20']);

  const lnNonPartialTooBig = {
    offer_id: 'ln-whole-only',
    pair: { base_asset: TSEQ, quote_asset: 'BTC' },
    trade_dir: 'TRADE_DIR_SELL',
    base_amount: '1000',
    offer_amount: '1000',
    want_amount: '50',
    allow_partial: false,
    lightning: { ln_direction: 2 },
  };
  const lnPartialFillable = {
    offer_id: 'ln-partial-ok',
    pair: { base_asset: TSEQ, quote_asset: 'BTC' },
    trade_dir: 'TRADE_DIR_SELL',
    base_amount: '1000',
    offer_amount: '1000',
    want_amount: '60',
    allow_partial: true,
    min_fill: '5',
    lightning: { ln_direction: 2 },
  };
  const lnSelected = selectMatchedBookOffers([lnNonPartialTooBig, lnPartialFillable], {
    params: { type: 'market', base: TSEQ, quote: 'BTC', side: 'buy', amount: '10' },
    basePrec: 8,
    quotePrec: 8,
  });
  assert.deepEqual(lnSelected.map((o) => o.offer_id), ['ln-partial-ok']);
});

test('anchor <= checkpoint (below_checkpoint_final), retryable ANCHOR_NOT_YET_VISIBLE, Sequentia-first fetch ordering, incremental Bitcoin header cache, & partial-fill remainder txids', async () => {
  clearBitcoinHeaderCache();

  const btc500 = mineBitcoinHeader({ timestamp: 1_720_000_000, merkleRoot: '60'.repeat(32) });
  const btc501 = mineBitcoinHeader({ prevBlockHash: btc500.blockHash, timestamp: 1_720_000_600, merkleRoot: '61'.repeat(32) });
  const btc502 = mineBitcoinHeader({ prevBlockHash: btc501.blockHash, timestamp: 1_720_001_200, merkleRoot: '62'.repeat(32) });
  const btc503 = mineBitcoinHeader({ prevBlockHash: btc502.blockHash, timestamp: 1_720_001_800, merkleRoot: '63'.repeat(32) });

  const checkpoint = { height: 501, hash: btc501.blockHash };
  const verifiedChain = verifyBitcoinHeaderChain({
    checkpoint,
    headers: [btc501.rawHex, btc502.rawHex],
    powLimit: BITCOIN_POW_LIMIT_REGTEST,
  });

  // 1. Anchor strictly below checkpoint (`500 < 501`) is accepted as `below_checkpoint_final`:
  const oldRestedRaw = buildSequentiaHeader({ height: 4_000, anchorHeight: 500, anchorHash: btc500.blockHash });
  const oldRestedHdr = parseSequentiaHeader(oldRestedRaw.rawHex, { expectedHash: oldRestedRaw.expectedHash });
  const belowVerdict = assertSequentiaAnchorSupremacy(oldRestedHdr, verifiedChain);
  assert.equal(belowVerdict.valid, true);
  assert.equal(belowVerdict.status, 'below_checkpoint_final');
  assert.equal(belowVerdict.anchorDepth, 3); // 502 - 500 + 1

  // Anchor at exact checkpoint height (`501 === 501`) with matching hash is accepted as `below_checkpoint_final`,
  // while a mismatched hash at `501` is STILL rejected as `ANCHOR_UNDONE`:
  const atCpGoodRaw = buildSequentiaHeader({ height: 4_100, anchorHeight: 501, anchorHash: btc501.blockHash });
  const atCpGoodHdr = parseSequentiaHeader(atCpGoodRaw.rawHex, { expectedHash: atCpGoodRaw.expectedHash });
  const atCpVerdict = assertSequentiaAnchorSupremacy(atCpGoodHdr, verifiedChain);
  assert.equal(atCpVerdict.valid, true);
  assert.equal(atCpVerdict.status, 'below_checkpoint_final');

  const atCpOrphanRaw = buildSequentiaHeader({ height: 4_101, anchorHeight: 501, anchorHash: 'ee'.repeat(32) });
  const atCpOrphanHdr = parseSequentiaHeader(atCpOrphanRaw.rawHex, { expectedHash: atCpOrphanRaw.expectedHash });
  assert.throws(
    () => assertSequentiaAnchorSupremacy(atCpOrphanHdr, verifiedChain),
    (err) => err instanceof VerificationError && err.code === 'ANCHOR_UNDONE' && err.retryable === false,
  );

  // 2. Anchor above verified Bitcoin tip (`503 > 502`) returns retryable `ANCHOR_NOT_YET_VISIBLE` (NOT `ANCHOR_UNDONE`):
  const aheadRaw = buildSequentiaHeader({ height: 9_999, anchorHeight: 503, anchorHash: btc503.blockHash });
  const aheadHdr = parseSequentiaHeader(aheadRaw.rawHex, { expectedHash: aheadRaw.expectedHash });
  const aheadVerdict = verifySequentiaAnchorSupremacy(aheadHdr, verifiedChain);
  assert.equal(aheadVerdict.valid, false);
  assert.equal(aheadVerdict.retryable, true);
  assert.equal(aheadVerdict.reason, 'ANCHOR_NOT_YET_VISIBLE');
  assert.equal(aheadVerdict.status, 'pending_visibility');

  assert.throws(
    () => assertSequentiaAnchorSupremacy(aheadHdr, verifiedChain),
    (err) => err instanceof VerificationError
      && err.code === 'ANCHOR_NOT_YET_VISIBLE'
      && err.retryable === true
      && err.status === 'pending_visibility',
  );

  // 3. Partial-fill remainder txids extracted alongside funding txid (and malformed remainders fail closed):
  const fundTx = BTC_BLOCK_100000_TXIDS[1];
  const remTx = BTC_BLOCK_100000_TXIDS[2];
  assert.deepEqual(
    extractCovenantTxids({
      covenant: { covenant_txid: fundTx },
      remainder_txid: remTx,
      remainders: new Map([[`${remTx}:1`, 40n]]),
    }),
    [fundTx, remTx],
  );
  assert.deepEqual(
    extractCovenantTxids({
      raw: {
        covenant: { covenant_txid: fundTx },
        remainders: [{ remainder_txid: remTx }],
      },
    }),
    [fundTx, remTx],
  );
  assert.throws(
    () => extractCovenantTxids({
      covenant: { covenant_txid: fundTx },
      remainder_txid: 'not-a-valid-txid',
    }),
    (err) => err instanceof VerificationError && err.code === 'OFFER_TXID_INVALID',
  );

  // 4. Sequentia-first fetch ordering & incremental Bitcoin header chain cache across swaps:
  const proofFund = buildMerkleTreeAndProof(BTC_BLOCK_100000_TXIDS, 1);
  const proofRem = buildMerkleTreeAndProof(BTC_BLOCK_100000_TXIDS, 2);
  const seqBlk = buildSequentiaHeader({
    height: 12_000,
    merkleRoot: BTC_BLOCK_100000_MERKLE_ROOT,
    anchorHeight: 500, // buried below checkpoint 501!
    anchorHash: btc500.blockHash,
  });

  const seqPeers = ['https://s1.cache.test/api', 'https://s2.cache.test/api', 'https://s3.cache.test/api'];
  const btcPeers = ['https://b1.cache.test/api', 'https://b2.cache.test/api'];
  const btcChain = [btc500, btc501, btc502, btc503];
  let liveBtcTip = 502;
  let log = [];

  const fetchFn = async (url) => {
    log.push(url);
    if (seqPeers.some((p) => url.startsWith(p))) {
      for (const [txid, proof] of [[fundTx, proofFund], [remTx, proofRem]]) {
        if (url.endsWith(`/tx/${txid}/status`)) {
          return { ok: true, status: 200, async json() { return { confirmed: true, block_height: 12_000, block_hash: seqBlk.expectedHash }; } };
        }
        if (url.endsWith(`/tx/${txid}/merkle-proof`)) {
          return { ok: true, status: 200, async json() { return { block_height: 12_000, merkle: proof.merkle, pos: proof.pos }; } };
        }
      }
      if (url.endsWith(`/block/${seqBlk.expectedHash}/header`)) {
        return { ok: true, status: 200, async text() { return seqBlk.rawHex; } };
      }
    }
    if (btcPeers.some((p) => url.startsWith(p))) {
      if (url.endsWith('/blocks/tip/height')) {
        return { ok: true, status: 200, async text() { return String(liveBtcTip); } };
      }
      for (let i = 0; i < btcChain.length; i++) {
        const h = 500 + i;
        if (url.endsWith(`/block-height/${h}`)) {
          return { ok: true, status: 200, async text() { return btcChain[i].blockHash; } };
        }
        if (url.endsWith(`/block/${btcChain[i].blockHash}/header`)) {
          return { ok: true, status: 200, async text() { return btcChain[i].rawHex; } };
        }
      }
    }
    return { ok: false, status: 404 };
  };

  const ep = {
    sequentiaEsplora: seqPeers,
    bitcoinEsplora: btcPeers,
    bitcoinCheckpoint: checkpoint, // 501
    isTestnet: false,
    requireFullQuorum: true,
  };

  // Swap 1 (Bitcoin tip = 502):
  const swap1 = await verifyPreSwapQuorum({
    offers: [{ covenant: { covenant_txid: fundTx }, remainder_txid: remTx }],
    endpoints: ep,
    powLimit: BITCOIN_POW_LIMIT_REGTEST,
    fetchFn,
  });
  assert.equal(swap1.transactions.length, 2);
  assert.equal(swap1.transactions[0].anchorVerdict.status, 'below_checkpoint_final');

  // Verify Sequentia state was fetched BEFORE the very first Bitcoin request:
  const firstBtcIdx = log.findIndex((u) => btcPeers.some((p) => u.startsWith(p)));
  const lastSeqIdx = log.reduce((acc, u, idx) => (seqPeers.some((p) => u.startsWith(p)) ? idx : acc), -1);
  assert.ok(firstBtcIdx > lastSeqIdx, `Expected all Sequentia calls (last=${lastSeqIdx}) before first Bitcoin call (${firstBtcIdx})`);

  // Verify verifyOfferOnChain ALSO fetches Sequentia state before Bitcoin:
  log = [];
  const singleOfferRes = await verifyOfferOnChain(
    { covenant: { covenant_txid: fundTx } },
    { endpoints: ep, powLimit: BITCOIN_POW_LIMIT_REGTEST, fetchFn },
  );
  assert.equal(singleOfferRes.anchorVerdict.status, 'below_checkpoint_final');
  const firstBtcOfferIdx = log.findIndex((u) => btcPeers.some((p) => u.startsWith(p)));
  const lastSeqOfferIdx = log.reduce((acc, u, idx) => (seqPeers.some((p) => u.startsWith(p)) ? idx : acc), -1);
  assert.ok(firstBtcOfferIdx > lastSeqOfferIdx);
  // Swap 1 cached headers 501..502, so verifyOfferOnChain at tip 502 fetched ZERO Bitcoin raw headers!
  assert.equal(log.filter((u) => btcPeers.some((p) => u.startsWith(p)) && u.endsWith('/header')).length, 0);

  // Swap 2 (Bitcoin tip advances to 503): incremental cache fetches ONLY block 503's header (1 header per peer = 2),
  // never re-fetching headers 501 or 502!
  log = [];
  liveBtcTip = 503;
  const swap2 = await verifyBitcoinChainAcrossPeers({
    checkpoint,
    bitcoinEndpoints: btcPeers,
    powLimit: BITCOIN_POW_LIMIT_REGTEST,
    fetchFn,
  });
  assert.equal(swap2.value.tipHeight, 503);
  const btcHeaderUrls = log.filter((u) => u.endsWith('/header'));
  assert.equal(btcHeaderUrls.length, 2); // 1 new header (503) * 2 peers
  assert.ok(btcHeaderUrls.every((u) => u.includes(btc503.blockHash)));
});

test('Testnet4 BIP 94 retarget handling: 600s epoch-boundary timestamp floor & mid-epoch min-diff checkpoint crossing 2016 boundary', () => {
  const regtestMinBits = targetToCompactBits(BITCOIN_POW_LIMIT_REGTEST); // 0x207fffff
  // Hard epoch difficulty > 4x harder than powLimit (0x1f00ffff vs 0x207fffff is >32,000x harder!):
  const hardEpochBits = 0x1f01ffff;

  // Checkpoint at mid-epoch height 2015 happens to be a 20-minute min-difficulty block (`regtestMinBits`),
  // so the ending epoch's true first-block `epochBits` was unobserved:
  const h2015MinDiff = mineBitcoinHeader({
    timestamp: 1_730_000_000,
    bits: regtestMinBits,
    powLimit: BITCOIN_POW_LIMIT_REGTEST,
  });

  // 1. BIP 94 600-second epoch-boundary timestamp floor (`header.time >= prevEntry.time - 600` at height % 2016 === 0):
  const h2016TimeWarp = mineBitcoinHeader({
    prevBlockHash: h2015MinDiff.blockHash,
    timestamp: 1_730_000_000 - 601, // violates BIP 94 (< prev - 600)!
    bits: hardEpochBits,
    powLimit: BITCOIN_POW_LIMIT_REGTEST,
  });
  assert.throws(
    () => verifyBitcoinHeaderChain({
      checkpoint: { height: 2015, hash: h2015MinDiff.blockHash },
      headers: [h2015MinDiff.rawHex, h2016TimeWarp.rawHex],
      powLimit: BITCOIN_POW_LIMIT_REGTEST,
      isTestnet: true,
    }),
    (err) => err instanceof VerificationError && err.code === 'BITCOIN_TIMESTAMP_INVALID',
  );

  // 2. Exact -600s boundary is allowed by BIP 94, AND `baseBits` stays `null` (does NOT clamp against
  //    `h2015MinDiff.bits === powLimitBits`), then records `epochBits = h2016Valid.bits` for the new epoch:
  const h2016Valid = mineBitcoinHeader({
    prevBlockHash: h2015MinDiff.blockHash,
    timestamp: 1_730_000_000 - 600,
    bits: hardEpochBits,
    powLimit: BITCOIN_POW_LIMIT_REGTEST,
  });
  const h2017MatchingNewEpoch = mineBitcoinHeader({
    prevBlockHash: h2016Valid.blockHash,
    timestamp: 1_730_000_000, // +600s <= 1200s -> must use new epoch's `hardEpochBits`
    bits: hardEpochBits,
    powLimit: BITCOIN_POW_LIMIT_REGTEST,
  });
  const h2017WrongBits = mineBitcoinHeader({
    prevBlockHash: h2016Valid.blockHash,
    timestamp: 1_730_000_000,
    bits: 0x1f0fffff, // wrong intra-epoch difficulty!
    powLimit: BITCOIN_POW_LIMIT_REGTEST,
  });

  const crossed = verifyBitcoinHeaderChain({
    checkpoint: { height: 2015, hash: h2015MinDiff.blockHash },
    headers: [h2015MinDiff.rawHex, h2016Valid.rawHex, h2017MatchingNewEpoch.rawHex],
    powLimit: BITCOIN_POW_LIMIT_REGTEST,
    isTestnet: true,
  });
  assert.equal(crossed.tipHeight, 2017);

  // Block 2017 with <= 20m gap that deviates from block 2016's newly established `epochBits` is rejected:
  assert.throws(
    () => verifyBitcoinHeaderChain({
      checkpoint: { height: 2015, hash: h2015MinDiff.blockHash },
      headers: [h2015MinDiff.rawHex, h2016Valid.rawHex, h2017WrongBits.rawHex],
      powLimit: BITCOIN_POW_LIMIT_REGTEST,
      isTestnet: true,
    }),
    (err) => err instanceof VerificationError && err.code === 'BITCOIN_DIFFICULTY_INVALID',
  );
});
