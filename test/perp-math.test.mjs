// The perpetuals' catalog and integer arithmetic (shared/perp-catalog.js, shared/perp-math.js).
// The vectors are those of seqdex's daemon/pkg/perpmath, so the two cannot drift apart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import {
  CLASSES, MARKETS, CROSS_MARKETS, REGIME, marketById, marketsOfClass, parseSymbol, symbolOf, maxLeverageOf, imrBpsOf,
} from '../shared/perp-catalog.js';
import {
  E8, FUNDING_ONE, RATIO_ONE, floorDiv, ceilDiv, roundHalfAway, notionalUsd, positionPnl, hedgeSatoshis, btcRatio,
  impliedBtcBook, btcRatioCandles, compositeFeeAtoms, portfolioHealth, applyFills, reducesPosition, reducesOnly,
  collarOf, slippageCap, quoteOrder, marginRateBps, sizeForMargin, formatFixed, plainFixed,
} from '../shared/perp-math.js';

const usd = (n) => BigInt(n) * E8;
const abs = (a) => (a < 0n ? -a : a);
// A fixed sequence, so a failure is the same one every time.
function sequence(seed) {
  let s = seed;
  const next = () => { s = (s * 6364136223846793005n + 1442695040888963407n) & ((1n << 64n) - 1n); return s >> 11n; };
  return { between: (lo, hi) => lo + next() % (hi - lo + 1n), chance: (n) => next() % BigInt(n) === 0n };
}
const fill = (marketId, delta, price, aggressor = true) => ({ marketId, delta, price, aggressor });

// ---- the catalog ----
// id, symbol, class, regime, decimals, leverage, IMR, MMR, penalty, collar: section 2.3, row by row.
const TABLE = `
0 BTC-USD Crypto 0 8 40 250 125 50 0
1 ETH-USD Crypto 0 8 25 400 200 60 0
2 SOL-USD Crypto 0 6 20 500 250 75 0
3 SEQ-USD Crypto 0 8 10 1000 500 100 0
4 XRP-USD Crypto 0 6 20 500 250 75 0
5 HYPE-USD Crypto 0 6 10 1000 500 100 0
6 ZEC-USD Crypto 0 8 10 1000 500 100 0
7 DOGE-USD Crypto 0 4 10 1000 500 100 0
8 NVDA-USD Equities 1 6 20 500 250 75 500
9 TSLA-USD Equities 1 6 20 500 250 75 500
10 MSTR-USD Equities 1 6 15 667 333 90 500
11 AAPL-USD Equities 1 6 20 500 250 75 500
12 AMZN-USD Equities 1 6 20 500 250 75 500
13 GOOGL-USD Equities 1 6 20 500 250 75 500
14 META-USD Equities 1 6 20 500 250 75 500
15 MSFT-USD Equities 1 6 20 500 250 75 500
16 COIN-USD Equities 1 6 15 667 333 90 500
17 HOOD-USD Equities 1 6 15 667 333 90 500
18 SP500-USD Indices 1 6 40 250 125 50 300
19 US100-USD Indices 1 6 40 250 125 50 300
20 XAU-USD Commodities 1 6 25 400 200 60 300
21 XAG-USD Commodities 1 6 20 500 250 75 300
22 WTI-USD Commodities 2 6 20 500 250 75 300
23 BRENT-USD Commodities 2 6 20 500 250 75 300
24 COPPER-USD Commodities 2 6 15 667 333 90 300`.trim().split('\n').map((l) => l.split(' '));

assert.equal(TABLE.length, 25);
for (const [i, row] of TABLE.entries()) {
  test(`market ${row[0]} is ${row[1]}, as specified`, () => {
    const m = MARKETS[i];
    assert.deepEqual(
      [m.id, m.symbol, m.class, m.regime, m.decimals, m.maxLeverage, m.imrBps, m.mmrBps, m.liqPenaltyBps, m.closedCollarBps].map(String), row);
    assert.ok(Object.isFrozen(m) && m.name);
    assert.ok(1 <= m.liqPenaltyBps && m.liqPenaltyBps < m.mmrBps && m.mmrBps < m.imrBps && m.imrBps <= 5000);
    assert.equal(m.maxLeverage, Math.round(10000 / m.imrBps));
    assert.equal(maxLeverageOf(m, false), Math.floor(m.maxLeverage / 2));
    assert.equal(imrBpsOf(m, false), 2 * m.imrBps);
    assert.deepEqual(parseSymbol(m.symbol), { market: m, pricedIn: 'USD' });
  });
}

test('the four classes hold the 25 markets, and 24 of them trade against BTC', () => {
  assert.equal(MARKETS.length, 25);
  assert.deepEqual(CLASSES.map((c) => marketsOfClass(c).length), [8, 10, 2, 5]);
  assert.equal(CROSS_MARKETS.length, 24);
  for (const m of CROSS_MARKETS) assert.deepEqual(parseSymbol(symbolOf(m, 'BTC')), { market: m, pricedIn: 'BTC' });
  assert.deepEqual(parseSymbol(' eth-btc '), { market: marketById(1), pricedIn: 'BTC' });
  for (const bad of ['BTC-BTC', 'ETH', 'ETH-EUR', 'NOPE-USD', '', null, '<b>-USD']) assert.equal(parseSymbol(bad), null);
  for (const bad of [-1, 25, 1.5, '1', undefined]) assert.equal(marketById(bad), null);
  assert.ok(Object.isFrozen(MARKETS) && Object.isFrozen(CLASSES) && Object.isFrozen(REGIME));
});

test('a market\'s unit name hashes to the feed it is identified by', () => {
  const sha = (...parts) => createHash('sha256').update(Buffer.concat(parts)).digest();
  const tag = sha(Buffer.from('Sequentia/oracle/unit'));
  const unitId = (name) => sha(tag, tag, Buffer.from(name)).toString('hex');
  assert.match(unitId(MARKETS[0].unit), /^1ff5d76e.*09b4$/);   // the constant section 2.1 quotes
  assert.deepEqual([1, 8, 18, 20, 24].map((i) => MARKETS[i].unit), ['CRYPTO:ETH:v1', 'EQ:NVDA:v1', 'IDX:SP500:v1', 'COM:XAU:v1', 'COM:COPPER:v1']);
  assert.equal(MARKETS[3].unit, null);                         // an issued asset: its asset id
  assert.equal(new Set(MARKETS.map((m) => m.unit)).size, 25);
});

// ---- rounding ----
test('division rounds down, up, and half away from zero, on both sides of it', () => {
  const rows = [[7n, 2n, 3n, 4n, 4n], [-7n, 2n, -4n, -3n, -4n], [5n, 2n, 2n, 3n, 3n], [-5n, 2n, -3n, -2n, -3n],
    [1n, 3n, 0n, 1n, 0n], [-1n, 3n, -1n, 0n, 0n], [6n, 3n, 2n, 2n, 2n], [-6n, 3n, -2n, -2n, -2n], [0n, 5n, 0n, 0n, 0n], [2n, 3n, 0n, 1n, 1n]];
  for (const [a, b, down, up, near] of rows) {
    assert.deepEqual([floorDiv(a, b), ceilDiv(a, b), roundHalfAway(a, b)], [down, up, near], `${a}/${b}`);
  }
  const big = 10n ** 60n + 1n;
  assert.equal(roundHalfAway(big, 2n), (big + 1n) / 2n);
  for (const f of [floorDiv, ceilDiv, roundHalfAway]) {
    assert.throws(() => f(1n, 0n), RangeError);
    assert.throws(() => f(1n, -2n), RangeError);
  }
});

test('a Number is refused wherever something is counted', () => {
  assert.throws(() => floorDiv(1, 2n), TypeError);
  assert.throws(() => roundHalfAway(1n, 2), TypeError);
  assert.throws(() => notionalUsd(1, 1, usd(1)), TypeError);
  assert.throws(() => hedgeSatoshis(1, E8, 3000e8, usd(60000)), TypeError);
  assert.throws(() => compositeFeeAtoms([fill(1, 1e8, usd(3000))]), TypeError);
  assert.throws(() => compositeFeeAtoms([fill(1, E8, usd(3000))], { feeBps: 2 }), TypeError);
  assert.throws(() => impliedBtcBook(1, { bids: [{ price: 1, size: 1n }], asks: [] }, { bids: [], asks: [] }), TypeError);
  assert.throws(() => notionalUsd(1, E8, 0n), RangeError);
  assert.throws(() => notionalUsd(1, E8, 10n ** 16n + 1n), RangeError);
  assert.throws(() => notionalUsd(25, E8, usd(1)), RangeError);
});

// ---- the hedge ----
test('the BTC side of a pair is the opposite one, to the nearest satoshi', () => {
  assert.equal(hedgeSatoshis(1, E8, usd(3000), usd(60000)), -5_000_000n);
  assert.equal(hedgeSatoshis(1, -E8, usd(3000), usd(60000)), 5_000_000n);
  assert.equal(hedgeSatoshis(1, 100000001n, usd(3000), usd(60000)), -5_000_000n);
  // Exactly half a satoshi goes away from zero, whichever the side.
  assert.equal(hedgeSatoshis(1, 1n, 1n, 2n), -1n);
  assert.equal(hedgeSatoshis(1, -1n, 1n, 2n), 1n);
  assert.equal(hedgeSatoshis(1, 1n, 1n, 3n), 0n);
  assert.throws(() => hedgeSatoshis(0, E8, usd(1), usd(1)), RangeError);
  assert.throws(() => hedgeSatoshis(1, 0n, usd(1), usd(1)), RangeError);
});

test('the reference vectors of each scale: hedge, and both worths at entry and at exit', () => {
  for (const [id, q, pa, pb, endA, endB, hedge, worth] of [
    [1, -51293932454n, 6336877791157n, 14416456793846n, 25597535528n, 75614424545206n, 22546689942n, [3250433813888599n, 3250433813930852n, 13129982583621n, 17048549853635141n]],
    [7, 47269290536n, 8378832724327n, 39623259356760n, 2910391133493n, 30231365587479n, -99956814464125n, [39606147839875735807n, 39606147839875642116n, 13757212406247897753n, 30218310010247716852n]],
    [2, 27199778910n, 8370443113113n, 29520293116282n, 8552254772928n, 51190126267241n, -771246413979n, [227674202055405722n, 227674202055414514n, 232619439005633854n, 394802013147418343n]],
  ]) {
    assert.equal(hedgeSatoshis(id, q, pa, pb), hedge);
    assert.deepEqual([notionalUsd(id, q, pa), notionalUsd(0, hedge, pb), notionalUsd(id, -q, endA), notionalUsd(0, -hedge, endB)], worth);
  }
});

test('the two sides earn what the pair earns in BTC, within half a satoshi, in every market', () => {
  const r = sequence(2027010101n);
  for (let k = 0; k < 4800; k++) {
    const id = 1 + k % 24, unit = 10n ** BigInt(MARKETS[id].decimals);
    const q = r.between(1n, 10n ** 11n) * (r.chance(2) ? -1n : 1n);
    const [pa, pb] = [r.between(10n ** 7n, usd(100000)), r.between(usd(10000), usd(500000))];
    const [endA, endB] = [r.between(10n ** 6n, usd(100000)), r.between(usd(5000), usd(1000000))];
    const h = hedgeSatoshis(id, q, pa, pb);
    // |h / 1e8 + q pa / (unit pb)| <= 1/2 satoshi, cleared of its divisors.
    assert.ok(2n * abs(h * unit * pb + q * pa * E8) <= unit * pb, `hedge ${k}`);
    // The pair's own result, q/unit (endA/endB - pa/pb) endB, over the common divisor unit * pb * 1e8.
    const two = (q * (endA - pa) * E8 + h * (endB - pb) * unit) * pb;
    const pair = q * (endA * pb - pa * endB) * E8;
    assert.ok(2n * abs(two - pair) <= abs(endB - pb) * unit * pb, `result ${k}`);
  }
});

// ---- the implied book ----
const level = (price, size) => ({ price, size });
test('the book against BTC matches the two USD books by what each level is worth', () => {
  const eth = { bids: [level(usd(3000), E8)], asks: [level(usd(3001), E8), level(usd(3002), E8)] };
  const btc = { bids: [level(usd(60000), 6000000n), level(usd(59999), E8)], asks: [level(usd(60001), E8)] };
  const book = impliedBtcBook(1, eth, btc);
  assert.deepEqual(book.bids.map((l) => l.price), [4999916n]);                        // down
  assert.deepEqual(book.asks.map((l) => l.price), [5001667n, 5003334n, 5003417n]);    // up
  assert.deepEqual(book.asks.map((l) => l.depth), [3001n, 599n, 2403n].map((n) => n * E8 * E8));
  // The second ask is split where BTC's best bid runs out: 3600 USD, 3001 of them used.
  assert.deepEqual([book.asks[1].basePrice, book.asks[1].btcPrice, book.asks[2].btcPrice], [usd(3002), usd(60000), usd(59999)]);
  assert.equal(book.asks[1].size, 599n * E8 / 3002n);
  const fine = impliedBtcBook(1, eth, btc, { one: RATIO_ONE });
  assert.equal(fine.asks[0].price, 50016666667n);
  assert.equal(fine.bids[0].price, 49999166680n);
});

test('a level worth less than one USD atom is matched exactly too', () => {
  const book = impliedBtcBook(7, { bids: [], asks: [level(2n, 1n)] }, { bids: [level(3n, 1n), level(2n, 2n)], asks: [] });
  assert.equal(book.asks.length, 2);
  assert.equal(book.asks[0].depth, 3n);
  assert.equal(book.asks[0].price, 66666667n);
});

test('a book against BTC is never crossed and loses no worth, in every market', () => {
  const r = sequence(7n);
  for (let k = 0; k < 960; k++) {
    const id = 1 + k % 24, unit = 10n ** BigInt(MARKETS[id].decimals);
    const side = (from, step, n) => Array.from({ length: n }, (_, i) => level(from + BigInt(i) * step, r.between(1n, 10n ** 9n)));
    const bookOf = (mid) => ({ bids: side(mid, -(mid / 1000n), 4), asks: side(mid + mid / 1000n, mid / 1000n, 4) });
    const [a, b] = [bookOf(r.between(10n ** 7n, usd(9000))), bookOf(r.between(usd(20000), usd(200000)))];
    const book = impliedBtcBook(id, a, b);
    assert.ok(book.bids[0].price <= book.asks[0].price);
    for (const [out, x, y] of [[book.asks, a.asks, b.bids], [book.bids, a.bids, b.asks]]) {
      const sum = (ls, f) => ls.reduce((t, l) => t + f(l), 0n);
      const [wx, wy] = [sum(x, (l) => l.size * l.price * (E8 / unit)), sum(y, (l) => l.size * l.price)];
      assert.equal(sum(out, (l) => l.depth), wx < wy ? wx : wy);
      const up = out === book.asks;
      out.forEach((l, i) => {
        assert.ok(up ? l.price * l.btcPrice >= l.basePrice * E8 : l.price * l.btcPrice <= l.basePrice * E8);
        if (i) assert.ok(up ? l.price >= out[i - 1].price : l.price <= out[i - 1].price);
      });
    }
  }
});

test('a crossed or unsorted book gives no book against BTC', () => {
  const good = { bids: [level(usd(10), 1n)], asks: [level(usd(11), 1n)] };
  const crossed = { bids: [level(usd(12), 1n)], asks: [level(usd(11), 1n)] };
  const unsorted = { bids: [level(usd(9), 1n), level(usd(10), 1n)], asks: [] };
  for (const bad of [crossed, unsorted]) {
    assert.throws(() => impliedBtcBook(1, bad, good), /the book is/);
    assert.throws(() => impliedBtcBook(1, good, bad), /the book is/);
  }
  assert.throws(() => impliedBtcBook(0, good, good), RangeError);
  assert.deepEqual(impliedBtcBook(1, { bids: [], asks: [] }, good), { bids: [], asks: [] });
});

// ---- candles ----
const candle = (t, o, h, l, c, v = 1n) => ({ t, o: usd(o), h: usd(h), l: usd(l), c: usd(c), v });
test('candles against BTC: exact bodies, wicks that hold them', () => {
  const [a] = btcRatioCandles([candle(60, 3000, 3300, 2900, 3100, 9n)], [candle(60, 60000, 60500, 59000, 62000)], { one: RATIO_ONE });
  assert.equal(a.o, 50_000_000_000n);
  assert.equal(a.c, 50_000_000_000n);
  assert.equal(a.h, btcRatio(usd(3300), usd(60500), RATIO_ONE));
  assert.equal(a.l, btcRatio(usd(2900), usd(59000), RATIO_ONE));
  assert.deepEqual([a.t, a.v], [60, 9n]);
  // BTC's high outruns the market's: the ratio of the highs is the low one.
  const [b] = btcRatioCandles([candle(60, 100, 101, 100, 100)], [candle(60, 1000, 2000, 1000, 1000)]);
  assert.deepEqual([b.o, b.h, b.l, b.c], [10_000_000n, 10_000_000n, 5_050_000n, 10_000_000n]);
});
test('candles against BTC: a time BTC did not trade at takes its last close', () => {
  const eth = [candle(180, 30, 30, 30, 30), candle(0, 10, 10, 10, 10), candle(60, 20, 20, 20, 20)];
  const out = btcRatioCandles(eth, [candle(60, 100, 100, 100, 200)]);
  assert.deepEqual(out.map((c) => [c.t, c.o, c.c]), [[60, 20_000_000n, 10_000_000n], [180, 15_000_000n, 15_000_000n]]);
  const [, late] = btcRatioCandles([candle(60, 20, 20, 20, 20), candle(180, 30, 30, 30, 30)], [candle(60, 100, 300, 50, 200)]);
  assert.deepEqual([late.o, late.h, late.l, late.c], Array(4).fill(15_000_000n));
  assert.deepEqual(btcRatioCandles(eth, []), []);
});

// ---- the fee ----
test('a pair against BTC pays one fee of 2 bps, on the larger of its two worths', () => {
  const eth = fill(1, E8, usd(3000)), btc = fill(0, -5_000_000n, usd(60000));
  assert.equal(compositeFeeAtoms([eth, btc], { settleScale: 100n }), 600000n);         // 0.60 USDC of 3000
  assert.equal(compositeFeeAtoms([eth], { settleScale: 100n }), 600000n);              // the same as in USD
  assert.equal(compositeFeeAtoms([btc, eth]), 60000000n);                              // in either order
  assert.equal(compositeFeeAtoms([eth, fill(0, -1n, usd(60000))]), 60000000n);         // a token hedge saves nothing
  // Only the side that takes a price pays.
  for (const [a, b, want] of [[true, true, 600000n], [false, true, 600000n], [true, false, 600000n], [false, false, 0n]]) {
    assert.equal(compositeFeeAtoms([{ ...eth, aggressor: a }, { ...btc, aggressor: b }], { settleScale: 100n }), want);
  }
  assert.equal(compositeFeeAtoms([eth, { ...fill(0, -1n, usd(60000)), aggressor: true }].map((f, i) => ({ ...f, aggressor: !!i })), { settleScale: 100n }), 0n);
});
test('every other step pays for each market it changes', () => {
  const eth = fill(1, E8, usd(3000)), sol = fill(2, -1000000n, usd(150));
  const at = (...fills) => compositeFeeAtoms(fills, { settleScale: 100n });
  assert.equal(at(eth, fill(0, E8, usd(60000))), 12600000n);            // the same side
  assert.equal(at(eth, sol), 630000n);                                  // neither is BTC
  assert.equal(at(eth, fill(0, -E8, usd(60000)), sol), 12630000n);      // three markets
  assert.equal(at(fill(1, 1n, usd(499999) + 1n)), 1n);                  // a worth rounds up, a fee down
  assert.throws(() => at(), /one fill per market/);
  assert.throws(() => at(eth, eth), /one fill per market/);
  assert.throws(() => compositeFeeAtoms([eth], { feeBps: 1n }), RangeError);
  assert.throws(() => compositeFeeAtoms([eth], { settleScale: 10n }), RangeError);
});
test('the fee is the same whether the matched worth and the rest are split or not', () => {
  const r = sequence(99n);
  for (let k = 0; k < 4800; k++) {
    const id = 1 + k % 24, q = r.between(1n, 10n ** 11n), pa = r.between(10n ** 7n, usd(100000)), pb = r.between(usd(10000), usd(500000));
    const h = -hedgeSatoshis(id, q, pa, pb);
    if (!h) continue;
    // A close after both prices moved: the two worths no longer agree.
    const [endA, endB] = [r.between(10n ** 6n, usd(100000)), r.between(usd(5000), usd(1000000))];
    const settleScale = r.chance(2) ? 1n : 100n;
    const [x, y] = [notionalUsd(id, q, endA), notionalUsd(0, h, endB)];
    const matched = x < y ? x : y;
    assert.equal(compositeFeeAtoms([fill(id, -q, endA), fill(0, h, endB)], { settleScale }), (matched + abs(x - y)) / (5000n * settleScale));
  }
});

// ---- the account ----
const feed = (mark, more = {}) => ({ mark, twap: mark, funding: 0n, sessionOpen: true, ...more });
const empty = { settleBalance: 10_000_000_000n, settleScale: 100n, realizedPnl: 0n, aux: [], btcPledge: null, positions: [] };   // 10,000 USDC
const long = (marketId, size, entryPrice, entryFunding = 0n) => ({ marketId, size, entryPrice, entryFunding });

test('an account with nothing open is whole', () => {
  const h = portfolioHealth(empty, {});
  assert.deepEqual([h.equity, h.im, h.mm, h.available, h.healthBps, h.leverageE2, h.distanceBps, h.liquidatable], [usd(10000), 0n, 0n, usd(10000), 10000n, 0n, null, false]);
});
test('equity, margin, leverage and health of positions held together', () => {
  const account = { ...empty, realizedPnl: usd(50), positions: [long(0, -5_000_000n, usd(60000)), long(1, 10n * E8, usd(3000))] };
  const h = portfolioHealth(account, { 0: feed(usd(61000)), 1: feed(usd(3100)) });
  assert.equal(h.unrealizedPnl, usd(1000) - usd(50));
  assert.equal(h.totalPnl, usd(1000));
  assert.equal(h.equity, usd(11000));
  assert.equal(h.notional, usd(34050));
  assert.equal(h.im, usd(1240) + 76_25000000n);      // 4% of 31,000 and 2.5% of 3,050
  assert.equal(h.mm, usd(620) + 38_12500000n);
  assert.equal(h.available, h.equity - h.im);
  assert.equal(h.leverageE2, 310n);
  assert.equal(h.healthBps, 10000n - ceilDiv(h.mm * 10000n, h.equity));
  assert.equal(h.liquidatable, false);
});
test('funding is counted with the price, floored once', () => {
  const p = long(1, E8, usd(3000));
  assert.equal(positionPnl(p, usd(3100), usd(1) * FUNDING_ONE), usd(99));
  assert.equal(positionPnl({ ...p, size: -E8 }, usd(3100), usd(1) * FUNDING_ONE), -usd(99));
  assert.equal(positionPnl({ ...p, size: 1n }, usd(3000), 1n), -1n);
  assert.equal(positionPnl({ ...p, size: -1n }, usd(3000), 1n), 0n);
});
test('a closed session doubles what opening asks for and leaves what keeping asks for', () => {
  const account = { ...empty, positions: [long(9, 1_000_000n, usd(300))] };
  const [open, shut] = [true, false].map((sessionOpen) => portfolioHealth(account, { 9: feed(usd(300), { sessionOpen }) }));
  assert.deepEqual([open.im, shut.im], [usd(15), usd(30)]);
  assert.equal(open.mm, shut.mm);
  assert.deepEqual(collarOf(usd(300), 500), { low: usd(285), high: usd(315) });
  assert.deepEqual(collarOf(101n, 500), { low: 96n, high: 106n });          // inwards
  assert.deepEqual(collarOf(usd(300), 0), { low: usd(300), high: usd(300) });
});
test('locked bitcoin counts at 90% to open and 95% to keep, and not at all once its credit ends', () => {
  const at = (creditActive) => portfolioHealth({ ...empty, settleBalance: 0n, btcPledge: { sats: E8 / 2n, creditActive } }, { 0: feed(usd(60000)) });
  assert.deepEqual([at(true).equity, at(true).initEquity, at(true).maintEquity], [usd(30000), usd(27000), usd(28500)]);
  assert.equal(at(false).equity, 0n);
  const aux = portfolioHealth({ ...empty, settleBalance: 0n, aux: [{ marketId: 3, balance: 1000n * E8, initBps: 5000n, maintBps: 7500n }] }, { 3: feed(E8 / 5n) });
  assert.deepEqual([aux.equity, aux.initEquity, aux.maintEquity], [usd(200), usd(100), usd(150)]);
});
test('the liquidation price is where maintenance margin stops being covered', () => {
  const cases = [
    { ...empty, positions: [long(1, 20n * E8, usd(3000))] },
    { ...empty, positions: [long(1, -20n * E8, usd(3000))] },
    { ...empty, positions: [long(9, 150_000_000n, usd(300)), long(20, -2_000_000n, usd(4000))] },
    { ...empty, settleBalance: 0n, btcPledge: { sats: E8, creditActive: true }, positions: [long(0, E8, usd(60000)), long(1, 5n * E8, usd(3000))] },
  ];
  const feeds = { 0: feed(usd(60000)), 1: feed(usd(3000)), 9: feed(usd(300)), 20: feed(usd(4000)) };
  for (const account of cases) {
    const h = portfolioHealth(account, feeds);
    assert.equal(h.liquidatable, false);
    assert.ok(h.distanceBps > 0n && h.distanceBps <= 10000n);
    const risky = h.liquidation.filter((l) => l.price != null);
    assert.ok(risky.length);
    for (const l of risky) {
      const mark = feeds[l.marketId].mark, out = l.price < mark ? -1n : 1n;
      const atPrice = (p) => portfolioHealth(account, { ...feeds, [l.marketId]: feed(p) }).liquidatable;
      assert.equal(atPrice(l.price - out * 1000n), false, 'a thousandth of a cent before it');
      assert.equal(atPrice(l.price + out * 1000n), true, 'and after it');
      assert.equal(l.distanceBps, abs(l.price - mark) * 10000n / mark);
    }
  }
});
test('the liquidation price is never further than marginAt puts it, whatever the roundings', () => {
  // Prices of a few hundred atoms, so that every one from the price now outwards can be counted.
  const r = sequence(4242n);
  let found = 0, none = 0;
  for (let k = 0; k < 240; k++) {
    const id = [7, 2, 0][k % 3], mark = r.between(50n, 400n), unit = 10n ** BigInt(MARKETS[id].decimals);
    const size = r.between(1n, r.chance(2) ? 3n * unit : 60n * unit) * (r.chance(2) ? -1n : 1n);
    const account = {
      ...empty, settleScale: 1n, settleBalance: r.between(0n, 3000n), positions: [long(id, size, r.between(50n, 400n), r.between(0n, 9n))],
      aux: r.chance(2) ? [{ marketId: id, balance: r.between(1n, 2n * unit), initBps: 5000n, maintBps: 7777n }] : [],
      btcPledge: id === 0 && r.chance(2) ? { sats: r.between(1n, E8), creditActive: true } : null,
    };
    const slackAt = (p) => { const h = portfolioHealth(account, { [id]: feed(p, { funding: 5n }) }); return h.maintEquity - h.mm; };
    if (slackAt(mark) <= 0n) continue;
    const { price: at, distanceBps } = portfolioHealth(account, { [id]: feed(mark, { funding: 5n }) }).liquidation.find((l) => l.marketId === id);
    if (at == null) {
      none++;
      for (let p = 1n; p <= mark; p++) assert.ok(slackAt(p) >= 0n, `${k}: no liquidation price, yet short at ${p}`);
      continue;
    }
    found++;
    const way = at < mark ? -1n : 1n;
    // Far prices are sampled; the last 100 before the reported one are all counted.
    const step = abs(at - mark) > 200n ? abs(at - mark) / 100n : 1n;
    for (let p = mark; p !== at && (at - p) * way > 0n; p += way * step) assert.ok(slackAt(p) >= 0n, `${k}: short at ${p}, before ${at}`);
    for (let n = 1n; n <= 100n && n < abs(at - mark); n++) assert.ok(slackAt(at - way * n) >= 0n, `${k}: short ${n} before ${at}`);
    // Nor is it needlessly near: no more than the roundings themselves are left there.
    assert.ok(slackAt(at) < 4n, `${k}: ${slackAt(at)} left at ${at}`);
    assert.equal(distanceBps, abs(at - mark) * 10000n / mark);
  }
  assert.ok(found > 60 && none > 20, `${found} found, ${none} none`);
});
test('a margin within a rounding of its end is at its liquidation price', () => {
  const account = { ...empty, settleScale: 1n, positions: [long(1, E8, usd(3000))] };
  const at = (settleBalance) => portfolioHealth({ ...account, settleBalance }, { 1: feed(usd(3000)) }).liquidation[0];
  assert.deepEqual(at(usd(60) + 1n), { marketId: 1, price: usd(3000), distanceBps: 0n });       // 2% of 3,000, and one atom
  assert.ok(at(usd(60) + 10n).price < usd(3000));
});
test('a position no price can end has no liquidation price', () => {
  const h = portfolioHealth({ ...empty, positions: [long(1, E8, usd(3000))] }, { 1: feed(usd(3000)) });
  assert.deepEqual(h.liquidation, [{ marketId: 1, price: null, distanceBps: null }]);
  assert.equal(h.distanceBps, null);
});
test('liquidation takes both the price now and the average of the last minute', () => {
  const account = { ...empty, settleBalance: 1_000_000_000n, positions: [long(1, 10n * E8, usd(3000))] };     // 1,000 USDC
  const at = (mark, twap) => portfolioHealth(account, { 1: feed(usd(mark), { twap: usd(twap) }) });
  assert.deepEqual([[2960, 2960], [2950, 2990], [2990, 2950], [2950, 2950]].map(([m, t]) => at(m, t).liquidatable), [false, false, false, true]);
  assert.equal(at(2940, 2940).healthBps, 0n);
  assert.equal(at(2800, 2800).leverageE2, null);     // no equity left
  assert.throws(() => portfolioHealth(account, {}), /no price for ETH-USD/);
});

test('fills move the account as the reference does: open, half close, increase, reverse', () => {
  const feeds = { 1: feed(usd(3000)) };
  const a = applyFills(empty, [fill(1, E8, usd(3000))], feeds);
  assert.deepEqual([a.fee, a.increases, a.account.settleBalance], [600000n, true, empty.settleBalance - 600000n]);
  feeds[1] = feed(usd(3100), { funding: usd(1) * FUNDING_ONE });
  const b = applyFills(a.account, [fill(1, -E8 / 2n, usd(3100), false)], feeds);
  assert.deepEqual([b.fee, b.increases, b.account.realizedPnl, b.account.positions[0].entryPrice], [0n, false, 4950000000n, usd(3000)]);
  const c = applyFills(b.account, [fill(1, E8 / 2n, usd(3100), false)], feeds);
  assert.deepEqual([c.account.realizedPnl, c.account.positions], [9900000000n, [long(1, E8, usd(3100), usd(1) * FUNDING_ONE)]]);
  const d = applyFills(c.account, [fill(1, -2n * E8, usd(3000), false)], feeds);
  assert.deepEqual([d.increases, d.account.realizedPnl, d.account.positions[0].size], [true, -E8, -E8]);
  assert.equal(empty.positions.length, 0);
});
test('a pair against BTC opens and closes in one step each, its hedges in one position', () => {
  const feeds = { 0: feed(usd(60000)), 1: feed(usd(3000)), 2: feed(usd(150)) };
  const q = 100000001n;
  const a = applyFills(empty, [fill(1, q, usd(3000)), fill(0, hedgeSatoshis(1, q, usd(3000), usd(60000)), usd(60000))], feeds);
  assert.deepEqual(a.account.positions, [long(0, -5000000n, usd(60000)), long(1, q, usd(3000))]);
  assert.equal(a.fee, 600000n);
  const b = applyFills(a.account, [fill(2, 1000000n, usd(150), false), fill(0, -250000n, usd(60000))], feeds);
  assert.equal(b.account.positions[0].size, -5250000n);
  assert.equal(b.fee, 30000n);
  const c = applyFills(a.account, [fill(0, 5000000n, usd(61000)), fill(1, -q, usd(3100))], feeds);
  assert.deepEqual([c.account.positions, c.account.realizedPnl, c.fee, c.increases], [[], 5000000100n, 620000n, false]);
});

test('a step reduces only when every one of its fills does', () => {
  const held = [long(0, -5_800_000n, usd(100000)), long(1, 2n * E8, usd(2900))];
  for (const [delta, want] of [[-E8, true], [-2n * E8, true], [-2n * E8 - 1n, false], [1n, false], [0n, false]]) assert.equal(reducesPosition(held[1], delta), want);
  assert.equal(reducesPosition(undefined, -1n), false);
  const pair = (q) => [fill(1, -q, usd(3000)), fill(0, hedgeSatoshis(1, -q, usd(3000), usd(100000)), usd(100000))];
  assert.equal(reducesOnly(held, pair(E8)), true);
  // Two ETH are worth 0.06 BTC now: the whole of them would leave 0.002 BTC long.
  assert.equal(reducesOnly(held, pair(2n * E8)), false);
  assert.equal(reducesOnly(held, [fill(1, -2n * E8, usd(3000))]), true);
  assert.equal(reducesOnly([held[1]], pair(E8)), false);
  for (const fills of [pair(E8), pair(2n * E8)]) {
    assert.equal(applyFills({ ...empty, positions: held }, fills, { 0: feed(usd(100000)), 1: feed(usd(3000)) }).increases, !reducesOnly(held, fills));
  }
});

// ---- an order before it is sent ----
const books = {
  base: { bids: [level(usd(2999), E8), level(usd(2998), E8)], asks: [level(usd(3001), E8), level(usd(3003), E8)] },
  btc: { bids: [level(usd(60000), 10n * E8)], asks: [level(usd(60010), 10n * E8)] },
};
test('a market order is priced through the book, its average against it', () => {
  const ask = (side, size, pricedIn = 'USD') => quoteOrder({ marketId: 1, pricedIn, side, size, books });
  const buy = ask('buy', 2n * E8);
  assert.deepEqual([buy.basePrice, buy.filled, buy.short, buy.notional, buy.ratio], [usd(3002), 2n * E8, false, usd(6004), null]);
  assert.deepEqual(buy.fills, [fill(1, 2n * E8, usd(3002))]);
  const sell = ask('sell', 3n * E8);
  assert.deepEqual([sell.filled, sell.short, sell.basePrice], [2n * E8, true, usd(2998) + E8 / 2n]);
  const pair = ask('buy', 2n * E8, 'BTC');
  assert.equal(pair.btcPrice, usd(60000));
  assert.deepEqual(pair.fills[1], fill(0, -10006667n, usd(60000)));
  assert.equal(pair.ratio, ceilDiv(usd(3002) * RATIO_ONE, usd(60000)));
  assert.equal(compositeFeeAtoms(pair.fills, { settleScale: 100n }), 1200800n);
  assert.equal(quoteOrder({ marketId: 1, pricedIn: 'USD', side: 'buy', size: 1n, books: { base: { bids: [], asks: [] } } }), null);
  // Not enough BTC on the other side: no price, rather than one for part of it.
  const thin = { ...books, btc: { bids: [level(usd(60000), 1n)], asks: [] } };
  assert.equal(quoteOrder({ marketId: 1, pricedIn: 'BTC', side: 'buy', size: E8, books: thin }), null);
});
test('the price limit of a market order is rounded towards the best price and never past it', () => {
  assert.equal(slippageCap(usd(3000), true, 100n), usd(3030));
  assert.equal(slippageCap(usd(3000), false, 100n), usd(2970));
  assert.deepEqual([slippageCap(150n, true, 100n), slippageCap(150n, false, 100n), slippageCap(1n, true, 100n), slippageCap(1n, false, 100n)], [151n, 149n, 1n, 1n]);
});
test('a market order takes nothing past its price limit, and is counted without it', () => {
  const deep = {
    base: { bids: [level(usd(2999), E8), level(usd(2900), 9n * E8)], asks: [level(usd(3000), E8), level(usd(3030), E8), level(usd(3031), 9n * E8)] },
    btc: { bids: [level(usd(60000), 10n * E8)], asks: [level(usd(60000), 10n * E8)] },
  };
  const ask = (side, size, cap, pricedIn = 'USD', from = deep) => quoteOrder({ marketId: 1, pricedIn, side, size, cap, books: from });
  const buy = ask('buy', 5n * E8, slippageCap(usd(3000), true, 100n));
  assert.deepEqual([buy.filled, buy.short, buy.basePrice, buy.notional], [2n * E8, true, usd(3015), usd(6030)]);     // the limit itself is taken
  assert.equal(compositeFeeAtoms(buy.fills, { settleScale: 100n }), 1206000n);
  const sell = ask('sell', 5n * E8, slippageCap(usd(2999), false, 100n));
  assert.deepEqual([sell.filled, sell.short, sell.basePrice], [E8, true, usd(2999)]);
  assert.equal(ask('buy', 5n * E8, null).filled, 5n * E8);
  assert.equal(ask('buy', E8, usd(2999)), null);
  // The margin and the liquidation price are those of what is filled.
  const feeds = { 1: feed(usd(3000)) }, small = { ...empty, settleBalance: 500_000_000n };
  const after = (q) => portfolioHealth(applyFills(small, q.fills, feeds).account, feeds);
  assert.deepEqual(after(buy), after(ask('buy', 2n * E8, null)));
  assert.notDeepEqual(after(buy), after(ask('buy', 5n * E8, null)));

  // Against BTC the limit is a price in BTC: here it is reached by the market's asks, then by BTC's bids.
  const cap = slippageCap(RATIO_ONE / 20n, true, 100n);
  const pair = ask('buy', 5n * E8, cap, 'BTC');
  assert.deepEqual([pair.filled, pair.short, pair.basePrice, pair.btcPrice, pair.fills[1].delta], [2n * E8, true, usd(3015), usd(60000), -10_050_000n]);
  const thin = { ...deep, btc: { bids: [level(usd(60000), 2_500_000n), level(usd(59000), 10n * E8)], asks: [] } };
  const half = ask('buy', 5n * E8, cap, 'BTC', thin);
  assert.deepEqual([half.filled, half.short, half.btcPrice, half.fills[1].delta], [E8 / 2n, true, usd(60000), -2_500_000n]);
});
test('a capped order against BTC fills what the two books hold within the limit, to the atom', () => {
  const r = sequence(77n);
  let short = 0, whole = 0;
  for (let k = 0; k < 960; k++) {
    const id = 1 + k % 24, fine = E8 / 10n ** BigInt(MARKETS[id].decimals), buy = r.chance(2);
    const side = (from, step) => Array.from({ length: 5 }, (_, i) => level(from + BigInt(i) * step, r.between(10n ** 6n, 10n ** 9n)));
    const bookOf = (mid) => ({ bids: side(mid, -(mid / 300n)), asks: side(mid + mid / 1000n, mid / 300n) });
    const from = { base: bookOf(r.between(usd(1), usd(9000))), btc: bookOf(r.between(usd(20000), usd(200000))) };
    const implied = impliedBtcBook(id, from.base, from.btc, { one: RATIO_ONE })[buy ? 'asks' : 'bids'];
    const cap = slippageCap(implied[0].price, buy, 100n), size = r.between(10n ** 6n, r.chance(2) ? 10n ** 8n : 10n ** 10n);
    const q = quoteOrder({ marketId: id, pricedIn: 'BTC', side: buy ? 'buy' : 'sell', size, cap, books: from });
    const within = implied.filter((l) => (buy ? l.price <= cap : l.price >= cap));
    const held = within.reduce((t, l) => t + l.depth, 0n);
    const levels = buy ? from.base.asks : from.base.bids;
    const worthOf = (n) => levels.reduce(([left, sum], l) => { const t = left < l.size ? left : l.size; return [left - t, sum + t * l.price * fine]; }, [n, 0n])[1];
    assert.ok(worthOf(q.filled) <= held, `${k}: past the limit`);
    assert.equal(q.short, q.filled < size);
    if (q.short) { short++; assert.ok(worthOf(q.filled + 1n) > held || q.filled === levels.reduce((t, l) => t + l.size, 0n), `${k}: less than it holds`); } else whole++;
  }
  assert.ok(short > 100 && whole > 100, `${short} short, ${whole} whole`);
});
test('a limit order is priced at its limit, in USD or in BTC', () => {
  const inUsd = quoteOrder({ marketId: 1, pricedIn: 'USD', side: 'buy', size: E8, limit: usd(2900), books });
  assert.deepEqual([inUsd.basePrice, inUsd.notional], [usd(2900), usd(2900)]);
  const inBtc = quoteOrder({ marketId: 1, pricedIn: 'BTC', side: 'sell', size: E8, limit: RATIO_ONE / 20n, books });
  assert.deepEqual([inBtc.basePrice, inBtc.fills[1].delta], [usd(60010) / 20n, 5_000_000n]);
  assert.throws(() => quoteOrder({ marketId: 1, pricedIn: 'BTC', side: 'buy', size: 1n, limit: 1n, books }), RangeError);
});
test('the margin of an order follows the leverage chosen, never under the market\'s own', () => {
  const rate = (marketId, pricedIn, leverage, sessionOpen) => marginRateBps({ marketId, pricedIn, leverage, sessionOpen });
  assert.equal(rate(1, 'USD', 5), 2000n);
  assert.equal(rate(1, 'USD', 25), 400n);
  assert.equal(rate(1, 'BTC', 25), 650n);          // BTC's own 2.5% with it
  assert.equal(rate(10, 'USD', 15), 667n);
  assert.equal(rate(9, 'USD', 20, false), 1000n);
  const most = sizeForMargin(1, usd(10000), 2000n, usd(3000));
  const spent = (q) => notionalUsd(1, q, usd(3000)) * 2002n / 10000n;
  assert.ok(spent(most) <= usd(10000) && usd(10000) - spent(most) < usd(1) / 100n);
  assert.equal(sizeForMargin(1, -1n, 2000n, usd(3000)), 0n);
});

// ---- figures in words ----
test('figures are written exactly, whatever their size', () => {
  assert.equal(formatFixed(123456789012345678901n, 8, 2), '1,234,567,890,123.46');
  assert.equal(formatFixed(-150n, 2), '-1.50');
  assert.equal(formatFixed(-4n, 1, 0), '0');
  assert.equal(formatFixed(5n, 1, 0), '1');
  assert.equal(formatFixed(1n, 8), '0.00000001');
  assert.equal(formatFixed(12n, 0, 2), '12.00');
  assert.equal(plainFixed(150000000n, 8), '1.5');
  assert.equal(plainFixed(1000n * E8, 8), '1000');
  assert.equal(plainFixed(100n, 0), '100');
});
