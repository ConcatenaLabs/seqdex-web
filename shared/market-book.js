// The default view's market: one market per pair of assets, its book merged from every
// order the wallet can settle in one step. Pure:
// the page fetches, this file arranges. Every amount stays in atoms (BigInt) until the
// page formats it; prices are quote units per base unit (numbers, for display only).
//
// Orientation has two distinct roles:
//  - Wire / relay orientation (`orient` / `orientWire`): matches the wallets'
//    `canonicalPair` and `/seqob-pln` where BTC is quote.
//  - Human display orientation (`orientDisplay`): fiat stablecoins quote BTC
//    and all assets (`BTC / USDX` at ~$47,570, never `USDX / BTC` or `BTC / GOLD`).

import { poolRowOf } from './pool-room.js';

const big = (v) => BigInt(v ?? 0);

// Wire / relay orientation: BTC first, then fiat stablecoins, then id sort.
export const QUOTE_RANK = Object.freeze({ USDX: 900, EURX: 890, 'EURC.E': 885, FEEUSD: 880, USDT: 870, USDC: 865, 'USDC.E': 864, USD: 860 });
export function quoteRank(h, tickerOf = (x) => x) {
  if (h === 'BTC') return 1000;
  return QUOTE_RANK[String(tickerOf(h) || '').toUpperCase()] || 400;
}
export function orient(a, b, tickerOf = (h) => h) {
  const ra = quoteRank(a, tickerOf), rb = quoteRank(b, tickerOf);
  if (ra !== rb) return ra > rb ? { base: b, quote: a } : { base: a, quote: b };
  return String(a) < String(b) ? { base: a, quote: b } : { base: b, quote: a };
}
export const orientWire = orient;

// Human display orientation: USDX > EURX > bridged fiat > BTC > SEQ/tSEQ > other assets.
// Ensures Bitcoin displays as `BTC / USDX` ($47,570), never `USDX / BTC` or `BTC / GOLD`.
export const DISPLAY_QUOTE_RANK = Object.freeze({
  USDX: 1000,
  EURX: 950,
  USDC: 930,
  'USDC.E': 925,
  USDT: 920,
  USD: 915,
  FEEUSD: 910,
  EURC: 905,
  'EURC.E': 900,
  BTC: 800,
  SEQ: 700,
  TSEQ: 700,
});
export function displayQuoteRank(h, tickerOf = (x) => x) {
  if (h === 'BTC') return DISPLAY_QUOTE_RANK.BTC;
  return DISPLAY_QUOTE_RANK[String(tickerOf(h) || '').toUpperCase()] || 400;
}
export function orientDisplay(a, b, tickerOf = (h) => h) {
  const ra = displayQuoteRank(a, tickerOf), rb = displayQuoteRank(b, tickerOf);
  if (ra !== rb) return ra > rb ? { base: b, quote: a } : { base: a, quote: b };
  const ta = String(tickerOf(a) || a).toUpperCase(), tb = String(tickerOf(b) || b).toUpperCase();
  if (ta !== tb) return ta < tb ? { base: a, quote: b } : { base: b, quote: a };
  return String(a) < String(b) ? { base: a, quote: b } : { base: b, quote: a };
}

// What each covenant order of a pair still holds, from the relay's fill records.
export function remaindersOf(fills) {
  const m = new Map();
  for (const f of fills || []) {
    if (f.state === 'undone' || !f.rest) continue;
    m.set(`${f.txid}:${f.rest.vout}`, big(f.remainder));
  }
  return m;
}

// One order as a row of the merged book, or null when it is not one the default view
// takes. `price` is quote units per base unit; `size` base atoms; `total` quote atoms.
export function rowOf(o, { base, quote, basePrec, quotePrec, remainders = new Map(), pools = false, nowSec = Math.floor(Date.now() / 1000) }) {
  if (Number(o.expires_at_unix || 0) > 0 && Number(o.expires_at_unix) <= nowSec) return null;
  const scale = Math.pow(10, basePrec - quotePrec);
  if (quote === 'BTC') {
    const ln = o.lightning;
    const d = ln ? Number(ln.ln_direction ?? -1) : -1;
    if (d !== 2 && d !== 3) return null;
    if (o.pair && (o.pair.base_asset !== base || o.pair.quote_asset !== quote)) return null;
    const size = big(o.base_amount);
    if (size <= 0n) return null;
    const bid = o.trade_dir === 'TRADE_DIR_BUY';
    const total = big(bid ? o.offer_amount : o.want_amount);
    return { side: bid ? 'bid' : 'ask', size, total, price: (Number(total) / Number(size)) * scale, id: o.offer_id };
  }
  if (o.pool) {
    return pools ? poolRowOf(o, { base, quote, basePrec, quotePrec }) : null;
  }
  const ct = o.covenant || o.resting_leaf;
  if (!ct) return null;
  const num = big(ct.rate_num), den = big(ct.rate_den);
  if (num <= 0n || den <= 0n) return null;
  let locked;
  if (o.resting_leaf) {
    locked = big(o._active ?? ct.value);
  } else {
    const at = `${ct.covenant_txid}:${Number(ct.covenant_vout || 0)}`;
    locked = remainders.has(at) ? remainders.get(at) : big(o.offer_amount);
  }
  if (locked <= 0n) return null;
  const sells = String(o.offer_asset || '').toLowerCase(), wants = String(o.want_asset || '').toLowerCase();
  if (sells === base && wants === quote) {
    const total = (locked * num + den - 1n) / den;
    return { side: 'ask', size: locked, total, price: (Number(num) / Number(den)) * scale, id: o.offer_id };
  }
  if (sells === quote && wants === base) {
    const size = (locked * num + den - 1n) / den;
    return { side: 'bid', size, total: locked, price: (Number(den) / Number(num)) * scale, id: o.offer_id };
  }
  return null;
}

// The merged book: asks cheapest first, bids dearest first, orders at one price
// grouped into one level, each level with its running depth (base atoms).
export function mergeBook(offers, opts) {
  const rows = (offers || []).map((o) => rowOf(o, opts)).filter(Boolean);
  const level = (side, cmp) => {
    const byPrice = new Map();
    for (const r of rows.filter((x) => x.side === side)) {
      const k = r.price.toPrecision(10);
      const l = byPrice.get(k) || { price: r.price, size: 0n, total: 0n, orders: 0 };
      l.size += r.size; l.total += r.total; l.orders += 1;
      byPrice.set(k, l);
    }
    const out = [...byPrice.values()].sort(cmp);
    let run = 0n;
    for (const l of out) { run += l.size; l.depth = run; }
    return out;
  };
  const asks = level('ask', (a, b) => a.price - b.price);
  const bids = level('bid', (a, b) => b.price - a.price);
  return { asks, bids, best: { ask: asks[0] ? asks[0].price : null, bid: bids[0] ? bids[0].price : null } };
}

export function priceAtoms(str, quotePrec) {
  str = String(str || '').trim();
  if (!/^\d+(\.\d+)?$/.test(str)) throw new Error('enter a valid price');
  const [i, f = ''] = str.split('.');
  if (f.length > quotePrec) throw new Error('the price takes at most ' + quotePrec + ' decimals');
  const v = BigInt(i) * 10n ** BigInt(quotePrec) + BigInt((f + '0'.repeat(quotePrec)).slice(0, quotePrec) || '0');
  if (v <= 0n) throw new Error('enter a price above zero');
  return v;
}

export function amountAtoms(str, basePrec) {
  str = String(str || '').trim();
  if (!/^\d+(\.\d+)?$/.test(str)) throw new Error('enter a valid amount');
  const [i, f = ''] = str.split('.');
  if (f.length > basePrec) throw new Error('the amount takes at most ' + basePrec + ' decimals');
  const v = BigInt(i) * 10n ** BigInt(basePrec) + BigInt((f + '0'.repeat(basePrec)).slice(0, basePrec) || '0');
  if (v <= 0n) throw new Error('enter a amount above zero'.replace('a amount', 'an amount'));
  return v;
}

export function minFillAtoms(typedAtoms, inverted, priceAtomsVal, canonBasePrec) {
  const a = BigInt(typedAtoms);
  if (!inverted) return a;
  const p = BigInt(priceAtomsVal);
  if (p <= 0n) throw new Error('enter a price above zero');
  const unit = 10n ** BigInt(canonBasePrec);
  return (a * unit + p - 1n) / p;
}

// Walks book levels from the best for a market order of `amount` base atoms.
export function estimate(book, side, amount) {
  const levels = side === 'buy' ? (book.asks || []) : (book.bids || []);
  let left = big(amount), base = 0n, quote = 0n;
  for (const l of levels) {
    if (left <= 0n) break;
    const take = left < l.size ? left : l.size;
    base += take;
    quote += (l.total * take) / l.size;
    left -= take;
  }
  return { base, quote, short: left > 0n };
}

// View-oriented limit-order preview: always computes strictly in `view`
// orientation (base/quote/side as shown on screen), eliminating inverted-pair bugs.
export function estimateLimitOrder(viewBook, side, amountBaseAtoms, limitPriceAtoms, basePrec, quotePrec) {
  const amt = big(amountBaseAtoms);
  const pAtoms = big(limitPriceAtoms);
  if (amt <= 0n || pAtoms <= 0n) {
    return { fillsNowBase: 0n, fillsNowQuote: 0n, restsBase: 0n, totalQuote: 0n, avgFillPrice: null };
  }
  const lp = Number(pAtoms) / Math.pow(10, quotePrec);
  const rawLevels = viewBook ? (side === 'buy' ? (viewBook.asks || []) : (viewBook.bids || [])) : [];
  const matching = side === 'buy'
    ? rawLevels.filter((l) => l.price <= lp * (1 + 1e-9))
    : rawLevels.filter((l) => l.price >= lp * (1 - 1e-9));
  const r = estimate({ asks: matching, bids: matching }, side, amt);
  const fillsNowBase = r.base;
  const fillsNowQuote = r.quote;
  const restsBase = amt > fillsNowBase ? amt - fillsNowBase : 0n;
  const oneBase = 10n ** BigInt(basePrec);
  const totalQuote = (amt * pAtoms) / oneBase;
  const avgFillPrice = fillsNowBase > 0n
    ? (Number(fillsNowQuote) / Math.pow(10, quotePrec)) / (Number(fillsNowBase) / Math.pow(10, basePrec))
    : null;
  return { fillsNowBase, fillsNowQuote, restsBase, totalQuote, avgFillPrice };
}

// View-oriented market-order impact & worst-price preview.
// `refPriceInQuote` is optional external reference price (base priced in quote) from `/prices`.
export function estimateMarketImpact(viewBook, side, amountBaseAtoms, basePrec, quotePrec, refPriceInQuote = null) {
  const levels = viewBook ? (side === 'buy' ? (viewBook.asks || []) : (viewBook.bids || [])) : [];
  let left = big(amountBaseAtoms), base = 0n, quote = 0n, worstPrice = null;
  const bestPrice = levels.length ? levels[0].price : null;
  for (const l of levels) {
    if (left <= 0n) break;
    if (l.size <= 0n) continue;
    const take = left < l.size ? left : l.size;
    base += take;
    quote += (l.total * take) / l.size;
    worstPrice = l.price;
    left -= take;
  }
  const avgPrice = base > 0n
    ? (Number(quote) / Math.pow(10, quotePrec)) / (Number(base) / Math.pow(10, basePrec))
    : null;
  let impactPct = null;
  if (avgPrice != null && bestPrice != null && bestPrice > 0) {
    const raw = side === 'buy'
      ? ((avgPrice - bestPrice) / bestPrice) * 100
      : ((bestPrice - avgPrice) / bestPrice) * 100;
    impactPct = Math.max(0, raw);
  }
  let refDeviationPct = null;
  if (avgPrice != null && refPriceInQuote != null && refPriceInQuote > 0) {
    refDeviationPct = side === 'buy'
      ? ((avgPrice - refPriceInQuote) / refPriceInQuote) * 100
      : ((refPriceInQuote - avgPrice) / refPriceInQuote) * 100;
  }
  const worstDelta = Math.max(impactPct || 0, refDeviationPct || 0);
  const severity = worstDelta >= 5 ? 'high' : worstDelta >= 1 ? 'warn' : 'ok';
  return { base, quote, short: left > 0n, bestPrice, avgPrice, worstPrice, impactPct, refDeviationPct, severity };
}

// Slippage-capped limit price (quote atoms per whole base unit) from best price.
export function limitPriceForSlippage(bestPrice, side, maxSlippagePct, quotePrec) {
  if (!(bestPrice > 0) || !(maxSlippagePct > 0)) return null;
  const factor = side === 'buy' ? (1 + maxSlippagePct / 100) : Math.max(1e-9, 1 - maxSlippagePct / 100);
  const target = bestPrice * factor;
  const str = target.toFixed(quotePrec);
  return priceAtoms(str, quotePrec);
}

// The book read the other way round: the quote becomes the base.
export function invertBook(book) {
  const flip = (l) => ({ ...l, price: l.price > 0 ? 1 / l.price : 0, size: l.total, total: l.size });
  const run = (levels) => { let d = 0n; for (const l of levels) { d += l.size; l.depth = d; } return levels; };
  const asks = run((book.bids || []).map(flip).sort((a, b) => a.price - b.price));
  const bids = run((book.asks || []).map(flip).sort((a, b) => b.price - a.price));
  return { asks, bids, best: { ask: asks[0] ? asks[0].price : null, bid: bids[0] ? bids[0].price : null } };
}

export function spendableOf(b) {
  if (b && b.total && typeof b.total === 'object') return { ...b.total };
  const out = {};
  if (b && (b.btc != null || b.btc_ark != null)) { try { out.BTC = (BigInt(b.btc || 0) + BigInt(b.btc_ark || 0)).toString(); } catch {} }
  for (const part of [b && b.assets, b && b.leaves]) {
    for (const [h, v] of Object.entries(part || {})) {
      try { out[h] = (BigInt(out[h] || 0) + BigInt(v || 0)).toString(); } catch {}
    }
  }
  return out;
}

export function estimateQuote(book, side, quoteAtoms) {
  const levels = side === 'buy' ? (book.asks || []) : (book.bids || []);
  let left = BigInt(quoteAtoms ?? 0), base = 0n, quote = 0n;
  for (const l of levels) {
    if (left <= 0n) break;
    const take = left < l.total ? left : l.total;
    base += (l.size * take) / l.total;
    quote += take;
    left -= take;
  }
  return { base, quote, short: left > 0n };
}
