// A funding transaction with the SEQDEX1 disclosure of an order in it, alone in its block but for the
// coinbase, and what an Esplora answers about it. The unit tests read it too.
import {
  TEMPLATE_ORDER, buildDisclosureTapscript, bytesToHex, canonicalCmr, deriveCovenantOutput, hexToBytes, reverseBytes, sha256, sha256d,
} from '../../shared/light-verify.js';

const cat = (...parts) => Uint8Array.from(parts.flatMap((p) => [...(typeof p === 'number' ? [p] : p)]));
const fill = (byte, n = 32) => new Uint8Array(n).fill(byte);
const number = (bytes, v, little) => {
  const b = new Uint8Array(bytes), view = new DataView(b.buffer);
  if (bytes === 8) view.setBigUint64(0, BigInt(v), little); else view.setUint32(0, v, little);
  return b;
};
const be8 = (v) => number(8, v, false), le4 = (v) => number(4, v, true);
const sized = (b) => cat(b.length < 0xfd ? b.length : [0xfd, b.length & 0xff, b.length >> 8], b);
const shown = (hash) => bytesToHex(reverseBytes(hash));

export const DRIP = bytesToHex(cat(0x51, 32, fill(0xdd)));
const PAYOUT = cat(0x00, 20, fill(0xab, 20));
// The x-only key of the generator point, a valid one for any signer.
const SIGNER = '79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';

// over: { assetA, assetB (internal byte order), minLot, feeBps, value, script, witness }, each in place of
// what the order would have.
export function fundingTx(over = {}) {
  const { assetA = fill(1), assetB = fill(2), minLot = 2000, feeBps = 5, value = 500000 } = over;
  const tapData = cat(assetA, assetB, be8(3), be8(2), be8(minLot), sha256(PAYOUT), number(4, 1200, false), fill(7), be8(feeBps), sha256(hexToBytes(DRIP)));
  const terms = { vout: 0, pairVout: 255, template: TEMPLATE_ORDER, tapData, makerPayoutSpk: PAYOUT, optionalKey: null };
  const tapscript = buildDisclosureTapscript(terms, SIGNER);
  const script = over.script ?? deriveCovenantOutput(canonicalCmr(TEMPLATE_ORDER), tapData).scriptPubKey;
  const witness = over.witness ?? [fill(9, 64), tapscript, cat(0xc4, fill(5))];
  const output = (asset, atoms, spk) => cat(1, asset, 1, be8(atoms), 0, sized(spk));
  const body = cat(1, fill(0x33), le4(0), 0, le4(0xffffffff), 2, output(assetA, value, script), output(assetB, 10, PAYOUT), le4(0));
  // For the input: two issuance proofs, the stack, the peg-in stack. For each output: two proofs.
  const witnesses = cat(0, 0, witness.length, ...witness.map(sized), 0, 0, 0, 0, 0);
  const txid = sha256d(cat(le4(2), 0, body)), coinbase = fill(0x44);
  const merkleRoot = sha256d(cat(coinbase, txid));
  const anchor = { height: 143437, hash: '00000000' + '5c'.repeat(28) };
  const preimage = cat(le4(0x20000000), fill(0x11), merkleRoot, le4(1735000000), le4(12345), le4(anchor.height), reverseBytes(hexToBytes(anchor.hash)), 1, 0x51);
  const blockHash = shown(sha256d(preimage));
  return {
    txid: shown(txid), hex: bytesToHex(cat(le4(2), 1, body, witnesses)), terms, tapscript: bytesToHex(tapscript), height: 12345, anchor,
    // What an Esplora answers, by path under its base.
    answers: {
      [`/tx/${shown(txid)}/hex`]: bytesToHex(cat(le4(2), 1, body, witnesses)),
      [`/tx/${shown(txid)}/status`]: { confirmed: true, block_hash: blockHash, block_height: 12345 },
      [`/tx/${shown(txid)}/merkle-proof`]: { block_height: 12345, merkle: [shown(coinbase)], pos: 1 },
      [`/block/${blockHash}/header`]: bytesToHex(cat(preimage, sized(fill(0xaa, 96)))),
    },
  };
}
