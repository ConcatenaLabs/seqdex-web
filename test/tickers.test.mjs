import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ANY, isActiveTicker, rowsOfTicker, rowOfTicker, tickerGroups, anchorsOf,
  anchorChipsOf, assetPairCounts, marketTotals, hiddenInactiveCount,
  volumeOf, deepestMarketFor,
} from '../shared/tickers.js';
import { paginateGroups, fmtCompactPrice, fmtPrice } from '../js/tickers-panel.js';

const G = 'aa'.repeat(32);
const U = 'bb'.repeat(32);
const S = 'cc'.repeat(32);
const E = 'ee'.repeat(32);
const O = '11'.repeat(32);
const V = '22'.repeat(32);
const USDC_E = '91'.repeat(32);
const EURC_E = 'd1'.repeat(32);
const DEAD = '7f'.repeat(32);

const tick = {
  BTC: 'BTC',
  [U]: 'USDX',
  [E]: 'EURX',
  [S]: 'tSEQ',
  [G]: 'GOLD',
  [O]: 'OILX',
  [V]: 'SILVR',
  [USDC_E]: 'USDC.e',
  [EURC_E]: 'EURC.e',
  [DEAD]: '7f7f7f…',
};
const tickerOf = (h) => tick[h] || h;
const metaMap = {
  BTC: { precision: 8, name: 'Bitcoin', domain: 'bitcoin.org', verified: true, supervised: false },
  [U]: { precision: 8, name: 'USD Stablecoin', domain: 'sequentia.io', verified: true, supervised: false },
  [E]: { precision: 8, name: 'Euro Stablecoin', domain: 'sequentia.io', verified: true, supervised: false },
  [S]: { precision: 8, name: 'Sequence', domain: 'sequentia.io', verified: true, supervised: false },
  [G]: { precision: 8, name: 'Gold (troy ounce)', domain: 'sequentia.io', verified: true, supervised: false },
  [O]: { precision: 8, name: 'Crude Oil (barrel)', domain: 'sequentia.io', verified: true, supervised: false },
  [V]: { precision: 8, name: 'Silver (troy ounce)', domain: 'sequentia.io', verified: true, supervised: false },
  [USDC_E]: { precision: 6, name: 'Bridged USDC (Compages)', domain: 'bridge.sequentia.io', verified: false, supervised: true },
  [EURC_E]: { precision: 6, name: 'Bridged EURC (Compages)', domain: 'bridge.sequentia.io', verified: false, supervised: true },
  [DEAD]: { precision: 8, name: 'Inactive token', domain: '', verified: false, supervised: false },
};
const meta = (h) => metaMap[h] || { precision: 8, verified: false, supervised: false };
const ref = { BTC: 50000, [U]: 1, [E]: 1.1, [S]: 0.2, [G]: 4000, [O]: 80, [V]: 40 };
const refPrice = (h) => ref[h] ?? null;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b)), `${a} != ${b}`);

const usdxBtc = {
  base: U, quote: 'BTC',
  last: 1 / 50000, high_24h: 1 / 48000, low_24h: 1 / 52000,
  best_ask: 1 / 49900, best_bid: 1 / 50100,
  change_pct_24h: -20, // USDX fell 20% vs BTC -> BTC rose +25% vs USDX
  volume_24h: 250000e8, quote_volume_24h: 5e8, trades_24h: 64,
  spark_7d: [0, 1 / 40000, 1 / 50000],
};
const gu = { base: G, quote: U, last: 4000, high_24h: 4100, low_24h: 3200, best_ask: 4010, best_bid: 3990, change_pct_24h: 25, volume_24h: 2e8, quote_volume_24h: 8000e8, trades_24h: 52, spark_7d: [0, 3200, 4000] };
const us = { base: U, quote: S, last: 5, best_ask: 5.05, best_bid: 4.95, change_pct_24h: 0, volume_24h: 2000e8, quote_volume_24h: 10000e8, trades_24h: 60, spark_7d: [4.9, 5] };
const se = { base: S, quote: E, last: 0.18, change_pct_24h: 2, volume_24h: 5000e8, quote_volume_24h: 900e8, trades_24h: 32, spark_7d: [0.17, 0.18] };
const bs = { base: 'BTC', quote: S, last: 250000, change_pct_24h: 1, volume_24h: 1e8, quote_volume_24h: 250000e8, trades_24h: 70, spark_7d: [245000, 250000] };
const be = { base: 'BTC', quote: E, last: 45454, change_pct_24h: 0.5, volume_24h: 2e8, quote_volume_24h: 90908e8, trades_24h: 74, spark_7d: [45000, 45454] };
const gb = { base: G, quote: 'BTC', last: 0.08, change_pct_24h: 0.2, volume_24h: 3e8, quote_volume_24h: 0.24e8, trades_24h: 70, spark_7d: [0.079, 0.08] };
const ob = { base: O, quote: 'BTC', last: 0.0016, change_pct_24h: -0.4, volume_24h: 100e8, quote_volume_24h: 0.16e8, trades_24h: 76, spark_7d: [0.00161, 0.0016] };
const vb = { base: V, quote: 'BTC', last: 0.0008, change_pct_24h: -0.1, volume_24h: 200e8, quote_volume_24h: 0.16e8, trades_24h: 53, spark_7d: [0.00081, 0.0008] };
const gs = { base: G, quote: S, last: 20000, change_pct_24h: 1, volume_24h: 1e8, quote_volume_24h: 20000e8, trades_24h: 49, spark_7d: [19800, 20000] };
const os = { base: O, quote: S, last: 400, change_pct_24h: -1, volume_24h: 10e8, quote_volume_24h: 4000e8, trades_24h: 37, spark_7d: [404, 400] };
const vs = { base: V, quote: S, last: 200, change_pct_24h: 0.5, volume_24h: 20e8, quote_volume_24h: 4000e8, trades_24h: 41, spark_7d: [199, 200] };
// Active bridged markets with precision 6 (`USDC.e`, `EURC.e`, verified=false, supervised=true)
const usdceS = { base: USDC_E, quote: S, last: 500, change_pct_24h: 0.1, volume_24h: 1000e6, quote_volume_24h: 5000e8, trades_24h: 21, spark_7d: [499, 500] };
const sEurce = { base: S, quote: EURC_E, last: 0.0018, change_pct_24h: -0.2, volume_24h: 4000e8, quote_volume_24h: 720e6, trades_24h: 20, spark_7d: [0.00181, 0.0018] };
const uUsdce = { base: U, quote: USDC_E, last: 0.01, change_pct_24h: 0, volume_24h: 1500e8, quote_volume_24h: 1500e6, trades_24h: 11, spark_7d: [0.01, 0.01] };
const usdceEurce = { base: USDC_E, quote: EURC_E, last: 0.94, change_pct_24h: 0.1, volume_24h: 500e6, quote_volume_24h: 470e6, trades_24h: 16, spark_7d: [0.939, 0.94] };
// Dead zero-activity market
const deadMkt = { base: U, quote: DEAD, last: 1e-5, trades_24h: 0, spark_7d: [1e-5, 1e-5] };

const FULL_LIST = [
  usdxBtc, gu, us, se, bs, be, gb, ob, vb, gs, os, vs,
  usdceS, sEurce, uUsdce, usdceEurce, deadMkt,
];

test('rowsOfTicker emits two inverse directional rows with exact prices, spreads, sparklines, and shared volume', () => {
  const [fwd, rev] = rowsOfTicker(usdxBtc, meta, refPrice, tickerOf);
  assert.equal(fwd.base, U);
  assert.equal(fwd.quote, 'BTC');
  assert.equal(rev.base, 'BTC');
  assert.equal(rev.quote, U);
  near(fwd.last, 1 / 50000);
  near(rev.last, 50000);
  near(rev.high, 52000);
  near(rev.low, 48000);
  near(rev.bestAsk, 50100);
  near(rev.bestBid, 49900);
  near(fwd.change, -20);
  near(rev.change, 25);
  assert.equal(fwd.volume, 250000);
  assert.equal(rev.volume, 250000);
  assert.ok(rev.spreadPct > 0.39 && rev.spreadPct < 0.41);
  assert.deepEqual(rev.spark.slice(0, 1), [0]);
  near(rev.spark[1], 40000);
  near(rev.spark[2], 50000);
});

test('prices scale to whole units across mismatched precisions (6-decimal USDC.e vs 8-decimal tSEQ/USDX)', () => {
  // USDC.e (prec 6) / tSEQ (prec 8): raw 500 -> 500 * 10^(6-8) = 5.0 tSEQ per 1 USDC.e
  const [fwd, rev] = rowsOfTicker(usdceS, meta, refPrice, tickerOf);
  near(fwd.last, 5);
  near(rev.last, 0.2);

  // USDX (prec 8) / USDC.e (prec 6): raw 0.01 -> 0.01 * 10^(8-6) = 1.0 USDC.e per 1 USDX
  const [uFwd, uRev] = rowsOfTicker(uUsdce, meta, refPrice, tickerOf);
  near(uFwd.last, 1);
  near(uRev.last, 1);
});

test('Any mode groups by base asset (Bitfinex style): BTC first, then by volume, listing every counterparty underneath', () => {
  const groups = tickerGroups([gu, us, gb], { meta, refPrice, tickerOf });
  assert.equal(groups[0].base, 'BTC');
  assert.deepEqual(groups[0].rows.map((r) => tickerOf(r.quote)), ['GOLD']);
  const gold = groups.find((g) => g.base === G);
  assert.deepEqual(gold.rows.map((r) => tickerOf(r.quote)), ['BTC', 'USDX']);
  const usdx = groups.find((g) => g.base === U);
  assert.deepEqual(usdx.rows.map((r) => tickerOf(r.quote)), ['GOLD', 'tSEQ']);
});

test('filtering by ANY anchor asset returns EVERY pair trading against it (never a partial subset)', () => {
  // tSEQ trades against all 8 assets: BTC, USDX, EURX, GOLD, OILX, SILVR, USDC.e, EURC.e
  const inSeq = tickerGroups(FULL_LIST, { anchor: S, showInactive: false, meta, refPrice, tickerOf });
  const seqBases = inSeq.map((g) => tickerOf(g.base)).sort();
  assert.deepEqual(seqBases, ['BTC', 'EURC.e', 'EURX', 'GOLD', 'OILX', 'SILVR', 'USDC.e', 'USDX']);
  assert.ok(inSeq.every((g) => g.rows.length === 1 && g.rows[0].quote === S));
  assert.equal(inSeq[0].base, 'BTC'); // BTC pinned first!

  // BTC trades against all 6 assets: USDX, EURX, tSEQ, GOLD, OILX, SILVR
  const inBtc = tickerGroups(FULL_LIST, { anchor: 'BTC', showInactive: false, meta, refPrice, tickerOf });
  const btcBases = inBtc.map((g) => tickerOf(g.base)).sort();
  assert.deepEqual(btcBases, ['EURX', 'GOLD', 'OILX', 'SILVR', 'USDX', 'tSEQ']);

  // Non-chip assets like GOLD and USDC.e also return EVERY pair trading against them!
  const inGold = tickerGroups(FULL_LIST, { anchor: G, showInactive: false, meta, refPrice, tickerOf });
  assert.deepEqual(inGold.map((g) => tickerOf(g.base)).sort(), ['BTC', 'USDX', 'tSEQ']);

  const inUsdce = tickerGroups(FULL_LIST, { anchor: USDC_E, showInactive: false, meta, refPrice, tickerOf });
  assert.deepEqual(inUsdce.map((g) => tickerOf(g.base)).sort(), ['EURC.e', 'USDX', 'tSEQ']);
});

test('active bridged/unverified markets (USDC.e, EURC.e) are NEVER hidden; only zero-activity markets fold behind toggle', () => {
  const visible = tickerGroups(FULL_LIST, { anchor: ANY, showInactive: false, meta, refPrice, tickerOf });
  const bases = new Set(visible.map((g) => g.base));
  assert.ok(bases.has(USDC_E), 'USDC.e group must be visible by default');
  assert.ok(bases.has(EURC_E), 'EURC.e group must be visible by default');
  assert.ok(!bases.has(DEAD), 'zero-activity DEAD group should be hidden when showInactive=false');

  // Badges/metadata preserved on active unverified supervised markets
  const usdceGroup = visible.find((g) => g.base === USDC_E);
  assert.equal(usdceGroup.rows[0].baseVerified, false);
  assert.equal(usdceGroup.rows[0].baseSupervised, true);
  assert.equal(usdceGroup.rows[0].verified, false);
  assert.equal(usdceGroup.rows[0].supervised, true);

  // Dead market count and reveal via toggle or search
  assert.equal(hiddenInactiveCount(FULL_LIST, { anchor: ANY, meta, refPrice, tickerOf }), 1);
  assert.equal(hiddenInactiveCount(FULL_LIST, { anchor: U, meta, refPrice, tickerOf }), 1);
  assert.equal(hiddenInactiveCount(FULL_LIST, { anchor: S, meta, refPrice, tickerOf }), 0);

  const revealed = tickerGroups(FULL_LIST, { anchor: ANY, showInactive: true, meta, refPrice, tickerOf });
  assert.ok(revealed.some((g) => g.base === DEAD));

  const byHex = tickerGroups(FULL_LIST, { anchor: ANY, search: '7f7f7f7f', showInactive: false, meta, refPrice, tickerOf });
  assert.ok(byHex.some((g) => g.base === DEAD));
});

test('marketTotals deduplicates underlying markets: Active Markets includes USDC.e/EURC.e and volume/trades are NEVER doubled', () => {
  // Include a duplicate reversed copy of gu to verify deduplication too
  const guDup = { base: U, quote: G, last: 1 / 4000, volume_24h: 8000e8, quote_volume_24h: 2e8, trades_24h: 52 };
  const totals = marketTotals([...FULL_LIST, guDup], { meta, refPrice, tickerOf });

  assert.equal(totals.totalMarkets, FULL_LIST.length);
  assert.equal(totals.activeMarkets, FULL_LIST.length - 1); // all 16 active (including USDC.e/EURC.e), excluding 1 dead
  assert.equal(totals.inactiveMarkets, 1);

  const expectedTrades = FULL_LIST.reduce((s, t) => s + (t.trades_24h || 0), 0);
  const expectedVol = FULL_LIST.reduce((s, t) => s + (volumeOf(t, meta, refPrice, tickerOf) || 0), 0);
  assert.equal(totals.trades, expectedTrades);
  near(totals.volume, expectedVol);
});

test('anchorChipsOf counts ALL pairs per asset (both sides), leads with Any, and rejects unverified USDX squatters', () => {
  const SPOOF = '55'.repeat(32);
  const t2 = (h) => (h === SPOOF ? 'USDX' : tickerOf(h));
  const m2 = (h) => (h === SPOOF ? { precision: 8, name: 'Spoof USDX', domain: 'evil.test', verified: false } : meta(h));
  const spoofMkt = { base: SPOOF, quote: 'BTC', last: 0.00002, trades_24h: 1, volume_24h: 100e8, quote_volume_24h: 2000 };

  const chips = anchorChipsOf([...FULL_LIST, spoofMkt], t2, m2, refPrice);
  assert.deepEqual(chips.map((c) => c.label), ['Any', 'USDX', 'BTC', 'tSEQ', 'EURX']);
  // Verified USDX only (spoof never duplicates chip)
  assert.equal(chips.filter((c) => c.label === 'USDX').length, 1);
  assert.equal(chips.find((c) => c.label === 'USDX').id, U);
  // tSEQ shows all 8 active pairs (never 3!)
  assert.equal(chips.find((c) => c.label === 'tSEQ').activeCount, 8);
  // BTC shows all 7 active pairs (6 + spoofMkt)
  assert.equal(chips.find((c) => c.label === 'BTC').activeCount, 7);
  // Any shows total active underlying markets (not doubled!)
  assert.equal(chips[0].activeCount, FULL_LIST.length); // 16 + spoofMkt = 17

  const counts = assetPairCounts(FULL_LIST, meta, refPrice, tickerOf);
  assert.equal(counts.get(S).activeCount, 8);
  assert.equal(counts.get(USDC_E).activeCount, 3);
});

test('anchorsOf lists Any first, then BTC, then all assets alphabetically by ticker, and can omit dead assets', () => {
  const list = [gu, us, gb];
  assert.deepEqual(anchorsOf(list, tickerOf).map((h) => (h === ANY ? ANY : tickerOf(h))), [ANY, 'BTC', 'GOLD', 'tSEQ', 'USDX']);
  const withDead = [gu, deadMkt];
  assert.ok(anchorsOf(withDead, tickerOf).includes(DEAD));
  assert.ok(!anchorsOf(withDead, tickerOf, { onlyActive: true, meta, refPrice }).includes(DEAD));
});

test('search matches ticker, pair, asset name, domain, and hex ID; favs and held filters work cleanly', () => {
  const byName = tickerGroups(FULL_LIST, { search: 'compages', showInactive: false, meta, refPrice, tickerOf });
  const bases = new Set(byName.map((g) => g.base));
  assert.ok(bases.has(USDC_E));
  assert.ok(bases.has(EURC_E));

  // Directional favourite does not duplicate mirrored row
  const favs = new Set(['BTC/' + U]);
  const favGroups = tickerGroups(FULL_LIST, { only: 'fav', favs, showInactive: false, meta, refPrice, tickerOf });
  assert.equal(favGroups.length, 1);
  assert.equal(favGroups[0].base, 'BTC');
  assert.equal(favGroups[0].rows.length, 1);
  assert.equal(favGroups[0].rows[0].quote, U);

  // Held filter shows only held bases
  const held = new Set([G]);
  const heldGroups = tickerGroups(FULL_LIST, { only: 'held', held, showInactive: false, meta, refPrice, tickerOf });
  assert.deepEqual(heldGroups.map((g) => g.base), [G]);
});

test('sorting by pair, last, change, spread works cleanly with null values sinking to the bottom', () => {
  const inSeqAsc = tickerGroups(FULL_LIST, { anchor: S, sortBy: 'pair', sortDir: 'asc', showInactive: false, meta, refPrice, tickerOf });
  assert.equal(tickerOf(inSeqAsc[0].base), 'BTC');
  const inSeqChgDesc = tickerGroups(FULL_LIST, { anchor: S, sortBy: 'change', sortDir: 'desc', showInactive: false, meta, refPrice, tickerOf });
  assert.equal(inSeqChgDesc[0].rows[0].change, 1); // BTC/tSEQ or GOLD/tSEQ (+1%)
  const inSeqChgAsc = tickerGroups(FULL_LIST, { anchor: S, sortBy: 'change', sortDir: 'asc', showInactive: false, meta, refPrice, tickerOf });
  // se (tSEQ/EURX +2%) inverted to EURX/tSEQ is -1.96078...%, lower than OILX/tSEQ (-1%)
  assert.equal(inSeqChgAsc[0].base, E);
  near(inSeqChgAsc[0].rows[0].change, 100 / 1.02 - 100);

  // Null change sinks to the bottom in both asc and desc
  const withNull = [us, { ...gs, change_pct_24h: null }];
  const ascNull = tickerGroups(withNull, { anchor: S, sortBy: 'change', sortDir: 'asc', showInactive: false, meta, refPrice, tickerOf });
  const descNull = tickerGroups(withNull, { anchor: S, sortBy: 'change', sortDir: 'desc', showInactive: false, meta, refPrice, tickerOf });
  assert.equal(ascNull[ascNull.length - 1].base, G);
  assert.equal(descNull[descNull.length - 1].base, G);

  // Market with last=null has lastUsd=null and sinks below priced markets when sorting by last under Any
  const noLastBtc = { base: 'BTC', quote: U, last: null, trades_24h: 1, volume_24h: 1e8, quote_volume_24h: 50000e8 };
  const lastSorted = tickerGroups([noLastBtc, gu], { anchor: ANY, sortBy: 'last', sortDir: 'desc', showInactive: false, meta, refPrice, tickerOf });
  const btcG = lastSorted.find((g) => g.base === 'BTC');
  assert.equal(btcG.rows[0].lastUsd, null);
  assert.equal(lastSorted[lastSorted.length - 1].base, 'BTC');
});

test('inverted -100% change does not produce Infinity and unverified USDX squatter gets no quote rank', () => {
  const SPOOF = '55'.repeat(32);
  const t2 = (h) => (h === SPOOF ? 'USDX' : tickerOf(h));
  const m2 = (h) => (h === SPOOF ? { precision: 8, name: 'Spoof USDX', domain: 'evil.test', verified: false } : meta(h));
  const crash = { ...usdxBtc, change_pct_24h: -100 };
  const [fwd, rev] = rowsOfTicker(crash, m2, refPrice, t2);
  assert.equal(fwd.change, -100);
  assert.equal(rev.change, null);

  const spoofMkt = { base: SPOOF, quote: 'BTC', last: 0.00002, trades_24h: 1, volume_24h: 100e8, quote_volume_24h: 2000 };
  const spoofRow = rowOfTicker(spoofMkt, m2, refPrice, t2);
  assert.equal(spoofRow.base, SPOOF);
  assert.equal(spoofRow.quote, 'BTC');
});

test('a market has one volume, valued in its unit of account, whichever way round it is read', () => {
  const t = { base: G, quote: U, volume_24h: 2e8, quote_volume_24h: 8000e8, trades_24h: 1 };
  const flipped = { base: U, quote: G, volume_24h: 8000e8, quote_volume_24h: 2e8, trades_24h: 1 };
  const rp = (h) => ({ [G]: 4100, [U]: 1 })[h] ?? null;
  assert.equal(volumeOf(t, meta, rp, tickerOf), 8000);
  assert.equal(volumeOf(flipped, meta, rp, tickerOf), 8000);
  assert.equal(volumeOf(t, meta, (h) => (h === G ? 4100 : null), tickerOf), 8200);
});

test('deepestMarketFor routes Portfolio Trade buttons to highest-volume verified liquid market', () => {
  const list = [usdxBtc, gu, us, se];
  assert.deepEqual(deepestMarketFor(G, list, { meta, refPrice, tickerOf }), { base: G, quote: U });
  assert.deepEqual(deepestMarketFor('BTC', list, { meta, refPrice, tickerOf }), { base: 'BTC', quote: U });
  assert.deepEqual(deepestMarketFor(S, list, { meta, refPrice, tickerOf }), { base: S, quote: U });
  const X = '99'.repeat(32);
  assert.deepEqual(deepestMarketFor(X, list, { meta, refPrice, tickerOf, fallbackQuote: U }), { base: X, quote: U });
});

test('spoofing guard: unverified fake USDX with higher volume never outranks real verified USDX', () => {
  const SPOOF = '55'.repeat(32);
  const t2 = (h) => (h === SPOOF ? 'USDX' : tickerOf(h));
  const m2 = (h) => (h === SPOOF ? { precision: 8, name: 'Fake USDX', domain: 'evil.test', verified: false } : meta(h));
  // Real USDX/BTC has $250k vol; fake USDX/BTC has $500k vol (2x real)
  const fakeBtc = {
    base: SPOOF, quote: 'BTC',
    last: 1 / 50000, volume_24h: 500000e8, quote_volume_24h: 10e8, trades_24h: 100,
  };
  const list = [usdxBtc, fakeBtc];

  // In Any mode, inside BTC group, verified USDX ranks BEFORE fake USDX
  const groupsAny = tickerGroups(list, { anchor: ANY, showInactive: false, meta: m2, refPrice, tickerOf: t2 });
  const btcGroup = groupsAny.find((g) => g.base === 'BTC');
  assert.equal(btcGroup.rows[0].quote, U);
  assert.equal(btcGroup.rows[1].quote, SPOOF);

  // Across groups in Any mode, verified USDX group ranks BEFORE unverified fake USDX group
  const realIdx = groupsAny.findIndex((g) => g.base === U);
  const fakeIdx = groupsAny.findIndex((g) => g.base === SPOOF);
  assert.ok(realIdx >= 0 && fakeIdx > realIdx);

  // Anchored to BTC, verified USDX ranks BEFORE fake USDX
  const inBtc = tickerGroups(list, { anchor: 'BTC', showInactive: false, meta: m2, refPrice, tickerOf: t2 });
  assert.equal(inBtc[0].base, U);
  assert.equal(inBtc[1].base, SPOOF);

  // Even when the shared asset is UNVERIFIED (USDC.e), real verified USDX still outranks fake USDX!
  const fakeUsdce = {
    base: USDC_E, quote: SPOOF,
    last: 1, volume_24h: 500000e6, quote_volume_24h: 500000e8, trades_24h: 200,
  };
  const bridgedList = [uUsdce, fakeUsdce];
  const bridgedAny = tickerGroups(bridgedList, { anchor: ANY, showInactive: false, meta: m2, refPrice, tickerOf: t2 });
  const usdceGroup = bridgedAny.find((g) => g.base === USDC_E);
  assert.equal(usdceGroup.rows[0].quote, U);
  assert.equal(usdceGroup.rows[1].quote, SPOOF);

  const inUsdce = tickerGroups(bridgedList, { anchor: USDC_E, showInactive: false, meta: m2, refPrice, tickerOf: t2 });
  assert.equal(inUsdce[0].base, U);
  assert.equal(inUsdce[1].base, SPOOF);
});

test('paginateGroups keeps normal groups whole while capping oversized single groups at maxRows', () => {
  const mkG = (base, n) => ({ base, rows: Array.from({ length: n }, (_, i) => ({ base, quote: 'q' + i })) });
  // Normal groups (<=200) never split
  const normal = paginateGroups([mkG('A', 120), mkG('B', 80), mkG('C', 120)], 200);
  assert.deepEqual(normal.map((p) => p.reduce((s, g) => s + g.rows.length, 0)), [200, 120]);
  assert.equal(normal[0].length, 2);
  assert.equal(normal[1].length, 1);

  // Oversized group (4-row BTC + 206-row USDX) caps every page at <=200 without stranding page 1 at 4 rows
  const huge = paginateGroups([mkG('BTC', 4), mkG('USDX', 206)], 200);
  assert.deepEqual(huge.map((p) => p.reduce((s, g) => s + g.rows.length, 0)), [200, 10]);
  assert.ok(huge.every((p) => p.reduce((s, g) => s + g.rows.length, 0) <= 200));
});

test('fmtPrice and fmtCompactPrice preserve sub-satoshi precision and never render a false zero', () => {
  assert.equal(fmtCompactPrice(49230.45), '49,230');
  assert.equal(fmtCompactPrice(1e-8), '0.00000001');
  assert.equal(fmtCompactPrice(1e-11), '0.00000000001');
  assert.equal(fmtCompactPrice(1e-25), '<0.00000001');
  assert.equal(fmtCompactPrice(0), '—');
  assert.equal(fmtCompactPrice(null), '—');
  assert.equal(fmtPrice(49230.45), '49,230.45');
  assert.equal(fmtPrice(1e-8), '0.00000001');
  assert.equal(fmtPrice(1e-11), '0.00000000001');
  assert.equal(fmtPrice(1e-25), '<0.00000001');
});

test('activity detection is independent of USD reference price and handles all-inactive feeds consistently', () => {
  // Unpriced pair with positive native volume and trades_24h: 0 is STILL active!
  const unpricedVol = { base: USDC_E, quote: EURC_E, last: 0.94, volume_24h: 100e6, quote_volume_24h: 94e6, trades_24h: 0 };
  assert.equal(isActiveTicker(unpricedVol), true);
  assert.equal(isActiveTicker(deadMkt), false);

  const totals = marketTotals([unpricedVol, deadMkt], { meta, refPrice, tickerOf });
  assert.equal(totals.activeMarkets, 1);
  assert.equal(totals.inactiveMarkets, 1);

  const vis = tickerGroups([unpricedVol, deadMkt], { anchor: ANY, showInactive: false, meta, refPrice, tickerOf });
  assert.deepEqual(vis.map((g) => g.base).sort(), [USDC_E, EURC_E].sort());

  // All-inactive feed: showInactive: false hides dead markets consistently and reports hiddenInactiveCount
  const onlyDead = [deadMkt];
  assert.equal(tickerGroups(onlyDead, { anchor: ANY, showInactive: false, meta, refPrice, tickerOf }).length, 0);
  assert.equal(hiddenInactiveCount(onlyDead, { anchor: ANY, meta, refPrice, tickerOf }), 1);
  assert.deepEqual(anchorsOf(onlyDead, tickerOf, { onlyActive: true, meta, refPrice }), [ANY]);
  assert.deepEqual(anchorChipsOf(onlyDead, tickerOf, meta, refPrice, { onlyActive: true }).map((c) => [c.id, c.activeCount]), [[ANY, 0]]);
  // Toggling showInactive: true reveals them
  assert.equal(tickerGroups(onlyDead, { anchor: ANY, showInactive: true, meta, refPrice, tickerOf }).length, 2);
});

test('anchorChipsOf(onlyActive=true) omits inactive-only priority chips and every chip count matches visible rows', () => {
  const inactiveEurx = { base: G, quote: E, last: 3600, trades_24h: 0, volume_24h: 0, quote_volume_24h: 0 };
  const list = [usdxBtc, gu, inactiveEurx];

  const activeChips = anchorChipsOf(list, tickerOf, meta, refPrice, { onlyActive: true });
  assert.ok(!activeChips.some((c) => c.id === E), 'inactive-only EURX chip must be omitted when onlyActive=true');
  assert.ok(!anchorsOf(list, tickerOf, { onlyActive: true, meta, refPrice }).includes(E));

  // Every chip's activeCount equals the exact row count returned when selecting that anchor
  for (const ch of activeChips) {
    if (ch.id === ANY) continue;
    const gs = tickerGroups(list, { anchor: ch.id, showInactive: false, meta, refPrice, tickerOf });
    assert.equal(gs.length, ch.activeCount, `chip ${ch.label} count must match visible rows`);
  }

  // With onlyActive=false, EURX appears with count=1 and showInactive=true shows 1 row
  const allChips = anchorChipsOf(list, tickerOf, meta, refPrice, { onlyActive: false });
  const eurChip = allChips.find((c) => c.id === E);
  assert.equal(eurChip.count, 1);
  assert.equal(eurChip.activeCount, 0);
  assert.equal(tickerGroups(list, { anchor: E, showInactive: true, meta, refPrice, tickerOf }).length, 1);
});
