// What the verification panel of the developer rooms checks of a funded offer, in the order of the
// pipeline of shared/seqdex1-verify.js. Each check is a row of its own, so that one refusal does not hide
// what the others say: { key, label, state, code, detail }, `state` being 'pass', 'fail' or 'skip'.
// A check that did not run is 'skip' and says why. It is never counted as passed.
import {
  SEQDEX1_MAGIC, TEMPLATE_ORDER, TEMPLATE_POOL, TEMPLATE_ROUND_ORDER, VerificationError,
  bytesEqual, bytesToHex, checkMinimumLot, hexToBytes, isHashHex, parseDisclosurePayload, parseDisclosureTapscript, parseDisclosureWitness,
  readDisclosure, readTransaction, reverseBytes, sha256, validateDisclosure, verifyFundingOutput, verifyMakerPayout, verifyPeerQuorum,
} from './light-verify.js';
import { resolveQuorumPolicy, verifyOfferOnChain } from './book.js';
import { resolveEndpoints, withTimeoutSignal } from './endpoints.js';

const LABELS = {
  inclusion: 'In a block', finality: 'Finality certificate', transaction: 'Funding transaction',
  disclosure: 'SEQDEX1 disclosure', covenant: 'Covenant output', payout: 'Payout script', policy: 'Terms and fee', completion: 'Unspent, and peers ready',
};
const TEMPLATE_NAMES = { [TEMPLATE_ORDER]: 'order', [TEMPLATE_POOL]: 'pool', [TEMPLATE_ROUND_ORDER]: 'round order' };
// The hex of the largest transaction a block can hold, with room for a line's end.
const MAX_TX_HEX = 8_000_002;
// How many of the inputs that claim one output are named.
const CLAIMS_NAMED = 4;
const MAGIC_HEX = bytesToHex(new TextEncoder().encode(SEQDEX1_MAGIC));

const row = (key, state, detail, code = null) => Object.freeze({ key, label: LABELS[key], state, code, detail });
const failed = (key, e) => row(key, 'fail', e.message, e instanceof VerificationError ? e.code : null);
// Runs one check: `run` returns the words of a pass.
function check(key, run) {
  try { return row(key, 'pass', run()); } catch (e) { return failed(key, e); }
}
export const countRows = (rows) => rows.reduce((n, r) => ({ ...n, [r.state]: n[r.state] + 1 }), { pass: 0, fail: 0, skip: 0 });

const display = (hash) => bytesToHex(reverseBytes(hash));
function wordsOf(d, t) {
  const outputs = d.template === TEMPLATE_POOL ? `outputs ${d.vout} and ${d.pairVout}` : `output ${d.vout}`;
  return `${TEMPLATE_NAMES[d.template]}, ${outputs}; ${display(t.assetA)} for ${display(t.assetB)} at ${t.rateNum}/${t.rateDen}, ${t.feeBps} bps`;
}

const needs = (keys, why) => keys.map((key) => row(key, 'skip', why));
const JUDGED = ['covenant', 'payout', 'policy'];   // the checks that need a disclosure

// Whether the outputs are the covenant. A pool sells from one coin and buys from the other, so each way
// is checked by itself: one that has run dry does not speak for the other, and is named beside it.
function checkCovenant(d, terms, outputs) {
  const works = 'The outputs are those of the published template with these terms';
  if (d.template !== TEMPLATE_POOL) { verifyFundingOutput({ terms: d }, outputs); return works + '.'; }
  const way = (poolBuy) => { try { verifyFundingOutput({ terms: d, poolBuy }, outputs); return null; } catch (e) { return e; } };
  const sells = way(false), buys = terms.bidNum > 0n ? way(true) : null;
  const say = (what, e) => (e ? `It cannot ${what} (${e.code}: ${e.message}).` : `It can ${what}.`);
  const both = `${say('sell', sells)} ${terms.bidNum > 0n ? say('buy', buys) : 'It has no bid.'}`;
  if (sells && (buys || terms.bidNum === 0n)) throw new VerificationError(sells.code, both);
  return `${works}. ${both}`;
}

// The rows a disclosure gives by itself and, with the `outputs` of its transaction, against them.
// `dripScript` is the script fees have to pay, which nothing on a relay can be trusted to name.
export function diagnoseDisclosure(disclosure, { outputs = null, dripScript = null } = {}) {
  let d, terms;
  try { ({ disclosure: d, terms } = readDisclosure(disclosure)); } catch (e) { return [failed('disclosure', e), ...needs(JUDGED, 'Needs the disclosure.')]; }
  const pool = d.template === TEMPLATE_POOL;
  const rows = [row('disclosure', 'pass', wordsOf(d, terms))];
  // The minimum lot is a matter of the terms alone: too small a one fails with no transaction to see.
  const covenant = check('covenant', () => { checkMinimumLot(terms); return outputs ? checkCovenant(d, terms, outputs) : ''; });
  rows.push(outputs || covenant.state === 'fail' ? covenant : row('covenant', 'skip', 'Needs the funding transaction.'));
  rows.push(pool ? row('payout', 'skip', 'A pool has none: it pays into its own coins.') : check('payout', () => {
    if (!bytesEqual(terms.makerHash, sha256(d.makerPayoutSpk))) {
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

// Every disclosure among a transaction's witnesses, as { input, disclosure, error }. An input whose
// script carries the SEQDEX1 mark and does not read has no disclosure, and its error says why; each of
// those that claim one output has the error of that. With no mark anywhere it throws.
export function disclosuresOf(witnesses) {
  const found = [], claims = new Map();
  witnesses.forEach((stack, input) => {
    try { found.push({ input, disclosure: parseDisclosureWitness(stack).disclosure, error: null }); } catch (error) {
      if (stack.some((item) => bytesToHex(item).includes(MAGIC_HEX))) found.push({ input, disclosure: null, error });
    }
  });
  if (!found.length) throw new VerificationError('SEQDEX1_ABSENT', 'No input of this transaction carries a disclosure');
  for (const f of found) {
    if (!f.disclosure) continue;
    const { template, vout, pairVout } = f.disclosure;
    for (const out of template === TEMPLATE_POOL ? [vout, pairVout] : [vout]) {
      if (claims.has(out)) claims.get(out).push(f); else claims.set(out, [f]);
    }
  }
  for (const [out, by] of claims) {
    if (by.length < 2) continue;
    const named = by.slice(0, CLAIMS_NAMED).map((f) => f.input).join(' and '), more = by.length - CLAIMS_NAMED;
    const error = new VerificationError('SEQDEX1_DUPLICATE_OUTPUT', `Output ${out} is claimed by inputs ${named}${more > 0 ? ` and ${more} more` : ''}`);
    for (const f of by) f.error ||= error;
  }
  return found;
}

const NOT_RUN = [
  row('finality', 'skip', 'Needs the committee and a BLS12-381 verifier, which this page does not have.'),
  row('completion', 'skip', 'Checked for a swap, when its peers answer.'),
];

const TOO_LONG = 'The answer is longer than any transaction.';
// The body of a response, given up as soon as it is longer than `max`, whatever length it announced.
async function readCapped(r, max) {
  if (Number(r.headers?.get?.('content-length')) > max) { await r.body?.cancel(); throw new Error(TOO_LONG); }
  if (!r.body?.getReader) {
    const text = await r.text();
    if (text.length > max) throw new Error(TOO_LONG);
    return text;
  }
  const reader = r.body.getReader(), decoder = new TextDecoder();
  let text = '', length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    length += value.length;
    if (length > max) { await reader.cancel(); throw new Error(TOO_LONG); }
    text += decoder.decode(value, { stream: true });
  }
}
async function readHex(url, fetchFn, timeoutMs) {
  const r = await fetchFn(url, withTimeoutSignal({ cache: 'no-store' }, timeoutMs));
  // A peer that does not know the transaction contradicts one that does.
  if (r.status === 404) throw Object.assign(new Error('The transaction was not found (HTTP 404)'), { isStateDisagreement: true });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const text = (await readCapped(r, MAX_TX_HEX)).trim();
  if (!/^[0-9a-f]+$/i.test(text) || text.length % 2) throw new Error('The answer is not a transaction.');
  return text.toLowerCase();
}

// The transaction of an id, in the same bytes from every peer, by the quorum its block is held to.
async function fundingTransaction(id, { endpoints, fetchFn, timeoutMs }) {
  const policy = resolveQuorumPolicy(endpoints);
  const { value: hex } = await verifyPeerQuorum(endpoints.sequentiaEsplora, (base) => readHex(`${base}/tx/${id}/hex`, fetchFn, timeoutMs), {
    minQuorum: policy.minSequentiaPeers, localOverride: policy.localSeq, label: 'Sequentia Esplora', digestOf: (v) => v,
  });
  const tx = readTransaction(hex);
  if (display(tx.txid) !== id) throw new VerificationError('OFFER_TXID_INVALID', 'The transaction given has another id');
  // One of 64 bytes can pass for an inner node of the Merkle tree.
  if (tx.strippedTx.length === 64) throw new VerificationError('OFFER_TXID_INVALID', 'A transaction of 64 bytes proves nothing');
  return tx;
}

// What was read from a witness counts as passed only in a transaction that is in a block: until then
// nobody has checked the witness against the coin it spends. A failure stays one.
const unproven = (r) => (r.state !== 'pass' ? r : row(r.key, 'skip', `Not counted, as its transaction is not shown to be in a block. ${r.detail}`));

// Checks a funding transaction by its id. Its block comes from the configured Sequentia peers (and the
// Bitcoin ones, where a checkpoint is set). The id commits to the outputs but not to the witnesses, so
// what a disclosure says rests on every peer giving the same bytes.
export async function diagnoseFunding(txid, { endpoints = resolveEndpoints(), fetchFn = globalThis.fetch, dripScript = null, timeoutMs } = {}) {
  if (!isHashHex(txid)) throw new VerificationError('INVALID_HEX', 'Valid 64-character hex txid is required');
  const id = txid.toLowerCase();
  const [[inclusion, place], raw] = await Promise.all([
    verifyOfferOnChain({ txid: id }, { endpoints, fetchFn, timeoutMs }).then((v) => {
      const h = v.sequentiaHeader, n = v.sequentiaPeersChecked;
      const anchor = v.anchorVerdict ? `its Bitcoin anchor ${h.anchor.height} is on the best chain` : `its Bitcoin anchor ${h.anchor.height} was not checked, with no checkpoint set`;
      return [row('inclusion', 'pass', `Block ${h.height}, from ${n} ${n === 1 ? 'peer' : 'independent peers'}; ${anchor}.`), v.merkle.pos];
    }, (e) => [failed('inclusion', e), null]),
    fundingTransaction(id, { endpoints, fetchFn, timeoutMs }).catch((e) => e),
  ]);
  const rows = [inclusion, NOT_RUN[0]], all = ['disclosure', ...JUDGED];
  if (raw instanceof Error) return [...rows, failed('transaction', raw), ...needs(all, 'Needs the funding transaction.'), NOT_RUN[1]];
  rows.push(row('transaction', 'pass', `${raw.inputCount} ${raw.inputCount === 1 ? 'input' : 'inputs'}, ${raw.outputs.length} ${raw.outputs.length === 1 ? 'output' : 'outputs'}; its bytes hash to its id.`));
  const refuse = (e) => [failed('disclosure', e), ...needs(JUDGED, 'Needs the disclosure.')];
  const judged = [];
  try {
    // It spends no coin, so nothing ever checked what its witness says.
    if (place === 0) throw new VerificationError('TX_FUNDING', 'A coinbase cannot carry a disclosure');
    const found = disclosuresOf(raw.witnesses);
    for (const { input, disclosure, error } of found) {
      const several = (r) => (found.length > 1 ? row(r.key, r.state, `Input ${input}: ${r.detail}`, r.code) : r);
      judged.push(...(error ? refuse(error) : diagnoseDisclosure(disclosure, { outputs: raw.outputs, dripScript })).map(several));
    }
  } catch (e) { judged.push(...refuse(e)); }
  return [...rows, ...(place === null ? judged.map(unproven) : judged), NOT_RUN[1]];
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
  } catch (e) { return [...off, failed('disclosure', e), ...needs(JUDGED, 'Needs the disclosure.'), NOT_RUN[1]]; }
}
