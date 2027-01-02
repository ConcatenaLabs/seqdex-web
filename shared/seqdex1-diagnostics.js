// What the verification panel of the developer rooms checks of a funded offer, in the order of the
// pipeline of shared/seqdex1-verify.js. Each check is a row of its own, so that one refusal does not hide
// what the others say: { key, label, state, code, detail }, `state` being 'pass', 'fail' or 'skip'.
// A check that did not run is 'skip' and says why. It is never counted as passed.
import {
  SEQDEX1_MAGIC, TEMPLATE_ORDER, TEMPLATE_POOL, TEMPLATE_ROUND_ORDER, VerificationError,
  bytesEqual, bytesToHex, decodeTapData, hexToBytes, isHashHex, parseDisclosurePayload, parseDisclosureTapscript,
  parseDisclosureWitness, readTransaction, reverseBytes, sha256, validateDisclosure, verifyFundingOutput, verifyMakerPayout,
} from './light-verify.js';
import { verifyOfferOnChain } from './book.js';
import { resolveEndpoints, withTimeoutSignal } from './endpoints.js';

const LABELS = {
  inclusion: 'In a block', finality: 'Finality certificate', transaction: 'Funding transaction',
  disclosure: 'SEQDEX1 disclosure', covenant: 'Covenant output', payout: 'Payout script', policy: 'Terms and fee', completion: 'Unspent, and peers ready',
};
const TEMPLATE_NAMES = { [TEMPLATE_ORDER]: 'order', [TEMPLATE_POOL]: 'pool', [TEMPLATE_ROUND_ORDER]: 'round order' };
const MAGIC_HEX = bytesToHex(new TextEncoder().encode(SEQDEX1_MAGIC));

const row = (key, state, detail, code = null) => Object.freeze({ key, label: LABELS[key], state, code, detail });
const failed = (key, e) => row(key, 'fail', e.message, e instanceof VerificationError ? e.code : null);
// Runs one check: `run` returns the words of a pass.
function check(key, run) {
  try { return row(key, 'pass', run()); } catch (e) { return failed(key, e); }
}
export const countRows = (rows) => rows.reduce((n, r) => ({ ...n, [r.state]: n[r.state] + 1 }), { pass: 0, fail: 0, skip: 0 });

const display = (hash) => bytesToHex(reverseBytes(hash));
function wordsOf(d) {
  const t = decodeTapData(d.template, d.tapData);
  const outputs = d.template === TEMPLATE_POOL ? `outputs ${d.vout} and ${d.pairVout}` : `output ${d.vout}`;
  return `${TEMPLATE_NAMES[d.template]}, ${outputs}; ${display(t.assetA)} for ${display(t.assetB)} at ${t.rateNum}/${t.rateDen}, ${t.feeBps} bps`;
}

// The rows a disclosure gives by itself and, with the `outputs` of its transaction, against them.
// `dripScript` is the script fees have to pay, which nothing on a relay can be trusted to name.
export function diagnoseDisclosure(d, { outputs = null, dripScript = null } = {}) {
  const pool = d.template === TEMPLATE_POOL;
  const rows = [row('disclosure', 'pass', wordsOf(d))];
  rows.push(!outputs ? row('covenant', 'skip', 'Needs the funding transaction.') : check('covenant', () => {
    try { verifyFundingOutput({ terms: d }, outputs); } catch (e) {
      // A pool with nothing left to sell may still buy.
      if (!pool || e.code !== 'SEQDEX1_POOL_DEPTH') throw e;
      verifyFundingOutput({ terms: d, poolBuy: true }, outputs);
    }
    return 'The outputs are those of the published template with these terms.';
  }));
  rows.push(pool ? row('payout', 'skip', 'A pool has none: it pays into its own coins.') : check('payout', () => {
    if (!bytesEqual(decodeTapData(d.template, d.tapData).makerHash, sha256(d.makerPayoutSpk))) {
      throw new VerificationError('SEQDEX1_MAKER_HASH', 'Payout script is not the preimage of MAKER');
    }
    verifyMakerPayout(d.makerPayoutSpk, d.optionalKey);
    return 'One holder controls it.';
  }));
  rows.push(dripScript == null ? row('policy', 'skip', 'Needs the drip script that fees pay.') : check('policy', () => {
    validateDisclosure({ dripScript }, d);
    return 'The terms, the fee and the minimum lot are within the relay policy.';
  }));
  return rows;
}

// Every disclosure among a transaction's witnesses. Where there is none, it throws the reason the
// nearest one was refused for, if any script carries the SEQDEX1 mark.
export function disclosuresOf(witnesses) {
  const found = [];
  let refused = null;
  for (const stack of witnesses) {
    try { found.push(parseDisclosureWitness(stack).disclosure); } catch (e) {
      if (stack.some((item) => bytesToHex(item).includes(MAGIC_HEX))) refused = e;
    }
  }
  if (found.length) return found;
  throw refused || new VerificationError('SEQDEX1_ABSENT', 'No input of this transaction carries a disclosure');
}

const NOT_RUN = [
  row('finality', 'skip', 'Needs the committee and a BLS12-381 verifier, which this page does not have.'),
  row('completion', 'skip', 'Checked for a swap, when its peers answer.'),
];
const needs = (keys, why) => keys.map((key) => row(key, 'skip', why));

async function readHex(url, fetchFn, timeoutMs) {
  const r = await fetchFn(url, withTimeoutSignal({ cache: 'no-store' }, timeoutMs));
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const text = (await r.text()).trim();
  if (!/^(?:[0-9a-f]{2})+$/i.test(text)) throw new Error('The answer is not a transaction.');
  return text.toLowerCase();
}

// Checks a funding transaction by its id. Its block comes from the configured Sequentia peers (and the
// Bitcoin ones, where a checkpoint is set). The id commits to the outputs but not to the witnesses, so
// what a disclosure says rests on every peer giving the same bytes.
export async function diagnoseFunding(txid, { endpoints = resolveEndpoints(), fetchFn = globalThis.fetch, dripScript = null, timeoutMs } = {}) {
  if (!isHashHex(txid)) throw new VerificationError('INVALID_HEX', 'Valid 64-character hex txid is required');
  const id = txid.toLowerCase(), peers = endpoints.sequentiaEsplora || [];
  const [inclusion, raw] = await Promise.all([
    verifyOfferOnChain({ txid: id }, { endpoints, fetchFn, timeoutMs }).then((v) => {
      const h = v.sequentiaHeader, n = v.sequentiaPeersChecked;
      const anchor = v.anchorVerdict ? `its Bitcoin anchor ${h.anchor.height} is on the best chain` : `its Bitcoin anchor ${h.anchor.height} was not checked, with no checkpoint set`;
      return row('inclusion', 'pass', `Block ${h.height}, from ${n} ${n === 1 ? 'peer' : 'independent peers'}; ${anchor}.`);
    }, (e) => failed('inclusion', e)),
    Promise.all(peers.map((base) => readHex(`${base}/tx/${id}/hex`, fetchFn, timeoutMs))).then((all) => {
      if (!all.length) throw new Error('No Sequentia endpoint is configured.');
      if (all.some((hex) => hex !== all[0])) throw new VerificationError('PEER_DISAGREEMENT', 'The peers give different bytes for this transaction');
      const tx = readTransaction(all[0]);
      if (display(tx.txid) !== id) throw new VerificationError('OFFER_TXID_INVALID', 'The transaction given has another id');
      // One of 64 bytes can pass for an inner node of the Merkle tree.
      if (tx.strippedTx.length === 64) throw new VerificationError('OFFER_TXID_INVALID', 'A transaction of 64 bytes proves nothing');
      return tx;
    }).catch((e) => e),
  ]);
  const rows = [inclusion, NOT_RUN[0]], rest = ['disclosure', 'covenant', 'payout', 'policy'];
  if (raw instanceof Error) return [...rows, failed('transaction', raw), ...needs(rest, 'Needs the funding transaction.'), NOT_RUN[1]];
  rows.push(row('transaction', 'pass', `${raw.inputCount} ${raw.inputCount === 1 ? 'input' : 'inputs'}, ${raw.outputs.length} ${raw.outputs.length === 1 ? 'output' : 'outputs'}; its bytes hash to its id.`));
  try {
    for (const d of disclosuresOf(raw.witnesses)) rows.push(...diagnoseDisclosure(d, { outputs: raw.outputs, dripScript }));
  } catch (e) { rows.push(failed('disclosure', e), ...needs(rest.slice(1), 'Needs the disclosure.')); }
  return [...rows, NOT_RUN[1]];
}

// Checks what was typed: a transaction id, or a disclosure in hex, as its payload or its tapscript.
export async function diagnose(text, { dripScript = '', ...opts } = {}) {
  const hex = String(text || '').trim().toLowerCase(), drip = String(dripScript || '').trim();
  if (!hex || !/^(?:[0-9a-f]{2})+$/.test(hex)) throw new Error('Enter a transaction id or a disclosure in hex.');
  if (drip && !/^(?:[0-9a-f]{2})+$/i.test(drip)) throw new Error('The drip script is not hex.');
  const script = drip ? hexToBytes(drip) : null;
  if (hex.length === 64) return diagnoseFunding(hex, { ...opts, dripScript: script });
  const off = needs(['inclusion', 'finality', 'transaction'], 'Needs a transaction id.');
  try {
    const d = hex.startsWith(MAGIC_HEX) ? parseDisclosurePayload(hex) : parseDisclosureTapscript(hex).disclosure;
    return [...off, ...diagnoseDisclosure(d, { dripScript: script }), NOT_RUN[1]];
  } catch (e) { return [...off, failed('disclosure', e), ...needs(['covenant', 'payout', 'policy'], 'Needs the disclosure.'), NOT_RUN[1]]; }
}
