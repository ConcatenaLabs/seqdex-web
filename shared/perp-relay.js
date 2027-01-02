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
// Keys, ids and scripts are lists of byte values, and amounts are bare numbers of up to 4 * 10^16, more
// than a number holds here: they are read from the text, digit for digit (parseExact). An entry that does
// not read, or that the relay's own rules (daemon/pkg/perprelay) would not admit, is left out. Signatures
// are the relay's to check, and the wallet's before it signs anything: nothing here vouches for one.
import { mountUrls, relayGetJSON } from './book.js';
import { resolveEndpoints, validateEndpointUrl, withTimeoutSignal } from './endpoints.js';
import { bytesToHex } from './light-verify.js';
import { sanitizeText } from './meta.js';
import { marketById, BTC_MARKET } from './perp-catalog.js';
import { MAX } from './perp-math.js';
import { displayHex } from './pool-room.js';

// ---- reading, shared with perp-feed.js ----
const STRING = '"[^"\\\\]*(?:\\\\.[^"\\\\]*)*"';   // a JSON string, its escapes included
const NUMBERS = new RegExp(`${STRING}|-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?`, 'g');
// JSON.parse, but a whole number of 16 digits or more comes as a string of them, which `whole` reads to
// the last one. So does a number with a fraction or an exponent, which `whole` refuses: as a number it
// may have been rounded to a whole one. Not every browser shows a reviver the text of a number, so they
// are quoted beforehand.
export function parseExact(text) {
  const plain = JSON.parse(text);        // what is not JSON is refused as it stands
  if (!/\d(?:\d{15}|[.eE])/.test(text)) return plain;
  return JSON.parse(text.replace(NUMBERS, (t) => (t[0] !== '"' && /\d{16}|[.eE]/.test(t) ? `"${t}"` : t)));
}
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
// The entries that have not run out.
export const live = (entries, now = nowSeconds()) => entries.filter((x) => x.expiresAt > now);

// ---- the makers that open accounts ----
const COLLATERAL = ['USDC', 'USDT', 'SEQ', 'BTC'];   // by bit, the lowest first
const MAX_RESERVE = 40_000_000_000_000_000n, MIN_BOND = 100_000_000n, MAX_BOND = 1_000_000_000_000_000n, MIN_FEE_BPS = 2;
export const parseMakers = (j) => readEach(listOf(j, 'makers'), (o) => ({
  maker: id32(o.Maker), settleAsset: displayHex(id32(o.SettleAsset)), reserve: whole(o.ReserveAtoms, { min: 1n, max: MAX_RESERVE }),
  collateral: ((mask) => COLLATERAL.filter((_, i) => mask & (1 << i)))(small(o.Collateral, 15, 1)),
  liquidationBond: whole(o.LiqBondAtoms, { min: MIN_BOND, max: MAX_BOND }), feeBps: small(o.FeeBPS, 10_000, MIN_FEE_BPS), expiresAt: small(o.ExpiresAt, Number.MAX_SAFE_INTEGER, 1),
}));

// ---- the quotes of one market ----
// Priced in 1/1e8 USD, or in satoshis where `pricedIn` is BTC. A maker has one quote of an id in each of
// the two, as the relay keeps them: of several, the one made against the latest state.
export function parseQuotes(j, marketId) {
  const all = listOf(j, 'quotes');
  if (j.market_id !== marketId) throw new Error('quotes of another market');
  const latest = new Map();
  for (const { hint, ...q } of readEach(all, (q) => {
    if (q.MarketID !== marketId || !marketById(marketId)) throw new Error('a quote of another market');
    const inBtc = flag(q.PricedInBTC);
    if (inBtc && marketId === BTC_MARKET) throw new Error('BTC has no pair against itself');
    return {
      id: id32(q.QuoteID), maker: id32(q.Maker), pricedIn: inBtc ? 'BTC' : 'USD', side: small(q.Side, 2, 1) === 1 ? 'bid' : 'ask',
      price: priceOf(q.PriceE8), size: sizeOf(q.SizeAtoms), maxImrBps: small(q.MaxIMRBPS, 10_000), sessionOpen: flag(q.SessionOpen),
      expiresAt: small(q.ExpiresAt, Number.MAX_SAFE_INTEGER, 1), hint: hintOf(q.StateSeqHint),
    };
  })) {
    const key = `${q.pricedIn}:${q.maker}:${q.id}`, had = latest.get(key);
    if (!had || hint > had.hint) latest.set(key, { hint, q });
  }
  return [...latest.values()].map((x) => x.q);
}
// Only tells two quotes of one id apart: one that does not read costs nothing else.
function hintOf(v) { try { return whole(v); } catch { return -1n; } }
// The book of a market's live USD quotes, the best prices first: one level per price, holding what every
// maker quotes at it. A book in BTC is put together from two of these (impliedBtcBook, perp-math.js),
// so quotes given in BTC have no place in it. One maker's bid may be above another's ask: every level is
// kept, and the book says so itself (isCrossed, perp-math.js). Nothing is priced from it until one goes.
export function bookOfQuotes(quotes, now = nowSeconds()) {
  const open = live(quotes, now);
  const side = (which, up) => {
    const levels = new Map();
    for (const q of open) if (q.pricedIn === 'USD' && q.side === which) levels.set(q.price, (levels.get(q.price) || 0n) + q.size);
    return [...levels].map(([price, size]) => ({ price, size: size > MAX ? MAX : size })).sort((a, b) => ((a.price < b.price) === up ? -1 : 1));
  };
  return { bids: side('bid', false), asks: side('ask', true) };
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
const read = (path, opts) => relayGetJSON('chain', '/v1/' + path, { ...opts, parse: async (r) => parseExact(await r.text()) });
// Whether a failed read says that no relay asked serves the path at all.
export const notServed = (e) => !!e && e.status === 404;
export const fetchMakers = async (opts) => live(parseMakers(await read('perp/makers', opts)));
export const fetchQuotes = async (id, opts) => parseQuotes(await read(`perp/markets/${id}/quotes`, opts), id);
export const fetchLocks = async (opts) => parseLocks(await read('locks', opts));

// What a request for a crossing may hold: the fields of crossRequest in perp_relay.go, by their exact
// names, but for the completed signature. A pattern is that of a number, a flag or a text; a number here is
// so many bytes; a list may be null. Every field has to be there, as seqobd writes them all: one left out
// would be read as zero. Only the adaptor signatures may be missing.
const INT = /^-?\d+$/, FLAG = /^(?:true|false)$/, TEXT = /^"/;
const PLEDGE = {
  Registered: FLAG, TokenAsset: 32, RegistrationOutpoint: 36, Satoshis: INT, TxID: 32, Vout: INT, TraderKey: 32, ClearingKey: 32,
  ClearingScript: TEXT, ReleaseHash: 32, FundHeight: INT, Longstop: INT, MinBond: INT, VaultKey: 32,
};
const VAULT = {
  Domain: { Genesis: 32, VaultID: 32, Epoch: INT }, SettleScale: INT, FeeBPS: INT, Total: INT, FeeFloor: INT, LiquidationBond: INT,
  Aux: [{ MarketID: INT, Balance: INT, InitialBPS: INT, MaintenanceBPS: INT }], Pledge: PLEDGE,
};
const STATE = {
  Seq: INT, Time: INT, MinHeight: INT, Trader: INT, Reserve: INT, Fees: INT, ReleaseBond: INT, RealizedPnL: INT,
  Aux: [{ Balance: INT, LastPrice: INT }], Pledge: PLEDGE, Positions: [{ MarketID: INT, Quantity: INT, EntryPrice: INT, EntryFunding: INT }],
};
const STEP = { Time: INT, MinHeight: INT, Fills: [{ MarketID: INT, Delta: INT, Price: INT, Role: INT }] };
const LEG = { Signer: 32, Vault: VAULT, Prev: STATE, Next: STATE, Step: STEP };
const CROSSING = { terms: { MarketID: INT, PricedInBTC: FLAG, Point: 33, A: LEG, B: LEG, ExpiresAt: INT }, adaptor_a: 65, adaptor_b: 65 };
const TOKENS = new RegExp(`${STRING}|[{}[\\]:,]|[^\\s{}[\\]:,"]+`, 'g');

// Refuses a request with anything else in it. It goes through the text and not the parsed value, in which
// the first of two fields of one name is gone, though it would be sent.
function checkCrossing(text) {
  try { JSON.parse(text); } catch { throw new Error('This is not JSON.'); }
  const tokens = text.match(TOKENS);
  let at = 0, missing = null;
  // Each item up to the closing bracket; returns how many there were.
  const items = (close, each) => {
    let n = 0;
    for (; tokens[at] !== close; n++) { each(); if (tokens[at] === ',') at++; }
    at++;
    return n;
  };
  const walk = (type, name) => {
    const t = tokens[at++], wrong = () => new Error(`${name} is not what a crossing has there.`);
    if (type instanceof RegExp) { if (!type.test(t)) throw wrong(); return; }
    if (typeof type === 'number') {
      if (t !== '[' || items(']', () => { const b = tokens[at++]; if (!/^\d{1,3}$/.test(b) || Number(b) > 255) throw wrong(); }) !== type) throw wrong();
      return;
    }
    if (Array.isArray(type)) {
      if (t === 'null') return;
      if (t !== '[') throw wrong();
      items(']', () => walk(type[0], name));
      return;
    }
    if (t !== '{') throw wrong();
    const seen = new Set();
    items('}', () => {
      const key = JSON.parse(tokens[at]);
      at += 2;
      if (/^completed/i.test(key)) throw new Error('Leave the completed signature out. It gives away the secret of the crossing.');
      if (!Object.hasOwn(type, key)) throw new Error(`A crossing has no field ${sanitizeText(key, 40)}.`);
      if (seen.has(key)) throw new Error(`The crossing has ${key} twice.`);
      seen.add(key);
      walk(type[key], key);
    });
    for (const key of Object.keys(type)) {
      if (!seen.has(key) && !key.startsWith('adaptor_')) missing ??= `The crossing has no ${key}${type === CROSSING ? '' : ` in ${name}`}.`;
    }
    if (type === CROSSING && seen.has('adaptor_a') !== seen.has('adaptor_b')) throw new Error('A crossing has both adaptor signatures or neither.');
  };
  walk(CROSSING, 'This');
  // Said last: that something must not be sent matters more than that something is not there.
  if (missing) throw new Error(missing);
}

// Asks a relay whether the two sides of a crossing fit, and which digests they sign. It keeps nothing and
// settles nothing. A completed signature gives away the secret that completes the other side's, so only
// the fields of an unsigned crossing are sent. The text goes as it was given: funding figures are longer
// than a number holds here, and written out again they would be others.
export async function checkCross(text, { endpoints = resolveEndpoints(), fetchFn = globalThis.fetch } = {}) {
  checkCrossing(text);
  let last = new Error('No relay is configured.');
  for (const url of mountUrls('chain', endpoints)) {
    const base = validateEndpointUrl(url);
    if (!base) { last = new Error('Invalid endpoint URL'); continue; }
    let r;
    try {
      r = await fetchFn(base + '/v1/perp/cross', withTimeoutSignal({ method: 'POST', cache: 'no-store', headers: { 'content-type': 'application/json' }, body: text }));
      if (r.ok) return parseCross(await r.json());
    } catch (e) { last = r ? new Error(`The relay answered HTTP ${r.status}, and not with a crossing.`) : e; continue; }
    const j = await r.json().catch(() => null);
    last = Object.assign(new Error(sanitizeText(j && j.message, 200) || `HTTP ${r.status}`), { status: r.status });
    // A refusal is the answer, and what is too large for one relay is not sent to the others. Only a relay
    // that could not judge is passed over for the next.
    if (r.status === 413 || (j && (r.status === 400 || r.status === 409))) throw last;
  }
  throw last;
}
