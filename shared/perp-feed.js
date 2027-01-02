// What the perpetuals read: the relay's prices, books, candles and trades, and the account a
// wallet keeps. Every amount and price arrives as a whole number in a string and is read as a
// BigInt (units in shared/perp-math.js). What does not read as one is never guessed at: a market,
// a level, a candle or a trade is left out, and a crossed order book or an account is refused whole.
// Quotes are several makers' own, so a book of them may be crossed (bookOfQuotes, perp-relay.js).
//
// Markets, candles and trades accept priced_in=BTC. Their replies carry priced_in and
// price_decimals (BTC, 12). Without these fields prices are in USD with 8 decimals.
//   GET /seqob/v1/perp/markets                       { markets: [{ market_id, mark, twap60, funding, funding_rate_e8,
//                                                      open_24h, high_24h, low_24h, volume_usd_24h, session_open, halted }] }
//   GET /seqob/v1/perp/markets/<id>/quotes           each maker's signed quotes (shared/perp-relay.js), the live book
//   GET /seqob/v1/perp/market/<id>/orderbook         { bids: [{ price, size }], asks: [...] }, from a relay without quotes
//   GET /seqob/v1/perp/market/<id>/candles?interval=<s>&limit=<n>   { candles: [{ t, o, h, l, c, v }] }
//   GET /seqob/v1/perp/market/<id>/trades?limit=<n>  { trades: [{ price, size, side, ts }] }
import { relayGetJSON } from './book.js';
import { BTC_MARKET, marketById } from './perp-catalog.js';
import { MAX, BPS, RATIO_DECIMALS, RATIO_ONE, btcRatio, btcRatioCandles } from './perp-math.js';
import { whole, priceOf, sizeOf, readEach, fetchQuotes, bookOfQuotes, notServed } from './perp-relay.js';

const sideOf = (v) => { if (v !== 'buy' && v !== 'sell') throw new Error('not a side'); return v; };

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

const get = (path, options) => relayGetJSON('chain', '/v1/perp/' + path, options);
// Share one deadline across relays so a stalled read ends before the next poll.
const feedOptions = () => ({ signal: AbortSignal.timeout(3500) });
// A USD-only relay may ignore the query. Only an explicit BTC answer has 12-decimal prices.
async function getBtc(path) {
  try {
    const j = await get(path + (path.includes('?') ? '&' : '?') + 'priced_in=BTC', feedOptions());
    return j.priced_in === 'BTC' && j.price_decimals === RATIO_DECIMALS ? j : null;
  } catch { return null; }
}
async function getUsd(path, options) {
  const j = await get(path, options);
  if ((j.priced_in ?? 'USD') !== 'USD' || (j.price_decimals ?? 8) !== 8) throw new Error('expected USD prices');
  return j;
}
export async function fetchFeeds() {
  const feeds = parseFeeds(await getUsd('markets', feedOptions()));
  if (!Object.keys(feeds).length) throw new Error('no market has a price');
  return feeds;
}
export const fetchBtcFeeds = async () => parseFeeds(await getBtc('markets'));

// Apply the same price bounds to synthetic and reported BTC prices.
const validPrice = (v) => v >= 1n && v <= MAX;
function ratio(base, btc) {
  const v = btcRatio(base, btc, RATIO_ONE);
  return validPrice(v) ? v : null;
}

// The account and both legs of an order still use the USD feeds. Only the displayed pair
// takes the relay's BTC figures, falling back per market when it serves just some of them.
export function btcFeed(id, usd, btc) {
  if (id === BTC_MARKET) return null;
  const pair = btc[id], f = usd?.[id], b = usd?.[BTC_MARKET];
  if (pair) return {
    ...pair,
    sessionOpen: pair.sessionOpen && f?.sessionOpen !== false && b?.sessionOpen !== false,
    halted: pair.halted || f?.halted === true || b?.halted === true,
  };
  if (!f || !b) return null;
  const mark = ratio(f.mark, b.mark);
  if (mark == null) return null;
  return {
    mark,
    open24h: f.open24h && b.open24h ? ratio(f.open24h, b.open24h) : null,
    volumeUsd: f.volumeUsd, sessionOpen: f.sessionOpen && b.sessionOpen, halted: f.halted || b.halted,
  };
}
// The live quotes, or the order book of a relay that serves no quotes, such as a demo's. That one is
// read only when every relay asked has none: an empty book is an answer, and so is a view a relay calls
// out of date, whatever the next relay lacks.
export async function fetchBook(id) {
  let quotes;
  try { quotes = await fetchQuotes(id); } catch (e) {
    if (!notServed(e)) throw e;
    return parseBook(await get(`market/${id}/orderbook`));
  }
  return bookOfQuotes(quotes);
}
// Candles and trades can be available independently. Only read the two USD series
// when the corresponding BTC series is missing or has no usable rows.
async function series(id, pricedIn, path, parse, combine, interval) {
  const usd = async (market) => parse(await getUsd(path(market)));
  if (pricedIn !== 'BTC' || id === BTC_MARKET) return usd(id);
  const j = await getBtc(path(id));
  if (j && j.market_id === id && (interval == null || j.interval === interval)) {
    const rows = parse(j);
    if (rows.length) return rows;
  }
  const [base, btc] = await Promise.all([usd(id), usd(BTC_MARKET)]);
  return combine(base, btc);
}
export const fetchCandles = (id, interval, limit, pricedIn = 'USD') => series(id, pricedIn,
  (m) => `market/${m}/candles?interval=${interval}&limit=${limit}`, parseCandles,
  (base, btc) => btcRatioCandles(base, btc, { one: RATIO_ONE }).filter((c) => validPrice(c.l) && validPrice(c.h)), interval);

export const fetchTrades = (id, limit = 60, pricedIn = 'USD') => series(id, pricedIn,
  (m) => `market/${m}/trades?limit=${limit}`, parseTrades, (base, btc) => {
    // Both lists are newest first. Never price a trade with a later BTC trade.
    let i = 0;
    return base.map((t) => {
      while (i < btc.length && btc[i].ts > t.ts) i++;
      return { ...t, price: btc[i] ? ratio(t.price, btc[i].price) : null };
    });
  });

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
