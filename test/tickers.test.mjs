import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ANY, rowOfTicker, canonicalMarkets, quoteChipsOf, defaultQuoteOf, volumeOf, deepestMarketFor } from '../shared/tickers.js';

const G = 'aa'.repeat(32), U = 'bb'.repeat(32), S = 'cc'.repeat(32), E = 'ee'.repeat(32), UNV = '7f'.repeat(32);
const tick = { [G]: 'GOLD', [U]: 'USDX', [S]: 'tSEQ', [E]: 'EURX', [UNV]: '7f7f7f…', BTC: 'BTC' };
const tickerOf = (h) => tick[h] || h;
const metaMap = {
  [G]: { precision: 8, name: 'Gold (troy ounce)', domain: 'sequentia.io', verified: true, supervised: false },
  [U]: { precision: 8, name: 'USD Stablecoin', domain: 'sequentia.io', verified: true, supervised: false },
  [S]: { precision: 8, name: 'Sequence', domain: 'sequentia.io', verified: true, supervised: false },
  [E]: { precision: 8, name: 'EUR Stablecoin', domain: 'sequentia.io', verified: true, supervised: true },
  [UNV]: { precision: 8, name: 'Unverified token', domain: '', verified: false, supervised: false },
  BTC: { precision: 8, name: 'Bitcoin', domain: 'bitcoin.org', verified: true, supervised: false },
};
const meta = (h) => metaMap[h] || { precision: 8, verified: false, supervised: false };
const ref = { [G]: 4000, [U]: 1, [S]: 0.2, [E]: 1.1, BTC: 50000 };
const refPrice = (h) => ref[h] ?? null;
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9 * Math.max(1, Math.abs(b)), `${a} != ${b}`);

// Relay sends USDX/BTC (wire orientation); display must invert to canonical BTC / USDX!
const usdxBtcWire = {
  base: U, quote: 'BTC',
  last: 1 / 50000, high_24h: 1 / 48000, low_24h: 1 / 52000,
  best_ask: 1 / 49900, best_bid: 1 / 50100,
  change_pct_24h: -20, // USDX fell 20% vs BTC -> BTC rose +25% vs USDX
  volume_24h: 250000e8, quote_volume_24h: 5e8, trades_24h: 12,
  spark_7d: [0, 1 / 40000, 1 / 50000],
};
const gu = { base: G, quote: U, last: 4000, high_24h: 4100, low_24h: 3200, best_ask: 4010, best_bid: 3990, change_pct_24h: 25, volume_24h: 2e8, quote_volume_24h: 8000e8, trades_24h: 3, spark_7d: [0, 3200, 4000] };
const su = { base: S, quote: U, last: 0.2, best_ask: 0.201, best_bid: 0.199, change_pct_24h: 0, volume_24h: 10000e8, quote_volume_24h: 2000e8, trades_24h: 4, spark_7d: [0.19, 0.2] };
const gb = { base: G, quote: 'BTC', last: 0.08, trades_24h: 0, spark_7d: [0.08, 0.08] };
const ge = { base: G, quote: E, last: 3600, change_pct_24h: 1.5, volume_24h: 1e8, quote_volume_24h: 3600e8, trades_24h: 2, spark_7d: [3500, 3600] };
const unvMkt = { base: UNV, quote: U, last: 0.001, volume_24h: 100e8, quote_volume_24h: 100e8, trades_24h: 1, spark_7d: [0.001, 0.001] };

test('rowOfTicker produces 1 canonical human-display row: BTC / USDX instead of USDX / BTC', () => {
  const r = rowOfTicker(usdxBtcWire, meta, refPrice, tickerOf);
  assert.equal(r.base, 'BTC');
  assert.equal(r.quote, U);
  assert.equal(r.inverted, true);
  near(r.last, 50000);
  near(r.high, 52000);
  near(r.low, 48000);
  near(r.bestAsk, 50100);
  near(r.bestBid, 49900);
  near(r.change, 25);
  assert.equal(r.volume, 250000);
  assert.ok(r.spreadPct > 0.39 && r.spreadPct < 0.41);
  assert.equal(r.active, true);
  assert.equal(r.verified, true);
});

test('prices scale to whole units regardless of precision', () => {
  const r = rowOfTicker({ base: G, quote: U, last: 400, trades_24h: 0 }, (h) => ({ precision: h === G ? 2 : 8, verified: true }), refPrice, tickerOf);
  assert.equal(r.last, 400 * 10 ** (2 - 8));
});

test('0-volume pairs have no change, 0 volume, and suppressed sparkline', () => {
  const r = rowOfTicker(gb, meta, refPrice, tickerOf);
  assert.equal(r.base, G);
  assert.equal(r.quote, 'BTC');
  assert.equal(r.change, null);
  assert.equal(r.volume, 0);
  assert.equal(r.active, false);
  assert.deepEqual(r.spark, []);
});

test('canonicalMarkets hides 0-volume and unverified pairs by default, surfaces hiddenCount, and reveals on toggle or search', () => {
  const list = [usdxBtcWire, gu, su, gb, ge, unvMkt];
  const res = canonicalMarkets(list, { quote: ANY, meta, refPrice, tickerOf });
  assert.deepEqual(res.rows.map((r) => tickerOf(r.base) + '/' + tickerOf(r.quote)), ['BTC/USDX', 'GOLD/USDX', 'GOLD/EURX', 'tSEQ/USDX']);
  assert.equal(res.hiddenCount, 2); // gb (0-vol) + unvMkt (unverified)
  // Supervised flag propagated on EURX market
  assert.equal(res.rows.find((r) => r.quote === E).supervised, true);

  // Show inactive & unverified reveals them
  const all = canonicalMarkets(list, { quote: ANY, showInactive: true, meta, refPrice, tickerOf });
  assert.equal(all.rows.length, 6);
  assert.equal(all.hiddenCount, 0);

  // Search finds unverified hex by asset ID even when showInactive is false
  const byId = canonicalMarkets(list, { quote: ANY, search: '7f7f7f7f', meta, refPrice, tickerOf });
  assert.equal(byId.rows.length, 1);
  assert.equal(byId.rows[0].base, UNV);
});

test('quoteChipsOf orders USDX, BTC, EURX, All and defaultQuoteOf defaults to USDX', () => {
  const list = [usdxBtcWire, gu, su, gb, ge];
  const chips = quoteChipsOf(list, tickerOf, meta, refPrice);
  assert.deepEqual(chips.map((c) => c.label), ['USDX', 'BTC', 'EURX', 'All']);
  assert.equal(defaultQuoteOf(list, tickerOf, meta, refPrice), U);

  const usdxOnly = canonicalMarkets(list, { quote: U, meta, refPrice, tickerOf });
  assert.deepEqual(usdxOnly.rows.map((r) => tickerOf(r.base) + '/' + tickerOf(r.quote)), ['BTC/USDX', 'GOLD/USDX', 'tSEQ/USDX']);
});

test('sorting, direction-independent favourites, and search by name/domain work', () => {
  const list = [usdxBtcWire, gu, su, ge];
  const byPairAsc = canonicalMarkets(list, { quote: ANY, sortBy: 'pair', sortDir: 'asc', meta, refPrice, tickerOf });
  assert.equal(tickerOf(byPairAsc.rows[0].base), 'BTC');

  // Old reversed fav key (USDX/BTC) still matches canonical BTC/USDX
  const favs = new Set([U + '/BTC']);
  const favOnly = canonicalMarkets(list, { quote: ANY, only: 'fav', favs, meta, refPrice, tickerOf });
  assert.equal(favOnly.rows.length, 1);
  assert.equal(favOnly.rows[0].base, 'BTC');

  // Search by asset name
  const seq = canonicalMarkets(list, { quote: ANY, search: 'sequence', meta, refPrice, tickerOf });
  assert.equal(seq.rows.length, 1);
  assert.equal(seq.rows[0].base, S);
});

test('a market has one volume, valued in its unit of account, whichever way round it is read', () => {
  const t = { base: G, quote: U, volume_24h: 2e8, quote_volume_24h: 8000e8, trades_24h: 1 };
  const flipped = { base: U, quote: G, volume_24h: 8000e8, quote_volume_24h: 2e8, trades_24h: 1 };
  const rp = (h) => ({ [G]: 4100, [U]: 1 })[h] ?? null;
  assert.equal(volumeOf(t, meta, rp, tickerOf), 8000);
  assert.equal(volumeOf(flipped, meta, rp, tickerOf), 8000);
  assert.equal(volumeOf(t, meta, (h) => (h === G ? 4100 : null), tickerOf), 8200);
});

test('deepestMarketFor routes Portfolio Trade buttons to highest-volume liquid market (never hardcoding X/BTC)', () => {
  const list = [usdxBtcWire, gu, su, gb, ge];
  // GOLD has GOLD/USDX ($8000), GOLD/EURX ($3960), GOLD/BTC ($0) -> picks GOLD/USDX!
  assert.deepEqual(deepestMarketFor(G, list, { meta, refPrice, tickerOf }), { base: G, quote: U });
  // BTC has BTC/USDX ($250k) -> picks BTC/USDX!
  assert.deepEqual(deepestMarketFor('BTC', list, { meta, refPrice, tickerOf }), { base: 'BTC', quote: U });
  // tSEQ has tSEQ/USDX ($2000) -> picks tSEQ/USDX!
  assert.deepEqual(deepestMarketFor(S, list, { meta, refPrice, tickerOf }), { base: S, quote: U });
  // Unlisted asset falls back cleanly to display orientation with USDX
  const X = '99'.repeat(32);
  assert.deepEqual(deepestMarketFor(X, list, { meta, refPrice, tickerOf, fallbackQuote: U }), { base: X, quote: U });
});

test('inverted -100% change does not produce Infinity and unverified USDX squatter gets no quote rank or duplicate chip', () => {
  const SPOOF = '55'.repeat(32);
  const t2 = (h) => (h === SPOOF ? 'USDX' : tickerOf(h));
  const m2 = (h) => (h === SPOOF ? { precision: 8, name: 'Spoof USDX', domain: 'evil.test', verified: false } : meta(h));
  const crash = { ...usdxBtcWire, change_pct_24h: -100 };
  const row = rowOfTicker(crash, m2, refPrice, t2);
  assert.equal(row.change, null);

  // Unverified USDX against BTC: BTC stays quote (GOLD/BTC style), NEVER BTC/spoof-USDX!
  const spoofMkt = { base: SPOOF, quote: 'BTC', last: 0.00002, trades_24h: 1, volume_24h: 100e8, quote_volume_24h: 2000 };
  const spoofRow = rowOfTicker(spoofMkt, m2, refPrice, t2);
  assert.equal(spoofRow.base, SPOOF);
  assert.equal(spoofRow.quote, 'BTC');

  // quoteChipsOf deduplicates verified USDX and omits unverified duplicates
  const chips = quoteChipsOf([usdxBtcWire, gu, spoofMkt], t2, m2, refPrice);
  assert.equal(chips.filter((c) => c.label === 'USDX').length, 1);
});
