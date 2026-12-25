// Bitfinex-style grouped Tickers model from `/seqob/v1/tickers`.
// Every market trades both ways, so each underlying pair produces two directional
// rows (`rowsOfTicker`): its base priced in its quote, and its quote priced in its
// base. Under `ANY` (default), rows are grouped by base asset (BTC first, then by
// 24h volume) with every counterparty listed underneath. Selecting any anchor asset
// shows EVERY asset trading against that anchor, priced in it.
//
// Headline totals (`marketTotals`) deduplicate by underlying market so 24h volume
// and 24h trade counts are never double-counted across mirrored rows.

import { quoteRank, orientDisplay, displayQuoteRank } from './market-book.js';

export const ANY = 'ANY';

const verifiedOf = (meta) => (h) => {
  if (h === 'BTC') return true;
  const m = meta(h);
  return !m || m.verified !== false;
};

// Activity detection is independent of USD valuation so unpriced active markets
// with native volume or trades are never misclassified as inactive.
export function isActiveTicker(t) {
  if (!t) return false;
  return Number(t.trades_24h || 0) > 0
    || Number(t.volume_24h || 0) > 0
    || Number(t.quote_volume_24h || 0) > 0;
}

// Direction-independent key for deduplicating raw /v1/tickers entries.
function unorderedPairKey(a, b) {
  return String(a) < String(b) ? `${a}/${b}` : `${b}/${a}`;
}

// Canonical unordered pair key so favourites and display routing stay consistent.
export function canonicalPairKey(a, b, tickerOf = (h) => h, isVerified = null) {
  const d = orientDisplay(a, b, tickerOf, isVerified);
  return d.base + '/' + d.quote;
}

// A market's last 24 hours of volume in the reference currency, valued in the
// pair's unit of account (wire quoteRank: BTC, then verified fiat stablecoins),
// else in the other side; null when neither is priced. Read either way round,
// a market gives one figure.
export function volumeOf(t, meta, refPrice, tickerOf = (h) => h) {
  const prec = (h) => (h === 'BTC' ? 8 : (meta(h).precision ?? 8));
  const isVer = verifiedOf(meta);
  const sides = [[t.quote, t.quote_volume_24h], [t.base, t.volume_24h]];
  if (quoteRank(t.base, tickerOf, isVer) > quoteRank(t.quote, tickerOf, isVer)) sides.reverse();
  for (const [h, v] of sides) {
    const p = refPrice(h);
    if (v != null && p > 0) return Number(v) / 10 ** prec(h) * p;
  }
  return isActiveTicker(t) ? null : 0;
}

// Deduplicate raw /v1/tickers entries by underlying unordered pair, keeping the
// entry with higher volume / trade count / activity if duplicates ever occur.
function dedupeTickers(tickers, meta, refPrice, tickerOf) {
  const byKey = new Map();
  for (const t of tickers || []) {
    if (!t || !t.base || !t.quote || t.base === t.quote) continue;
    const key = unorderedPairKey(t.base, t.quote);
    const prev = byKey.get(key);
    if (!prev) {
      byKey.set(key, t);
      continue;
    }
    const pv = volumeOf(prev, meta, refPrice, tickerOf) || 0;
    const nv = volumeOf(t, meta, refPrice, tickerOf) || 0;
    const pt = Number(prev.trades_24h || 0);
    const nt = Number(t.trades_24h || 0);
    const pa = isActiveTicker(prev) ? 1 : 0;
    const na = isActiveTicker(t) ? 1 : 0;
    if (nv > pv || (nv === pv && nt > pt) || (nv === pv && nt === pt && na > pa)) byKey.set(key, t);
  }
  return [...byKey.values()];
}

function makeDirectionalRow({
  base, quote, wireMarket, pairKey, last, high, low, bestBid, bestAsk,
  change, volume, trades, lastTs, spark, active, meta, refPrice,
}) {
  let spread = null, spreadPct = null;
  if (bestAsk != null && bestBid != null && bestAsk > 0 && bestBid > 0) {
    spread = bestAsk - bestBid;
    const mid = (bestAsk + bestBid) / 2;
    spreadPct = mid > 0 ? (spread / mid) * 100 : null;
  }
  const bm = meta(base) || {};
  const qm = meta(quote) || {};
  const baseVerified = base === 'BTC' || bm.verified !== false;
  const quoteVerified = quote === 'BTC' || qm.verified !== false;
  const verified = baseVerified && quoteVerified;
  const baseSupervised = !!bm.supervised;
  const quoteSupervised = !!qm.supervised;
  const supervised = baseSupervised || quoteSupervised;
  const qRef = refPrice(quote);
  const lastUsd = last != null ? (qRef > 0 ? last * qRef : refPrice(base)) : null;

  return {
    base,
    quote,
    market: wireMarket,
    wireMarket,
    pairKey,
    last,
    lastUsd: lastUsd > 0 ? lastUsd : null,
    change,
    high,
    low,
    bestBid,
    bestAsk,
    spread,
    spreadPct,
    volume,
    trades,
    lastTs,
    spark,
    active,
    baseVerified,
    quoteVerified,
    verified,
    baseSupervised,
    quoteSupervised,
    supervised,
    baseName: bm.name || '',
    quoteName: qm.name || '',
    baseDomain: bm.domain || '',
    quoteDomain: qm.domain || '',
  };
}

// One market of /v1/tickers as its two directional rows:
// [0] base priced in quote, [1] quote priced in base.
export function rowsOfTicker(t, meta = () => ({ precision: 8 }), refPrice = () => null, tickerOf = (h) => h) {
  const b = t.base, q = t.quote;
  const isVer = verifiedOf(meta);
  const bp = b === 'BTC' ? 8 : (meta(b).precision ?? 8);
  const qp = q === 'BTC' ? 8 : (meta(q).precision ?? 8);
  const unit = (p) => (p > 0 && Number.isFinite(p) ? p * 10 ** (bp - qp) : null);
  const inv = (x) => (x > 0 && Number.isFinite(x) ? 1 / x : null);

  const rawLast = unit(Number(t.last));
  const rawHi = unit(Number(t.high_24h));
  const rawLo = unit(Number(t.low_24h));
  const rawAsk = unit(Number(t.best_ask));
  const rawBid = unit(Number(t.best_bid));
  const rawCh = t.change_pct_24h != null && Number.isFinite(Number(t.change_pct_24h)) ? Number(t.change_pct_24h) : null;
  // Guard -100% change inversion against division by zero / Infinity.
  let invCh = null;
  if (rawCh != null) {
    const denom = 1 + rawCh / 100;
    invCh = denom > 1e-9 ? (100 / denom - 100) : null;
  }

  const trades = Number(t.trades_24h || 0);
  const vol = volumeOf(t, meta, refPrice, tickerOf);
  const active = isActiveTicker(t);
  const lastTs = t.last_ts || null;

  const rawSpark = Array.isArray(t.spark_7d) ? t.spark_7d.map((p) => unit(Number(p)) || 0) : [];
  const hasSpark = active && rawSpark.filter((x) => x > 0).length >= 2;
  const fwdSpark = hasSpark ? rawSpark : [];
  const invSpark = hasSpark ? rawSpark.map((p) => inv(p) || 0) : [];

  const wireMarket = b + '/' + q;
  const pairKey = canonicalPairKey(b, q, tickerOf, isVer);

  return [
    makeDirectionalRow({
      base: b, quote: q, wireMarket, pairKey,
      last: rawLast, high: rawHi, low: rawLo, bestBid: rawBid, bestAsk: rawAsk,
      change: rawCh, volume: vol, trades, lastTs, spark: fwdSpark, active, meta, refPrice,
    }),
    makeDirectionalRow({
      base: q, quote: b, wireMarket, pairKey,
      last: inv(rawLast), high: inv(rawLo), low: inv(rawHi), bestBid: inv(rawAsk), bestAsk: inv(rawBid),
      change: invCh, volume: vol, trades, lastTs, spark: invSpark, active, meta, refPrice,
    }),
  ];
}

// Single display-oriented row for a market (used by Portfolio deepest-market routing).
export function rowOfTicker(t, meta = () => ({ precision: 8 }), refPrice = () => null, tickerOf = (h) => h) {
  const isVer = verifiedOf(meta);
  const disp = orientDisplay(t.base, t.quote, tickerOf, isVer);
  const [fwd, rev] = rowsOfTicker(t, meta, refPrice, tickerOf);
  const chosen = disp.base === t.base ? fwd : rev;
  return {
    ...chosen,
    market: disp.base + '/' + disp.quote,
    inverted: disp.base !== t.base,
  };
}

// Deduplicated exchange-wide totals: every underlying market is counted ONCE so
// 24h Volume and 24h Trades are never doubled across mirrored rows, and ALL active
// markets (including bridged / unverified assets) are counted in activeMarkets.
export function marketTotals(tickers, {
  meta = () => ({ precision: 8 }),
  refPrice = () => null,
  tickerOf = (h) => h,
} = {}) {
  const unique = dedupeTickers(tickers, meta, refPrice, tickerOf);
  let activeMarkets = 0;
  let volume = 0;
  let trades = 0;
  for (const t of unique) {
    const vol = volumeOf(t, meta, refPrice, tickerOf);
    const tr = Number(t.trades_24h || 0);
    if (isActiveTicker(t)) activeMarkets += 1;
    volume += vol || 0;
    trades += tr;
  }
  return {
    totalMarkets: unique.length,
    activeMarkets,
    inactiveMarkets: unique.length - activeMarkets,
    volume,
    trades,
  };
}

// All anchor choices: ANY, then every asset present in a market, BTC first, then by ticker.
// When `onlyActive` is true, assets with zero active markets are omitted so the picker
// agrees with quick chips and the visible table.
export function anchorsOf(tickers, tickerOf = (h) => h, {
  onlyActive = false,
  meta = () => ({ precision: 8 }),
  refPrice = () => null,
} = {}) {
  const unique = dedupeTickers(tickers, meta, refPrice, tickerOf);
  const s = new Set();
  for (const t of unique) {
    if (onlyActive && !isActiveTicker(t)) continue;
    s.add(t.base);
    s.add(t.quote);
  }
  return [
    ANY,
    ...[...s].sort((a, b) =>
      (a === 'BTC' ? -1 : b === 'BTC' ? 1 : 0)
      || String(tickerOf(a)).localeCompare(String(tickerOf(b)))
      || String(a).localeCompare(String(b))),
  ];
}

// Quick-filter anchor chips: Any, then verified primary anchors (USDX · BTC · tSEQ/SEQ · EURX).
// Counts reflect EVERY underlying market trading against each asset (both directions),
// never a partial subset based on orientDisplay. When `onlyActive` is true, inactive-only
// asset chips are omitted so every chip's count matches the rows it shows.
const CHIP_PRIORITY = ['USDX', 'BTC', 'TSEQ', 'SEQ', 'EURX'];

export function anchorChipsOf(tickers, tickerOf = (h) => h, meta = () => ({ precision: 8 }), refPrice = () => null, {
  onlyActive = false,
} = {}) {
  const isVer = verifiedOf(meta);
  const unique = dedupeTickers(tickers, meta, refPrice, tickerOf);
  const byAsset = new Map();
  let totalActive = 0;

  for (const t of unique) {
    const active = isActiveTicker(t);
    if (active) totalActive += 1;
    for (const h of [t.base, t.quote]) {
      let cur = byAsset.get(h);
      if (!cur) {
        cur = {
          id: h,
          label: String(tickerOf(h) || h),
          count: 0,
          activeCount: 0,
          verified: isVer(h),
        };
        byAsset.set(h, cur);
      }
      cur.count += 1;
      if (active) cur.activeCount += 1;
    }
  }

  const chips = [{ id: ANY, label: 'Any', count: unique.length, activeCount: totalActive, verified: true }];
  const addedIds = new Set();
  const addedLabels = new Set();
  for (const want of CHIP_PRIORITY) {
    const matching = [...byAsset.entries()]
      .filter(([id, info]) => !addedIds.has(id) && info.label.toUpperCase() === want && info.verified && (!onlyActive || info.activeCount > 0))
      .sort((a, b) => b[1].activeCount - a[1].activeCount || b[1].count - a[1].count);
    if (matching.length && !addedLabels.has(want)) {
      const [id, info] = matching[0];
      chips.push(info);
      addedIds.add(id);
      addedLabels.add(want);
    }
  }
  return chips;
}

// Per-asset market counts across every underlying pair (for the asset picker).
export function assetPairCounts(tickers, meta = () => ({ precision: 8 }), refPrice = () => null, tickerOf = (h) => h) {
  const unique = dedupeTickers(tickers, meta, refPrice, tickerOf);
  const counts = new Map();
  for (const t of unique) {
    const active = isActiveTicker(t);
    for (const h of [t.base, t.quote]) {
      const cur = counts.get(h) || { count: 0, activeCount: 0 };
      cur.count += 1;
      if (active) cur.activeCount += 1;
      counts.set(h, cur);
    }
  }
  return counts;
}

// Every row of the Tickers panel for an anchor (ANY, or an asset id), grouped by base:
// [{ base, volume, active, rows }].
// - Under ANY: every base asset once (BTC first, then verified active assets by volume,
//   then unverified active assets by volume), with a row underneath for EVERY asset it
//   trades against (verified counterparties first within each group so an unverified
//   ticker squatter can never outrank the real verified asset).
// - Under a chosen anchor asset: EVERY asset trading against that anchor, priced in it
//   (one row per group).
// - Active markets are NEVER hidden by verified status; only genuinely zero-activity
//   markets are hidden when `showInactive: false` (unless searching or viewing favourites).
export function tickerGroups(tickers, {
  anchor = ANY,
  search = '',
  only = null,
  favs = null,
  held = null,
  showInactive = true,
  sortBy = 'volume',
  sortDir = 'desc',
  meta = () => ({ precision: 8 }),
  refPrice = () => null,
  tickerOf = (h) => h,
} = {}) {
  const unique = dedupeTickers(tickers, meta, refPrice, tickerOf);
  const allRows = [];
  for (const t of unique) {
    const pairRows = rowsOfTicker(t, meta, refPrice, tickerOf);
    allRows.push(pairRows[0], pairRows[1]);
  }

  const q = String(search || '').trim().toLowerCase();
  const matchesSearch = (r) => {
    if (!q) return true;
    const bt = String(tickerOf(r.base) || '').toLowerCase();
    const qt = String(tickerOf(r.quote) || '').toLowerCase();
    const hay = [
      bt, qt, bt + '/' + qt, bt + ' / ' + qt, bt + '-' + qt,
      r.baseName, r.quoteName, r.baseDomain, r.quoteDomain, r.base, r.quote,
    ].join(' ').toLowerCase();
    return hay.includes(q);
  };
  const isFav = (r) => {
    if (!favs) return false;
    return favs.has(r.base + '/' + r.quote);
  };
  const hideDead = !showInactive && !q && only !== 'fav';

  const groups = new Map();
  for (const r of allRows) {
    let g = groups.get(r.base);
    if (!g) {
      g = { base: r.base, volume: 0, trades: 0, active: false, baseVerified: r.baseVerified, rows: [] };
      groups.set(r.base, g);
    }
    g.volume += r.volume || 0;
    g.trades += r.trades || 0;
    if (r.active) g.active = true;

    if (anchor && anchor !== ANY && r.quote !== anchor) continue;
    if (only === 'fav' && !isFav(r)) continue;
    if (only === 'held' && held && !held.has(r.base)) continue;
    if (!matchesSearch(r)) continue;
    if (hideDead && !r.active) continue;
    g.rows.push(r);
  }

  const out = [...groups.values()].filter((g) => g.rows.length > 0);

  const dir = sortDir === 'asc' ? 1 : -1;
  const numCmp = (a, b) => {
    const aOk = a != null && Number.isFinite(a);
    const bOk = b != null && Number.isFinite(b);
    if (!aOk && !bOk) return 0;
    if (!aOk) return 1;
    if (!bOk) return -1;
    if (a === b) return 0;
    return (a - b) * dir;
  };
  const rowCmp = (x, y) => {
    let d = 0;
    if (sortBy === 'pair') {
      d = String(tickerOf(x.quote)).localeCompare(String(tickerOf(y.quote))) * dir;
    } else if (sortBy === 'last') {
      d = numCmp(x.last, y.last);
    } else if (sortBy === 'change') {
      d = numCmp(x.change, y.change);
    } else if (sortBy === 'spread') {
      d = numCmp(x.spreadPct, y.spreadPct);
    } else {
      if (sortDir === 'desc') {
        if (x.active !== y.active) return x.active ? -1 : 1;
        if (x.quoteVerified !== y.quoteVerified) return x.quoteVerified ? -1 : 1;
      }
      d = numCmp(x.volume || 0, y.volume || 0);
      if (d === 0) d = ((y.trades || 0) - (x.trades || 0)) * (sortDir === 'asc' ? -1 : 1);
    }
    if (d !== 0) return d;
    return String(tickerOf(x.quote)).localeCompare(String(tickerOf(y.quote)))
      || String(x.quote).localeCompare(String(y.quote));
  };

  for (const g of out) g.rows.sort(rowCmp);

  const defaultVolDesc = sortBy === 'volume' && sortDir === 'desc';
  const anchored = !!(anchor && anchor !== ANY);
  out.sort((x, y) => {
    if (defaultVolDesc) {
      if (x.base === 'BTC') return -1;
      if (y.base === 'BTC') return 1;
      const xa = x.rows.some((r) => r.active);
      const ya = y.rows.some((r) => r.active);
      if (xa !== ya) return xa ? -1 : 1;
      if (x.baseVerified !== y.baseVerified) return x.baseVerified ? -1 : 1;
      const xv = anchored ? (x.rows[0].volume || 0) : x.volume;
      const yv = anchored ? (y.rows[0].volume || 0) : y.volume;
      if (yv !== xv) return yv - xv;
      const xt = anchored ? (x.rows[0].trades || 0) : x.trades;
      const yt = anchored ? (y.rows[0].trades || 0) : y.trades;
      if (yt !== xt) return yt - xt;
      return String(tickerOf(x.base)).localeCompare(String(tickerOf(y.base)))
        || String(x.base).localeCompare(String(y.base));
    }
    let d = 0;
    if (sortBy === 'pair') {
      d = String(tickerOf(x.base)).localeCompare(String(tickerOf(y.base))) * dir;
    } else if (sortBy === 'last') {
      const xl = anchored ? x.rows[0].last : (x.rows[0].lastUsd ?? x.rows[0].last);
      const yl = anchored ? y.rows[0].last : (y.rows[0].lastUsd ?? y.rows[0].last);
      d = numCmp(xl, yl);
    } else if (sortBy === 'change') {
      d = numCmp(x.rows[0].change, y.rows[0].change);
    } else if (sortBy === 'spread') {
      d = numCmp(x.rows[0].spreadPct, y.rows[0].spreadPct);
    } else {
      const xv = anchored ? (x.rows[0].volume || 0) : x.volume;
      const yv = anchored ? (y.rows[0].volume || 0) : y.volume;
      d = numCmp(xv, yv);
    }
    if (d !== 0) return d;
    return String(tickerOf(x.base)).localeCompare(String(tickerOf(y.base)))
      || String(x.base).localeCompare(String(y.base));
  });

  return out;
}

// Count genuinely inactive underlying markets that are hidden under the current filter.
export function hiddenInactiveCount(tickers, {
  anchor = ANY,
  search = '',
  only = null,
  held = null,
  meta = () => ({ precision: 8 }),
  refPrice = () => null,
  tickerOf = (h) => h,
} = {}) {
  if (String(search || '').trim() || only === 'fav') return 0;
  const unique = dedupeTickers(tickers, meta, refPrice, tickerOf);

  let count = 0;
  for (const t of unique) {
    if (isActiveTicker(t)) continue;
    if (anchor && anchor !== ANY && t.base !== anchor && t.quote !== anchor) continue;
    if (only === 'held' && held) {
      if (anchor && anchor !== ANY) {
        const other = t.base === anchor ? t.quote : t.base;
        if (!held.has(other)) continue;
      } else if (!held.has(t.base) && !held.has(t.quote)) {
        continue;
      }
    }
    count += 1;
  }
  return count;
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
  title: 'Tickers',
  search: 'Search pair, asset, or ID…',
  anchor: 'Priced in',
  any: 'Any',
  last: 'Last',
  change: '24h',
  spread: 'Spread',
  volume: 'Vol USD',
  noTrades: 'No trades yet',
  none: 'No matching markets',
});
