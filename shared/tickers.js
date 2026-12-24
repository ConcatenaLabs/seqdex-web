// Canonical single-row Markets model from `/seqob/v1/tickers`.
// Every market renders once in human display orientation (`orientDisplay`:
// USDX > EURX > bridged fiat > BTC > SEQ/tSEQ > other assets), so Bitcoin
// always displays as `BTC / USDX` (~$47,570) rather than `USDX / BTC`.

import { quoteRank, orientDisplay, displayQuoteRank } from './market-book.js';

export const ANY = 'ANY';

const verifiedOf = (meta) => (h) => {
  if (h === 'BTC') return true;
  const m = meta(h);
  return !m || m.verified !== false;
};

// A market's last 24 hours of volume in the reference currency, valued in the
// pair's unit of account (wire quoteRank: BTC, then verified fiat stablecoins),
// else in the other side; null when neither is priced.
export function volumeOf(t, meta, refPrice, tickerOf = (h) => h) {
  const prec = (h) => (h === 'BTC' ? 8 : (meta(h).precision ?? 8));
  const isVer = verifiedOf(meta);
  const sides = [[t.quote, t.quote_volume_24h], [t.base, t.volume_24h]];
  if (quoteRank(t.base, tickerOf, isVer) > quoteRank(t.quote, tickerOf, isVer)) sides.reverse();
  for (const [h, v] of sides) {
    const p = refPrice(h);
    if (v != null && p > 0) return Number(v) / 10 ** prec(h) * p;
  }
  return t.trades_24h ? null : 0;
}

// Canonical unordered pair key so favourites and deduplication stay direction-independent.
export function canonicalPairKey(a, b, tickerOf = (h) => h, isVerified = null) {
  const d = orientDisplay(a, b, tickerOf, isVerified);
  return d.base + '/' + d.quote;
}

// One market of /v1/tickers as its single canonical human-display row.
export function rowOfTicker(t, meta, refPrice, tickerOf = (h) => h) {
  const isVer = verifiedOf(meta);
  const disp = orientDisplay(t.base, t.quote, tickerOf, isVer);
  const inverted = disp.base !== t.base;
  const rawBp = t.base === 'BTC' ? 8 : (meta(t.base).precision ?? 8);
  const rawQp = t.quote === 'BTC' ? 8 : (meta(t.quote).precision ?? 8);
  const unitRaw = (p) => (p > 0 && Number.isFinite(p) ? p * 10 ** (rawBp - rawQp) : null);
  const inv = (x) => (x > 0 && Number.isFinite(x) ? 1 / x : null);

  const rawLast = unitRaw(Number(t.last));
  const rawHi = unitRaw(Number(t.high_24h));
  const rawLo = unitRaw(Number(t.low_24h));
  const rawAsk = unitRaw(Number(t.best_ask));
  const rawBid = unitRaw(Number(t.best_bid));
  const rawCh = t.change_pct_24h != null && Number.isFinite(Number(t.change_pct_24h)) ? Number(t.change_pct_24h) : null;
  const rawSpark = Array.isArray(t.spark_7d) ? t.spark_7d.map((p) => unitRaw(Number(p)) || 0) : [];

  const last = inverted ? inv(rawLast) : rawLast;
  const high = inverted ? inv(rawLo) : rawHi;
  const low = inverted ? inv(rawHi) : rawLo;
  const bestAsk = inverted ? inv(rawBid) : rawAsk;
  const bestBid = inverted ? inv(rawAsk) : rawBid;
  // Guard -100% change inversion against division by zero / Infinity.
  let change = null;
  if (rawCh != null) {
    if (!inverted) change = rawCh;
    else {
      const denom = 1 + rawCh / 100;
      change = denom > 1e-9 ? (100 / denom - 100) : null;
    }
  }
  const trades = Number(t.trades_24h || 0);
  const vol = volumeOf(t, meta, refPrice, tickerOf);
  const active = trades > 0 || (vol != null && vol > 0);

  let spark = inverted ? rawSpark.map((p) => inv(p) || 0) : rawSpark;
  if (!active || spark.filter((x) => x > 0).length < 2) spark = [];

  let spread = null, spreadPct = null;
  if (bestAsk != null && bestBid != null && bestAsk > 0 && bestBid > 0) {
    spread = bestAsk - bestBid;
    const mid = (bestAsk + bestBid) / 2;
    spreadPct = mid > 0 ? (spread / mid) * 100 : null;
  }

  const bm = meta(disp.base) || {};
  const qm = meta(disp.quote) || {};
  const verified = (disp.base === 'BTC' || bm.verified !== false) && (disp.quote === 'BTC' || qm.verified !== false);
  const supervised = !!(bm.supervised || qm.supervised);
  const qRef = refPrice(disp.quote);
  const lastUsd = last != null && qRef > 0 ? last * qRef : refPrice(disp.base);

  return {
    base: disp.base,
    quote: disp.quote,
    market: disp.base + '/' + disp.quote,
    wireMarket: t.base + '/' + t.quote,
    inverted,
    last,
    lastUsd: lastUsd > 0 ? lastUsd : null,
    change,
    high,
    low,
    bestBid,
    bestAsk,
    spread,
    spreadPct,
    volume: vol,
    trades,
    lastTs: t.last_ts || null,
    spark,
    active,
    verified,
    supervised,
    baseName: bm.name || '',
    quoteName: qm.name || '',
    baseDomain: bm.domain || '',
    quoteDomain: qm.domain || '',
  };
}

// Primary quote chips ordered by trader utility: USDX · BTC · tSEQ/SEQ · EURX · All
const CHIP_PRIORITY = ['USDX', 'BTC', 'TSEQ', 'SEQ', 'EURX'];

export function quoteChipsOf(tickers, tickerOf = (h) => h, meta = () => ({}), refPrice = () => null) {
  const byQuote = new Map();
  const seen = new Set();
  for (const t of tickers || []) {
    const r = rowOfTicker(t, meta, refPrice, tickerOf);
    if (seen.has(r.market)) continue;
    seen.add(r.market);
    const cur = byQuote.get(r.quote) || { id: r.quote, label: String(tickerOf(r.quote) || r.quote), count: 0, activeCount: 0, verified: r.quote === 'BTC' || (meta(r.quote) || {}).verified !== false };
    cur.count += 1;
    if (r.active && r.verified) cur.activeCount += 1;
    byQuote.set(r.quote, cur);
  }
  const chips = [];
  const addedIds = new Set();
  const addedLabels = new Set();
  for (const want of CHIP_PRIORITY) {
    // Prefer verified quote assets and deduplicate by normalized chip key.
    const matching = [...byQuote.entries()]
      .filter(([id, info]) => !addedIds.has(id) && info.label.toUpperCase() === want && info.verified)
      .sort((a, b) => b[1].activeCount - a[1].activeCount);
    if (matching.length && !addedLabels.has(want)) {
      const [id, info] = matching[0];
      chips.push(info);
      addedIds.add(id);
      addedLabels.add(want);
    }
  }
  chips.push({ id: ANY, label: 'All', count: seen.size, activeCount: [...byQuote.values()].reduce((s, x) => s + x.activeCount, 0) });
  return chips;
}

export function defaultQuoteOf(tickers, tickerOf = (h) => h, meta = () => ({}), refPrice = () => null) {
  const chips = quoteChipsOf(tickers, tickerOf, meta, refPrice);
  const usdx = chips.find((c) => c.label.toUpperCase() === 'USDX' && c.activeCount > 0);
  return usdx ? usdx.id : ANY;
}

export function canonicalMarkets(tickers, {
  quote = ANY,
  search = '',
  only = null,
  favs = null,
  held = null,
  showInactive = false,
  sortBy = 'volume',
  sortDir = 'desc',
  meta = () => ({ precision: 8 }),
  refPrice = () => null,
  tickerOf = (h) => h,
} = {}) {
  const isVer = verifiedOf(meta);
  const dedup = new Map();
  for (const t of tickers || []) {
    const r = rowOfTicker(t, meta, refPrice, tickerOf);
    const prev = dedup.get(r.market);
    if (!prev || (r.volume || 0) > (prev.volume || 0) || r.trades > prev.trades) dedup.set(r.market, r);
  }
  const all = [...dedup.values()];
  const q = String(search || '').trim().toLowerCase();
  const isFav = (r) => {
    if (!favs) return false;
    return favs.has(r.market) || favs.has(r.quote + '/' + r.base);
  };
  const matchesSearch = (r) => {
    if (!q) return true;
    const bt = String(tickerOf(r.base) || '').toLowerCase();
    const qt = String(tickerOf(r.quote) || '').toLowerCase();
    const hay = [bt, qt, bt + '/' + qt, bt + ' / ' + qt, bt + '-' + qt, r.baseName, r.quoteName, r.baseDomain, r.quoteDomain, r.base, r.quote]
      .join(' ').toLowerCase();
    return hay.includes(q);
  };
  const matchesQuote = (r) => {
    if (!quote || quote === ANY) return true;
    return r.quote === quote || String(tickerOf(r.quote) || '').toUpperCase() === String(quote).toUpperCase();
  };

  let hiddenCount = 0;
  const rows = [];
  for (const r of all) {
    if (!matchesQuote(r)) continue;
    if (only === 'fav' && !isFav(r)) continue;
    if (only === 'held' && held && !held.has(r.base) && !held.has(r.quote)) continue;
    if (!matchesSearch(r)) continue;
    const hiddenByDefault = !r.active || !r.verified;
    if (hiddenByDefault && !showInactive && !q && only !== 'fav') {
      hiddenCount += 1;
      continue;
    }
    rows.push(r);
  }

  const dir = sortDir === 'asc' ? 1 : -1;
  const numCmp = (a, b) => {
    const av = a == null || !Number.isFinite(a) ? -Infinity : a;
    const bv = b == null || !Number.isFinite(b) ? -Infinity : b;
    return (av - bv) * dir;
  };
  rows.sort((a, b) => {
    let d = 0;
    if (sortBy === 'pair') {
      const an = String(tickerOf(a.base)) + '/' + String(tickerOf(a.quote));
      const bn = String(tickerOf(b.base)) + '/' + String(tickerOf(b.quote));
      d = an.localeCompare(bn) * dir;
    } else if (sortBy === 'last') d = numCmp(a.lastUsd ?? a.last, b.lastUsd ?? b.last);
    else if (sortBy === 'change') d = numCmp(a.change, b.change);
    else if (sortBy === 'spread') d = numCmp(a.spreadPct, b.spreadPct);
    else d = numCmp(a.volume, b.volume);
    if (d !== 0) return d;
    if ((a.base === 'BTC') !== (b.base === 'BTC')) return a.base === 'BTC' ? -1 : 1;
    const qr = displayQuoteRank(b.quote, tickerOf, isVer) - displayQuoteRank(a.quote, tickerOf, isVer);
    if (qr !== 0) return qr;
    return String(tickerOf(a.base)).localeCompare(String(tickerOf(b.base)));
  });

  return {
    rows,
    hiddenCount,
    totalActive: all.filter((r) => r.active && r.verified).length,
    totalCount: all.length,
  };
}

export function deepestMarketFor(assetHex, tickers, {
  meta = () => ({ precision: 8 }),
  refPrice = () => null,
  tickerOf = (h) => h,
  fallbackQuote = null,
} = {}) {
  const isVer = verifiedOf(meta);
  const candidates = [];
  for (const t of tickers || []) {
    if (t.base !== assetHex && t.quote !== assetHex) continue;
    candidates.push(rowOfTicker(t, meta, refPrice, tickerOf));
  }
  if (candidates.length) {
    candidates.sort((a, b) => {
      if (a.verified !== b.verified) return a.verified ? -1 : 1;
      const vd = (b.volume || 0) - (a.volume || 0);
      if (Math.abs(vd) > 1e-9) return vd;
      const td = (b.trades || 0) - (a.trades || 0);
      if (td !== 0) return td;
      const aOther = a.base === assetHex ? a.quote : a.base;
      const bOther = b.base === assetHex ? b.quote : b.base;
      return displayQuoteRank(bOther, tickerOf, isVer) - displayQuoteRank(aOther, tickerOf, isVer);
    });
    return { base: candidates[0].base, quote: candidates[0].quote };
  }
  if (fallbackQuote && fallbackQuote !== assetHex) {
    return orientDisplay(assetHex, fallbackQuote, tickerOf, isVer);
  }
  return null;
}

export const TICKER_WORDS = Object.freeze({
  title: 'Markets',
  search: 'Search pair, asset, issuer, or ID…',
  anchor: 'Quote',
  any: 'All',
  last: 'Last Price',
  change: '24h %',
  spread: 'Spread',
  volume: '24h Volume',
  noTrades: 'No trades yet',
  none: 'No matching markets',
});
