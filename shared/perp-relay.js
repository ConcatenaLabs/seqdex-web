// The live relay's side of the perpetuals, as seqobd serves it (daemon/internal/seqob/api/perp_relay.go
// of the seqdex repository):
//
//   GET  /seqob/v1/perp/makers               { makers: [{ Maker, SettleAsset, ReserveAtoms, Collateral, LiqBondAtoms,
//                                              FeeBPS, ExpiresAt, SeqNo, Signature }] }
//   GET  /seqob/v1/perp/markets/<id>/quotes  { market_id, quotes: [{ Maker, MarketID, PricedInBTC, Side, PriceE8, SizeAtoms,
//                                              MaxIMRBPS, StateSeqHint, SessionOpen, ExpiresAt, QuoteID, Signature }] }
//   POST /seqob/v1/perp/cross                { terms, adaptor_a, adaptor_b } -> { digest_a, digest_b, state }
//   GET  /seqob/v1/locks                     { locks: [{ Bitcoin: { TxID, Vout }, LockScript, Deadline, Maker, Signature }] }
//
// Keys, ids and scripts are lists of byte values, and amounts are bare numbers. A number past 2^53 has
// lost digits by the time it is read, so an entry with one in a field read here is left out, as is any
// other entry that does not read. Signatures are the relay's to check, and the wallet's before it signs
// anything: nothing here vouches for one.
import { mountUrls, relayGetJSON } from './book.js';
import { resolveEndpoints, withTimeoutSignal } from './endpoints.js';
import { bytesToHex } from './light-verify.js';
import { marketById, BTC_MARKET } from './perp-catalog.js';
import { MAX } from './perp-math.js';
import { displayHex } from './pool-room.js';

// ---- reading, shared with perp-feed.js ----
export function whole(v, { signed = false, min = null, max = null } = {}) {
  const ok = typeof v === 'string' ? (signed ? /^-?\d{1,40}$/ : /^\d{1,40}$/).test(v) : Number.isSafeInteger(v) && (signed || v >= 0);
  if (!ok) throw new Error('not a whole number');
  const n = BigInt(v);
  if (min != null && n < min) throw new Error('number too small');
  if (max != null && (n > max || n < -max)) throw new Error('number too large');
  return n;
}
export const priceOf = (v) => whole(v, { min: 1n, max: MAX });
export const sizeOf = (v) => whole(v, { min: 1n, max: MAX });
// Each entry that reads; the others are left out.
export const readEach = (items, read) => (Array.isArray(items) ? items : []).flatMap((x) => { try { return [read(x)]; } catch { return []; } });

function bytes(v, length) {
  if (!Array.isArray(v) || v.length !== length || !v.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) throw new Error(`not ${length} bytes`);
  return bytesToHex(Uint8Array.from(v));
}
function id32(v) {
  const hex = bytes(v, 32);
  if (/^0+$/.test(hex)) throw new Error('an empty id');
  return hex;
}
const listOf = (j, key) => { if (!j || !Array.isArray(j[key])) throw new Error(`no list of ${key}`); return j[key]; };
const small = (v, max, min = 0) => Number(whole(v, { min: BigInt(min), max: BigInt(max) }));
const flag = (v) => { if (typeof v !== 'boolean') throw new Error('not a flag'); return v; };
const nowSeconds = () => Math.floor(Date.now() / 1000);

// ---- the makers that open accounts ----
const COLLATERAL = ['USDC', 'USDT', 'SEQ', 'BTC'];   // by bit, the lowest first
export const parseMakers = (j) => readEach(listOf(j, 'makers'), (o) => ({
  maker: id32(o.Maker), settleAsset: displayHex(id32(o.SettleAsset)), reserve: whole(o.ReserveAtoms, { min: 1n }),
  collateral: ((mask) => COLLATERAL.filter((_, i) => mask & (1 << i)))(small(o.Collateral, 15, 1)),
  liquidationBond: whole(o.LiqBondAtoms), feeBps: small(o.FeeBPS, 10_000), expiresAt: small(o.ExpiresAt, Number.MAX_SAFE_INTEGER, 1),
}));

// ---- the quotes of one market ----
// Priced in 1/1e8 USD, or in satoshis where `pricedIn` is BTC.
export function parseQuotes(j, marketId) {
  const all = listOf(j, 'quotes');
  if (j.market_id !== marketId) throw new Error('quotes of another market');
  return readEach(all, (q) => {
    if (q.MarketID !== marketId || !marketById(marketId)) throw new Error('a quote of another market');
    const inBtc = flag(q.PricedInBTC);
    if (inBtc && marketId === BTC_MARKET) throw new Error('BTC has no pair against itself');
    return {
      id: id32(q.QuoteID), maker: id32(q.Maker), pricedIn: inBtc ? 'BTC' : 'USD', side: small(q.Side, 2, 1) === 1 ? 'bid' : 'ask',
      price: priceOf(q.PriceE8), size: sizeOf(q.SizeAtoms), maxImrBps: small(q.MaxIMRBPS, 10_000), sessionOpen: flag(q.SessionOpen),
      expiresAt: small(q.ExpiresAt, Number.MAX_SAFE_INTEGER, 1),
    };
  });
}
// The book of a market's live USD quotes, the best prices first: one level per price, holding what every
// maker quotes at it. A book in BTC is put together from two of these (impliedBtcBook, perp-math.js),
// so quotes given in BTC have no place in it.
export function bookOfQuotes(quotes, now = nowSeconds()) {
  const side = (which, up) => {
    const levels = new Map();
    for (const q of quotes) if (q.pricedIn === 'USD' && q.side === which && q.expiresAt > now) levels.set(q.price, (levels.get(q.price) || 0n) + q.size);
    return [...levels].map(([price, size]) => ({ price, size: size > MAX ? MAX : size })).sort((a, b) => ((a.price < b.price) === up ? -1 : 1));
  };
  const bids = side('bid', false), asks = side('ask', true);
  if (bids.length && asks.length && bids[0].price > asks[0].price) throw new Error('the book is crossed');
  return { bids, asks };
}

// ---- the Bitcoin coins set aside for a fill ----
export const parseLocks = (j) => readEach(listOf(j, 'locks'), (n) => ({
  txid: displayHex(id32(n.Bitcoin.TxID)), vout: small(n.Bitcoin.Vout, 0xfffffffe), script: bytes(n.LockScript, 34),
  deadline: small(n.Deadline, 499_999_999, 1), maker: id32(n.Maker),
}));

// ---- checking a crossing ----
const CROSS_STATES = ['pending', 'locked', 'settled', 'aborted'];
export function parseCross(j) {
  const digest = (v) => { if (typeof v !== 'string' || !/^[0-9a-f]{64}$/.test(v)) throw new Error('not a digest'); return v; };
  if (!j || !CROSS_STATES.includes(j.state)) throw new Error('not a crossing');
  return { digestA: digest(j.digest_a), digestB: digest(j.digest_b), state: j.state };
}

// ---- the requests ----
const read = (path, opts) => relayGetJSON('chain', '/v1/' + path, opts);
// Whether a failed read says that the relay does not serve the path at all.
export const notServed = (e) => !!e && e.status === 404;
export const fetchMakers = async (opts) => parseMakers(await read('perp/makers', opts));
export const fetchQuotes = async (id, opts) => parseQuotes(await read(`perp/markets/${id}/quotes`, opts), id);
export const fetchLocks = async (opts) => parseLocks(await read('locks', opts));

// Asks a relay whether the two sides of a crossing fit, and which digests they sign. It keeps nothing and
// settles nothing. A completed signature gives away the secret that completes the other side's, so a
// request that carries one is not sent. The text goes as it was given: funding figures are longer than a
// number holds here, and written out again they would be others.
export async function checkCross(text, { endpoints = resolveEndpoints(), fetchFn = globalThis.fetch } = {}) {
  let asked;
  try { asked = JSON.parse(text); } catch { throw new Error('This is not JSON.'); }
  if (!asked || typeof asked !== 'object' || !asked.terms || typeof asked.terms !== 'object') throw new Error('The crossing has no terms.');
  // The relay reads its field names whatever their case.
  if (Object.keys(asked).some((k) => k.toLowerCase() === 'completed_a')) throw new Error('Leave the completed signature out. It gives away the secret of the crossing.');
  let last = new Error('No relay is configured.');
  for (const base of mountUrls('chain', endpoints)) {
    let r, j;
    try {
      r = await fetchFn(base + '/v1/perp/cross', withTimeoutSignal({ method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: text }));
      j = await r.json();
    } catch (e) { last = r ? new Error(`The relay answered HTTP ${r.status}.`) : e; continue; }
    if (r.ok) return parseCross(j);
    last = Object.assign(new Error((j && typeof j.message === 'string' && j.message.slice(0, 200)) || `HTTP ${r.status}`), { status: r.status });
    // A refusal is the answer. Only a relay that could not judge is passed over for the next.
    if (r.status === 400 || r.status === 409) throw last;
  }
  throw last;
}
