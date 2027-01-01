// What the perpetuals read: the relay's prices, books, candles and trades, and the account a
// wallet keeps. Every amount and price arrives as a whole number in a string and is read as a
// BigInt (units in shared/perp-math.js). What does not read as one is never guessed at: a market,
// a level, a candle or a trade is left out, and a crossed book or an account is refused whole.
//
//   GET /seqob/v1/perp/markets                       { markets: [{ market_id, mark, twap60, funding, funding_rate_e8,
//                                                      open_24h, high_24h, low_24h, volume_usd_24h, session_open, halted }] }
//   GET /seqob/v1/perp/market/<id>/orderbook         { bids: [{ price, size }], asks: [...] }
//   GET /seqob/v1/perp/market/<id>/candles?interval=<s>&limit=<n>   { candles: [{ t, o, h, l, c, v }] }
//   GET /seqob/v1/perp/market/<id>/trades?limit=<n>  { trades: [{ price, size, side, ts }] }
import { relayGetJSON } from './book.js';
import { marketById } from './perp-catalog.js';
import { MAX, BPS } from './perp-math.js';

function whole(v, { signed = false, min = null, max = null } = {}) {
  const ok = typeof v === 'string' ? (signed ? /^-?\d{1,40}$/ : /^\d{1,40}$/).test(v) : Number.isSafeInteger(v) && (signed || v >= 0);
  if (!ok) throw new Error('not a whole number');
  const n = BigInt(v);
  if (min != null && n < min) throw new Error('number too small');
  if (max != null && (n > max || n < -max)) throw new Error('number too large');
  return n;
}
const priceOf = (v) => whole(v, { min: 1n, max: MAX });
const sizeOf = (v) => whole(v, { min: 1n, max: MAX });
const sideOf = (v) => { if (v !== 'buy' && v !== 'sell') throw new Error('not a side'); return v; };
const list = (v) => (Array.isArray(v) ? v : []);
// Each entry that reads; the others are left out.
const readEach = (items, read) => list(items).flatMap((x) => { try { return [read(x)]; } catch { return []; } });

export function parseFeeds(j) {
  const feeds = {};
  for (const f of readEach(j && j.markets, (x) => {
    if (!marketById(x.market_id)) throw new Error('unknown market');
    const maybe = (v) => (v == null ? null : priceOf(v));
    return {
      id: x.market_id, mark: priceOf(x.mark), twap: priceOf(x.twap60 ?? x.mark),
      funding: whole(x.funding ?? 0, { signed: true }), fundingRateE8: whole(x.funding_rate_e8 ?? 0, { signed: true }),
      open24h: maybe(x.open_24h), high24h: maybe(x.high_24h), low24h: maybe(x.low_24h),
      volumeUsd: whole(x.volume_usd_24h ?? 0), sessionOpen: x.session_open === true, halted: x.halted === true,
    };
  })) feeds[f.id] = f;
  return feeds;
}
export function parseBook(j) {
  if (!j || !Array.isArray(j.bids) || !Array.isArray(j.asks)) throw new Error('not an order book');
  const side = (levels, up) => readEach(levels, (l) => ({ price: priceOf(l.price), size: sizeOf(l.size) }))
    .sort((a, b) => (a.price === b.price ? 0 : (a.price < b.price) === up ? -1 : 1));
  const bids = side(j.bids, false), asks = side(j.asks, true);
  if (bids.length && asks.length && bids[0].price > asks[0].price) throw new Error('the book is crossed');
  return { bids, asks };
}
const time = (v) => { if (!Number.isSafeInteger(v) || v <= 0) throw new Error('not a time'); return v; };
export const parseCandles = (j) => readEach(j && j.candles, (c) => ({
  t: time(c.t), o: priceOf(c.o), h: priceOf(c.h), l: priceOf(c.l), c: priceOf(c.c), v: whole(c.v ?? 0),
})).sort((a, b) => a.t - b.t);
// Newest first.
export const parseTrades = (j) => readEach(j && j.trades, (t) => ({
  ts: time(t.ts), price: priceOf(t.price), size: sizeOf(t.size), side: sideOf(t.side),
})).sort((a, b) => b.ts - a.ts);

const get = (path) => relayGetJSON('chain', '/v1/perp/' + path);
export async function fetchFeeds() {
  const feeds = parseFeeds(await get('markets'));
  if (!Object.keys(feeds).length) throw new Error('no market has a price');
  return feeds;
}
export const fetchBook = async (id) => parseBook(await get(`market/${id}/orderbook`));
export const fetchCandles = async (id, interval, limit) => parseCandles(await get(`market/${id}/candles?interval=${interval}&limit=${limit}`));
export const fetchTrades = async (id, limit = 60) => parseTrades(await get(`market/${id}/trades?limit=${limit}`));

// The wallet's answer to `getPerpAccount`, as shared/perp-math.js counts it, with its resting orders:
//   { settle: { ticker, decimals, balance }, realized_pnl_usd,
//     collateral: [{ market_id, balance, init_bps, maint_bps }], btc_pledge: { sats, credit_active } | null,
//     positions: [{ market_id, size, entry_price, entry_funding }],
//     orders: [{ order, market_id, priced_in, side, size, filled, price }] }
// `collateral` and `orders` may be left out; a list that is there and is not one is refused.
export function parseAccount(j) {
  const settle = (j && j.settle) || {};
  if (settle.decimals !== 6 && settle.decimals !== 8) throw new Error('unknown settlement asset');
  const entries = (v) => { if (!Array.isArray(v)) throw new Error('not a list'); return v; };
  const optional = (v) => (v === undefined ? [] : entries(v));
  const weight = (v) => whole(v, { max: BPS });
  const known = (id) => { if (!marketById(id)) throw new Error('unknown market'); return id; };
  const positions = entries(j.positions).map((p) => ({
    marketId: known(p.market_id), size: whole(p.size, { signed: true, max: MAX }), entryPrice: priceOf(p.entry_price), entryFunding: whole(p.entry_funding ?? 0, { signed: true }),
  })).filter((p) => p.size !== 0n).sort((a, b) => a.marketId - b.marketId);
  if (new Set(positions.map((p) => p.marketId)).size !== positions.length) throw new Error('two positions in one market');
  return {
    settleTicker: String(settle.ticker || 'USDC').slice(0, 12), settleBalance: whole(settle.balance), settleScale: 10n ** BigInt(8 - settle.decimals),
    realizedPnl: whole(j.realized_pnl_usd ?? 0, { signed: true }),
    aux: optional(j.collateral).map((a) => ({ marketId: known(a.market_id), balance: whole(a.balance), initBps: weight(a.init_bps), maintBps: weight(a.maint_bps) })),
    btcPledge: j.btc_pledge != null ? { sats: whole(j.btc_pledge.sats), creditActive: j.btc_pledge.credit_active === true } : null,
    positions,
    orders: optional(j.orders).map((o) => ({
      order: String(o.order), marketId: known(o.market_id), pricedIn: o.priced_in === 'BTC' ? 'BTC' : 'USD', side: sideOf(o.side),
      size: sizeOf(o.size), filled: whole(o.filled ?? 0, { max: MAX }), price: priceOf(o.price),
    })),
  };
}
