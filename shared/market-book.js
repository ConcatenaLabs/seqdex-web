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

import { poolRowOf, displayHex } from './pool-room.js';

const big = (v) => BigInt(v ?? 0);

// Wire / relay orientation: BTC first, then verified fiat stablecoins, then id sort.
export const QUOTE_RANK = Object.freeze({ USDX: 900, EURX: 890, 'EURC.E': 885, FEEUSD: 880, USDT: 870, USDC: 865, 'USDC.E': 864, USD: 860 });
export function quoteRank(h, tickerOf = (x) => x, isVerified = null) {
  if (h === 'BTC') return 1000;
  if (isVerified && !isVerified(h)) return 400;
  return QUOTE_RANK[String(tickerOf(h) || '').toUpperCase()] || 400;
}
export function orient(a, b, tickerOf = (h) => h, isVerified = null) {
  const ra = quoteRank(a, tickerOf, isVerified), rb = quoteRank(b, tickerOf, isVerified);
  if (ra !== rb) return ra > rb ? { base: b, quote: a } : { base: a, quote: b };
  return String(a) < String(b) ? { base: a, quote: b } : { base: b, quote: a };
}
export const orientWire = orient;

// Human display orientation: USDX > EURX > bridged fiat > BTC > SEQ/tSEQ > other assets.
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
export function displayQuoteRank(h, tickerOf = (x) => x, isVerified = null) {
  if (h === 'BTC') return DISPLAY_QUOTE_RANK.BTC;
  if (isVerified && !isVerified(h)) return 400;
  return DISPLAY_QUOTE_RANK[String(tickerOf(h) || '').toUpperCase()] || 400;
}
export function orientDisplay(a, b, tickerOf = (h) => h, isVerified = null) {
  const ra = displayQuoteRank(a, tickerOf, isVerified), rb = displayQuoteRank(b, tickerOf, isVerified);
  if (ra !== rb) return ra > rb ? { base: b, quote: a } : { base: a, quote: b };
  const ta = String(tickerOf(a) || a).toUpperCase(), tb = String(tickerOf(b) || b).toUpperCase();
  if (ta !== tb) return ta < tb ? { base: a, quote: b } : { base: b, quote: a };
  return String(a) < String(b) ? { base: a, quote: b } : { base: b, quote: a };
}

export function remaindersOf(fills) {
  const m = new Map();
  for (const f of fills || []) {
    if (f.state === 'undone' || !f.rest) continue;
    m.set(`${f.txid}:${f.rest.vout}`, big(f.remainder));
  }
  return m;
}

export function routeOf(o) {
  if (!o) return 'other';
  if (o.resting_leaf || o.restingLeaf) return 'leaf';
  if (o.pool) return 'pool';
  if (o.covenant) return 'covenant';
  if (o.lightning) return 'ln';
  return 'other';
}

// Counts valid, unexpired, non-zero offers per route for developer-mode route chips.
// Pools are counted only when `pools` is enabled, matching merged-book eligibility.
export function routeCountsOf(offers, opts) {
  const n = { covenant: 0, leaf: 0, pool: 0, ln: 0 };
  for (const o of offers || []) {
    const r = routeOf(o);
    if (!(r in n)) continue;
    try {
      if (rowOf(o, { ...opts, pools: !!opts.pools, resting: true })) n[r]++;
    } catch { /* skip malformed offer */ }
  }
  return n;
}

// Whether the merged market book includes orders resting as leaves in an
// operator's tree (`resting_leaf`).
//
// In developer view (`dev === true`), resting leaf orders stay visible in the
// merged book and under the "Resting leaf" route filter.
//
// In default / user view (`dev === false`), resting leaf orders are excluded
// when disconnected or when the connected wallet does not explicitly advertise
// user-mode resting-leaf market fills (`market-resting-leaves`). The
// developer-mode-only `resting-orders` feature / `fillRestingOrder` rail is
// never treated as user-mode fillability because wallets refuse it in user mode.
export function bookIncludesResting({ dev = false, route = 'one', connected = false, features = null } = {}) {
  if (dev) return true;
  if (route === 'leaf') return false;
  if (!connected) return false;
  if (features instanceof Set) return features.has('market-resting-leaves');
  if (Array.isArray(features)) return features.includes('market-resting-leaves');
  return false;
}

// One order as a row of the merged book, or null when invalid (price <= 0, size <= 0,
// total <= 0) or not in the default view.
export function rowOf(o, { base, quote, basePrec, quotePrec, remainders = new Map(), pools = false, resting = false, nowSec = Math.floor(Date.now() / 1000) }) {
  if (!o) return null;
  if (Number(o.expires_at_unix || 0) > 0 && Number(o.expires_at_unix) <= nowSec) return null;
  const scale = Math.pow(10, basePrec - quotePrec);
  if (quote === 'BTC') {
    const ln = o.lightning;
    const d = ln ? Number(ln.ln_direction ?? -1) : -1;
    if (d !== 2 && d !== 3) return null;
    if (o.pair && (o.pair.base_asset !== base || o.pair.quote_asset !== quote)) return null;
    const size = big(o.base_amount);
    const bid = o.trade_dir === 'TRADE_DIR_BUY';
    const total = big(bid ? o.offer_amount : o.want_amount);
    if (size <= 0n || total <= 0n) return null;
    const price = (Number(total) / Number(size)) * scale;
    if (!(price > 0) || !Number.isFinite(price)) return null;
    return { side: bid ? 'bid' : 'ask', size, total, price, id: o.offer_id };
  }
  if (o.pool) {
    if (!pools) return null;
    const pr = poolRowOf(o, { base, quote, basePrec, quotePrec });
    if (!pr || pr.size <= 0n || pr.total <= 0n || !(pr.price > 0) || !Number.isFinite(pr.price)) return null;
    return pr;
  }
  const rl = o.resting_leaf || o.restingLeaf;
  if (rl && !resting) return null;
  const ct = o.covenant || rl;
  if (!ct) return null;
  const num = big(ct.rate_num), den = big(ct.rate_den);
  if (num <= 0n || den <= 0n) return null;
  let locked;
  if (rl) {
    locked = big(o._active ?? ct.value);
  } else {
    const at = `${ct.covenant_txid}:${Number(ct.covenant_vout || 0)}`;
    locked = remainders.has(at) ? remainders.get(at) : big(o.offer_amount);
  }
  if (locked <= 0n) return null;
  const sells = String(o.offer_asset || '').toLowerCase(), wants = String(o.want_asset || '').toLowerCase();
  if (sells === base && wants === quote) {
    const total = (locked * num + den - 1n) / den;
    const price = (Number(num) / Number(den)) * scale;
    if (total <= 0n || !(price > 0) || !Number.isFinite(price)) return null;
    return { side: 'ask', size: locked, total, price, id: o.offer_id };
  }
  if (sells === quote && wants === base) {
    const size = (locked * num + den - 1n) / den;
    const price = (Number(den) / Number(num)) * scale;
    if (size <= 0n || !(price > 0) || !Number.isFinite(price)) return null;
    return { side: 'bid', size, total: locked, price, id: o.offer_id };
  }
  return null;
}

export function mergeBook(offers, opts) {
  const rows = (offers || []).map((o) => {
    try {
      const r = rowOf(o, opts);
      return r ? { r, isResting: !!(o && (o.resting_leaf || o.restingLeaf)) } : null;
    } catch { return null; }
  }).filter(Boolean);
  const level = (side, cmp) => {
    const byPrice = new Map();
    for (const { r, isResting } of rows.filter((x) => x.r.side === side)) {
      const k = r.price.toPrecision(10);
      const l = byPrice.get(k) || { price: r.price, size: 0n, total: 0n, orders: 0, restingOrders: 0 };
      l.size += r.size; l.total += r.total; l.orders += 1;
      if (isResting) l.restingOrders += 1;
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
  if (v <= 0n) throw new Error('enter an amount above zero');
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

// Converts a view-oriented limit price (in view.quote atoms per whole view.base) to
// canonical ticks when inv === true, rounding STRICTLY IN THE USER'S FAVOR using exact BigInt:
//  - View Buy (canonical Sell): round canonical price UP (ceil) so 1 / p_canon <= limit_view
//  - View Sell (canonical Buy): round canonical price DOWN (floor) so 1 / p_canon >= limit_view
// Throws if canonical price would truncate to <= 0.
export function invertPriceToCanon(viewPriceAtoms, viewSide, viewQuotePrec, canonQuotePrec) {
  const den = big(viewPriceAtoms);
  if (den <= 0n) throw new Error('enter a price above zero');
  const num = (10n ** BigInt(viewQuotePrec)) * (10n ** BigInt(canonQuotePrec));
  const canonAtoms = viewSide === 'buy' ? (num + den - 1n) / den : num / den;
  if (canonAtoms <= 0n) throw new Error('price is outside the market tick precision');
  return canonAtoms;
}

export function effectiveViewPrice(canonPriceAtoms, inv, canonQuotePrec) {
  const p = Number(big(canonPriceAtoms));
  if (!(p > 0)) return null;
  const scale = Math.pow(10, canonQuotePrec);
  return inv ? scale / p : p / scale;
}

function validLevel(l) {
  return !!(l && l.price > 0 && Number.isFinite(l.price) && big(l.size) > 0n && big(l.total) > 0n);
}

export function estimate(book, side, amount) {
  const levels = (side === 'buy' ? (book.asks || []) : (book.bids || [])).filter(validLevel);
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

// View-oriented limit-order preview computed from the ACTUAL signed canonical price
// and signed canonical amount:
//  - When inv === true, the signed order fixes `quoteAtoms` at `canonPriceAtoms`, so
//    totalQuote equals the exact signed quote amount and base is derived conservatively.
//  - When inv === false, Buy rounds totalQuote UP (matching the wallet's restTerms).
export function estimateLimitOrder(viewBook, side, amountBaseAtoms, limitPriceAtoms, basePrec, quotePrec, opts = {}) {
  const amt = big(amountBaseAtoms);
  const pAtoms = big(limitPriceAtoms);
  const inv = !!opts.inv;
  const canonQuotePrec = opts.canonQuotePrec ?? basePrec;
  if (amt <= 0n || pAtoms <= 0n) {
    return { canonPriceAtoms: null, effectivePrice: null, effectiveBase: 0n, fillsNowBase: 0n, fillsNowQuote: 0n, restsBase: 0n, totalQuote: 0n, avgFillPrice: null };
  }
  const canonPriceAtoms = inv ? invertPriceToCanon(pAtoms, side, quotePrec, canonQuotePrec) : pAtoms;
  const lp = inv ? effectiveViewPrice(canonPriceAtoms, true, canonQuotePrec) : (Number(pAtoms) / Math.pow(10, quotePrec));
  const oneBase = 10n ** BigInt(basePrec);
  let totalQuote, effectiveBase;
  if (inv) {
    const qScale = 10n ** BigInt(quotePrec);
    totalQuote = opts.quoteAtoms != null
      ? big(opts.quoteAtoms)
      : (side === 'buy' ? (amt * pAtoms + oneBase - 1n) / oneBase : (amt * pAtoms) / oneBase);
    // Derive conservative base amount from the exact signed quote amount and canonical tick price.
    effectiveBase = side === 'buy'
      ? (totalQuote * canonPriceAtoms) / qScale
      : (totalQuote * canonPriceAtoms + qScale - 1n) / qScale;
  } else {
    effectiveBase = amt;
    totalQuote = side === 'buy'
      ? (amt * pAtoms + oneBase - 1n) / oneBase
      : (amt * pAtoms) / oneBase;
  }
  const rawLevels = (viewBook ? (side === 'buy' ? (viewBook.asks || []) : (viewBook.bids || [])) : []).filter(validLevel);
  const matching = side === 'buy'
    ? rawLevels.filter((l) => l.price <= lp * (1 + 1e-9))
    : rawLevels.filter((l) => l.price >= lp * (1 - 1e-9));
  const r = estimate({ asks: matching, bids: matching }, side, effectiveBase);
  const fillsNowBase = r.base;
  const fillsNowQuote = r.quote;
  const restsBase = effectiveBase > fillsNowBase ? effectiveBase - fillsNowBase : 0n;
  const avgFillPrice = fillsNowBase > 0n
    ? (Number(fillsNowQuote) / Math.pow(10, quotePrec)) / (Number(fillsNowBase) / Math.pow(10, basePrec))
    : null;
  return { canonPriceAtoms, effectivePrice: lp, effectiveBase, fillsNowBase, fillsNowQuote, restsBase, totalQuote, avgFillPrice };
}

// View-oriented market-order impact & worst-price preview.
// Filters out malformed price <= 0 or size <= 0 levels BEFORE reading bestPrice.
export function estimateMarketImpact(viewBook, side, amountBaseAtoms, basePrec, quotePrec, refPriceInQuote = null) {
  const raw = viewBook ? (side === 'buy' ? (viewBook.asks || []) : (viewBook.bids || [])) : [];
  const levels = raw.filter(validLevel);
  let left = big(amountBaseAtoms), base = 0n, quote = 0n, worstPrice = null;
  const bestPrice = levels.length ? levels[0].price : null;
  for (const l of levels) {
    if (left <= 0n) break;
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
    const rawImp = side === 'buy'
      ? ((avgPrice - bestPrice) / bestPrice) * 100
      : ((bestPrice - avgPrice) / bestPrice) * 100;
    impactPct = Math.max(0, rawImp);
  }
  let refDeviationPct = null;
  if (avgPrice != null && refPriceInQuote != null && refPriceInQuote > 0) {
    refDeviationPct = side === 'buy'
      ? ((avgPrice - refPriceInQuote) / refPriceInQuote) * 100
      : ((refPriceInQuote - avgPrice) / refPriceInQuote) * 100;
  }
  const worstDelta = Math.max(impactPct || 0, refDeviationPct || 0);
  const severity = worstDelta >= 5 ? 'high' : worstDelta >= 1 ? 'warn' : 'ok';
  return { base, quote, short: left > 0n, bestPrice, avgPrice, worstPrice, impactPct, refDeviationPct, worstDelta, severity };
}

export function limitPriceForSlippage(bestPrice, side, maxSlippagePct, quotePrec) {
  if (!(bestPrice > 0) || !Number.isFinite(bestPrice) || !(maxSlippagePct > 0)) return null;
  const factor = side === 'buy' ? (1 + maxSlippagePct / 100) : Math.max(1e-9, 1 - maxSlippagePct / 100);
  const target = bestPrice * factor;
  const str = target.toFixed(quotePrec);
  return priceAtoms(str, quotePrec);
}

// Fail-closed canonical order parameter builder (shared by submit() and unit tests).
export function buildCanonicalOrder({
  type, side, inv, canon,
  baseAtoms, quoteAtoms, viewPriceAtoms = null,
  viewBasePrec, viewQuotePrec, canonBasePrec, canonQuotePrec,
  book, bookLoaded = true, bookError = null,
  slippageCap = 1, supportsNoRest = false,
  highImpactConfirmed = false, confirmedImpactPct = null,
  refPriceInQuote = null,
}) {
  const cs = inv ? (side === 'buy' ? 'sell' : 'buy') : side;
  const displayHint = inv ? { display_base: canon.quote, display_quote: canon.base } : {};
  const bAmt = baseAtoms != null ? big(baseAtoms) : 0n;
  const qAmt = quoteAtoms != null ? big(quoteAtoms) : 0n;

  if (type === 'market') {
    if (bookError || !bookLoaded || !book) {
      throw new Error('Order book unavailable — retry before submitting');
    }
    const levels = (side === 'buy' ? (book.asks || []) : (book.bids || [])).filter(validLevel);
    if (!levels.length) {
      throw new Error('No liquidity on the other side right now');
    }
    if (bAmt <= 0n) throw new Error('enter how much you pay or receive');
    const imp = estimateMarketImpact(book, side, bAmt, viewBasePrec, viewQuotePrec, refPriceInQuote);
    if (imp.severity === 'high') {
      const stale = confirmedImpactPct == null || imp.worstDelta > confirmedImpactPct + 1.0;
      if (!highImpactConfirmed || stale) {
        throw new Error('High price impact (>5%) — confirm checkbox before submitting');
      }
    }
    const amount = inv ? qAmt : bAmt;
    if (amount <= 0n) throw new Error('enter how much you pay or receive');

    // Never silently downgrade to uncapped market order when a slippage cap is selected!
    if (slippageCap != null) {
      if (!supportsNoRest) {
        throw new Error('This wallet does not support capped market orders; use a Limit order or select No cap');
      }
      const capViewPrice = limitPriceForSlippage(imp.bestPrice, side, slippageCap, viewQuotePrec);
      if (!capViewPrice || capViewPrice <= 0n) {
        throw new Error('Slippage cap price is outside the market tick precision');
      }
      const capCanonPrice = inv
        ? invertPriceToCanon(capViewPrice, side, viewQuotePrec, canonQuotePrec)
        : capViewPrice;
      return {
        type: 'limit',
        base: canon.base,
        quote: canon.quote,
        side: cs,
        amount: amount.toString(),
        price: capCanonPrice.toString(),
        rest: false,
        ...displayHint,
      };
    }
    return { type: 'market', base: canon.base, quote: canon.quote, side: cs, amount: amount.toString(), ...displayHint };
  }

  // Limit or Auction order: round inverted canonical prices strictly in the user's favor.
  if (viewPriceAtoms == null || big(viewPriceAtoms) <= 0n) throw new Error('enter a price above zero');
  const pCanon = inv
    ? invertPriceToCanon(viewPriceAtoms, side, viewQuotePrec, canonQuotePrec)
    : big(viewPriceAtoms);
  const amount = inv ? qAmt : bAmt;
  if (amount <= 0n) throw new Error('enter how much you pay or receive');
  return {
    type,
    base: canon.base,
    quote: canon.quote,
    side: cs,
    amount: amount.toString(),
    price: pCanon.toString(),
    ...displayHint,
  };
}

// The book read the other way round: skips malformed price <= 0 or size <= 0 levels.
export function invertBook(book) {
  const flip = (l) => ({ ...l, price: 1 / l.price, size: l.total, total: l.size });
  const run = (levels) => { let d = 0n; for (const l of levels) { d += l.size; l.depth = d; } return levels; };
  const asks = run((book.bids || []).filter(validLevel).map(flip).sort((a, b) => a.price - b.price));
  const bids = run((book.asks || []).filter(validLevel).map(flip).sort((a, b) => b.price - a.price));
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
  const levels = (side === 'buy' ? (book.asks || []) : (book.bids || [])).filter(validLevel);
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

// Matches wallet `lotFit` semantics: largest fill <= `want` and <= `locked` that is at
// least `minLot` and never leaves a non-zero remainder smaller than `minLot`.
export function lotFitAtoms(locked, minLot, want) {
  const cap = big(locked);
  const w = big(want);
  if (cap <= 0n || w <= 0n) return 0n;
  const lot = big(minLot) > 0n ? big(minLot) : 1n;
  let f = w < cap ? w : cap;
  if (f < lot) return 0n;
  const rest = cap - f;
  if (rest > 0n && rest < lot) {
    f = cap - lot;
    if (f < lot) return 0n;
  }
  return f;
}

function takeableBaseAtoms(o, row, budgetBase, { params, remainders }) {
  if (!o || !row || budgetBase <= 0n) return 0n;

  if (params.quote === 'BTC') {
    const allowPartial = Boolean(o.allow_partial ?? o.allowPartial);
    if (!allowPartial) {
      return budgetBase >= row.size ? row.size : 0n;
    }
    const minFill = big(o.min_fill ?? o.minFill);
    const take = budgetBase < row.size ? budgetBase : row.size;
    if (take <= 0n || (minFill > 0n && take < minFill)) return 0n;
    return take;
  }

  const pool = o.pool || o.Pool;
  if (pool) {
    const take = budgetBase < row.size ? budgetBase : row.size;
    if (take <= 0n) return 0n;
    const minLot = big(pool.min_lot ?? pool.minLot);
    if (minLot > 0n) {
      const poolBase = displayHex(pool.base);
      const movedPoolBase = poolBase === params.base
        ? take
        : (row.size > 0n ? (take * row.total + row.size - 1n) / row.size : 0n);
      if (movedPoolBase < minLot) return 0n;
    }
    return take;
  }

  const rl = o.resting_leaf || o.restingLeaf;
  const ct = rl || o.covenant || o.Covenant;
  if (!ct) return 0n;

  const num = big(ct.rate_num ?? ct.rateNum);
  const den = big(ct.rate_den ?? ct.rateDen);
  if (num <= 0n || den <= 0n) return 0n;
  const minLot = big(ct.min_lot ?? ct.minLot);

  let locked;
  if (rl) {
    locked = big(o._active ?? ct.value);
  } else {
    const txid = ct.covenant_txid ?? ct.covenantTxid;
    const at = `${txid}:${Number(ct.covenant_vout ?? ct.covenantVout ?? 0)}`;
    locked = remainders.has(at) ? big(remainders.get(at)) : big(o.offer_amount);
  }
  if (locked <= 0n) return 0n;

  if (params.side === 'buy') {
    return lotFitAtoms(locked, minLot, budgetBase);
  }
  const filledQuote = lotFitAtoms(locked, minLot, (budgetBase * den) / num);
  if (filledQuote <= 0n) return 0n;
  return (filledQuote * num + den - 1n) / den;
}

// Selects ONLY the valid, unexpired, crossing offers that a canonical order (`params`)
// will actually match against on the book. Respects wallet `lotFit` / `min_lot` /
// `allow_partial` / `min_fill` semantics so unfillable high-`min_lot` decoy offers cannot
// exhaust the match budget, and includes eligible `resting_leaf` offers without reducing
// the remaining budget for covenant offers. Returns [] for post_only orders, auctions,
// or non-crossing resting limit placements.
export function selectMatchedBookOffers(offers, {
  params,
  basePrec,
  quotePrec,
  remainders = new Map(),
  pools = false,
  resting = false,
  route = 'one',
  nowSec = Math.floor(Date.now() / 1000),
} = {}) {
  if (!params || params.post_only || params.type === 'auction') return [];
  const targetAmount = big(params.amount || 0);
  if (targetAmount <= 0n) return [];
  const wantSide = params.side === 'buy' ? 'ask' : 'bid';
  const hasLimit = params.price != null && String(params.price).trim() !== '';
  const limitPrice = hasLimit ? Number(big(params.price)) / Math.pow(10, quotePrec) : null;

  const candidates = [];
  for (const o of offers || []) {
    if (!o) continue;
    if (route !== 'one' && routeOf(o) !== route) continue;
    let r = null;
    try {
      r = rowOf(o, {
        base: params.base,
        quote: params.quote,
        basePrec,
        quotePrec,
        remainders,
        pools,
        resting,
        nowSec,
      });
    } catch {
      continue;
    }
    if (!r || r.side !== wantSide) continue;
    if (limitPrice != null) {
      if (params.side === 'buy' && !(r.price <= limitPrice * (1 + 1e-9))) continue;
      if (params.side === 'sell' && !(r.price >= limitPrice * (1 - 1e-9))) continue;
    }
    candidates.push({ offer: o, row: r });
  }

  if (!candidates.length) return [];

  candidates.sort((a, b) => (params.side === 'buy'
    ? a.row.price - b.row.price
    : b.row.price - a.row.price));

  const matched = [];
  let remaining = targetAmount;
  let lastTouchedPrice = null;
  for (const c of candidates) {
    const isRestingLeaf = Boolean(c.offer.resting_leaf || c.offer.restingLeaf);
    if (remaining > 0n) {
      const budget = isRestingLeaf ? targetAmount : remaining;
      const takeBase = takeableBaseAtoms(c.offer, c.row, budget, { params, remainders });
      if (takeBase <= 0n) continue;
      matched.push(c.offer);
      if (!isRestingLeaf) {
        remaining = takeBase >= remaining ? 0n : (remaining - takeBase);
        lastTouchedPrice = c.row.price;
      }
    } else if (lastTouchedPrice != null && Math.abs(c.row.price - lastTouchedPrice) <= lastTouchedPrice * 1e-9) {
      // Include takeable co-priced offers at the marginal price tier in case the wallet fills any of them.
      const takeBase = takeableBaseAtoms(c.offer, c.row, targetAmount, { params, remainders });
      if (takeBase > 0n) matched.push(c.offer);
    } else {
      break;
    }
  }
  return matched;
}
