// What the perpetuals read from a relay and a wallet: what does not read as a whole number is
// left out, and an account is refused whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFeeds, parseBook, parseCandles, parseTrades, parseAccount, fetchFeeds, fetchBtcFeeds, btcFeed, fetchCandles, fetchTrades } from '../shared/perp-feed.js';

const bad = ['1.5', '-1', '0', '', ' 1', '1e3', '0x10', 1.5, NaN, null, undefined, {}, '9'.repeat(41)];

test('markets: exact figures, and only those of the catalog', () => {
  const feeds = parseFeeds({ markets: [
    { market_id: 1, mark: '300000000001', twap60: '299999999999', funding: '-5', funding_rate_e8: '-12', volume_usd_24h: '7', session_open: true },
    { market_id: 25, mark: '1' }, { market_id: '1', mark: '1' }, null, { market_id: 2 },
  ] });
  assert.deepEqual(Object.keys(feeds), ['1']);
  assert.deepEqual([feeds[1].mark, feeds[1].twap, feeds[1].funding, feeds[1].fundingRateE8, feeds[1].volumeUsd, feeds[1].open24h],
    [300000000001n, 299999999999n, -5n, -12n, 7n, null]);
  for (const mark of bad) assert.deepEqual(parseFeeds({ markets: [{ market_id: 1, mark }] }), {}, String(mark));
  for (const j of [null, {}, { markets: {} }, 'x']) assert.deepEqual(parseFeeds(j), {});
});
test('markets: a session is open only when the relay says so', () => {
  const open = (session_open) => parseFeeds({ markets: [{ market_id: 9, mark: '1', session_open }] })[9].sessionOpen;
  assert.deepEqual([open(true), open(undefined), open('true'), open(1)], [true, false, false, false]);
});
test('a book: the best prices first, and no level that does not read', () => {
  const l = (price, size) => ({ price, size });
  const book = parseBook({ bids: [l('98', '1'), l('99', '2'), ...bad.map((x) => l(x, '1'))], asks: [l('102', '1'), l('101', '3'), ...bad.map((x) => l('1', x))] });
  assert.deepEqual(book, { bids: [{ price: 99n, size: 2n }, { price: 98n, size: 1n }], asks: [{ price: 101n, size: 3n }, { price: 102n, size: 1n }] });
  for (const j of [null, {}, { bids: [] }, { bids: [], asks: {} }]) assert.throws(() => parseBook(j));
});
test('candles by time, trades newest first', () => {
  const c = (t, o = '1') => ({ t, o, h: '2', l: '1', c: '2', v: '3' });
  assert.deepEqual(parseCandles({ candles: [c(120), c(60), c(180, '0'), c('60'), c(-1)] }).map((x) => x.t), [60, 120]);
  const t = (ts, price = '5') => ({ ts, price, size: '1', side: 'sell' });
  assert.deepEqual(parseTrades({ trades: [t(1), t(3), t(2), t(4, '1.5')] }).map((x) => [x.ts, x.price, x.side]), [[3, 5n, 'sell'], [2, 5n, 'sell'], [1, 5n, 'sell']]);
});
test('an account reads whole or not at all', () => {
  const good = () => ({
    settle: { ticker: 'USDC', decimals: 6, balance: '1000' }, btc_pledge: { sats: '50', credit_active: true },
    positions: [{ market_id: 1, size: '-3', entry_price: '9' }, { market_id: 0, size: '0', entry_price: '9' }],
    orders: [{ order: 'a', market_id: 1, priced_in: 'BTC', side: 'sell', size: '4', price: '6' }],
  });
  const a = parseAccount(good());
  assert.deepEqual([a.settleBalance, a.settleScale, a.realizedPnl, a.btcPledge.sats], [1000n, 100n, 0n, 50n]);
  assert.deepEqual(a.positions, [{ marketId: 1, size: -3n, entryPrice: 9n, entryFunding: 0n }]);
  const breaks = [
    (j) => { j.settle.decimals = 7; }, (j) => { j.settle.balance = '1.5'; }, (j) => { delete j.settle; },
    (j) => { j.positions[0].market_id = 99; }, (j) => { j.positions[0].size = '1.5'; }, (j) => { j.positions[0].entry_price = '0'; },
    (j) => { j.positions.push({ market_id: 1, size: '1', entry_price: '9' }); }, (j) => { j.btc_pledge.sats = '-1'; }, (j) => { j.orders[0].size = '0'; },
  ];
  for (const f of breaks) { const j = good(); f(j); assert.throws(() => parseAccount(j), undefined, String(f)); }
  assert.throws(() => parseAccount(null));
});

const MOST = 10n ** 16n, over = String(MOST + 1n);
test('a price or a size over 10^16 is not read', () => {
  const l = (price, size) => ({ price: String(price), size: String(size) });
  assert.deepEqual(parseBook({ bids: [l(1, MOST), l(1, over)], asks: [l(MOST, 1), l(over, 1)] }), { bids: [{ price: 1n, size: MOST }], asks: [{ price: MOST, size: 1n }] });
  assert.equal(parseFeeds({ markets: [{ market_id: 1, mark: String(MOST) }] })[1].mark, MOST);
  for (const more of [{ mark: over }, { mark: '1', twap60: over }, { mark: '1', high_24h: over }]) assert.deepEqual(parseFeeds({ markets: [{ market_id: 1, ...more }] }), {});
  assert.deepEqual(parseCandles({ candles: [{ t: 1, o: '1', h: over, l: '1', c: '1', v: '1' }] }), []);
  const t = (price, size) => ({ ts: 1, price, size, side: 'buy' });
  assert.equal(parseTrades({ trades: [t('1', String(MOST)), t(over, '1'), t('1', over)] }).length, 1);
  const account = (size, entry_price = '1') => parseAccount({ settle: { decimals: 6, balance: '1' }, positions: [{ market_id: 1, size, entry_price }] });
  assert.equal(account(String(-MOST)).positions[0].size, -MOST);
  for (const args of [[over], ['-' + over], ['1', over]]) assert.throws(() => account(...args), /too large/);
});
test('a crossed book is refused; one whose best prices meet is not', () => {
  const book = (bid, ask) => parseBook({ bids: [{ price: '1', size: '1' }, { price: bid, size: '1' }], asks: [{ price: '900', size: '1' }, { price: ask, size: '1' }] });
  assert.throws(() => book('101', '100'), /crossed/);
  assert.equal(book('100', '100').bids[0].price, 100n);
  assert.deepEqual(parseBook({ bids: [{ price: '5', size: '1' }], asks: [] }).asks, []);
});
test('a trade of no known side is left out, not taken for a buy', () => {
  const sides = ['buy', 'sell', 'BUY', 'short', '', null, undefined, 1];
  assert.deepEqual(parseTrades({ trades: sides.map((side, i) => ({ ts: i + 1, price: '1', size: '1', side })) }).map((t) => t.side), ['sell', 'buy']);
});
test('an account whose lists are not lists, or whose weights are not shares, is refused', () => {
  const good = () => ({
    settle: { ticker: 'USDC', decimals: 6, balance: '1000' }, positions: [], btc_pledge: null,
    collateral: [{ market_id: 3, balance: '5', init_bps: 0, maint_bps: '10000' }], orders: [{ order: 'a', market_id: 1, priced_in: 'USD', side: 'buy', size: '4', price: '6' }],
  });
  assert.deepEqual(parseAccount(good()).aux, [{ marketId: 3, balance: 5n, initBps: 0n, maintBps: 10000n }]);
  for (const key of ['positions', 'collateral', 'orders']) {
    for (const value of [null, {}, 'x', 0, false, [null]]) assert.throws(() => parseAccount({ ...good(), [key]: value }), undefined, `${key}: ${JSON.stringify(value)}`);
  }
  const { collateral, orders, ...bare } = good();
  assert.deepEqual([parseAccount(bare).aux, parseAccount(bare).orders], [[], []]);
  const { positions, ...blind } = good();
  assert.throws(() => parseAccount(blind), /not a list/);
  for (const value of [{}, 'x', false, 0]) assert.throws(() => parseAccount({ ...good(), btc_pledge: value }));
  for (const [key, value] of [['init_bps', 10001], ['maint_bps', '10001'], ['init_bps', -1], ['maint_bps', '-1'], ['init_bps', undefined]]) {
    const j = good(); j.collateral[0][key] = value;
    assert.throws(() => parseAccount(j), undefined, `${key}: ${value}`);
  }
  const j = good(); j.orders[0].side = 'hold';
  assert.throws(() => parseAccount(j), /not a side/);
});

const btcUnit = { priced_in: 'BTC', price_decimals: 12 };
const candle = (price) => ({ t: 60, o: price, h: price, l: price, c: price, v: '3' });
const trade = (price) => ({ ts: 60, price, size: '3', side: 'sell' });
const usdMarkets = [
  { market_id: 0, mark: '10000000000000', session_open: true },
  { market_id: 1, mark: '300000000000', session_open: true },
  { market_id: 2, mark: '10000000000', session_open: false },
];

function mockFeed(t, answer, markets = usdMarkets) {
  const paths = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const { pathname, search, searchParams } = new URL(url);
    const path = pathname.split('/v1/perp/')[1];
    paths.push(path + search);
    if (searchParams.has('priced_in')) {
      const result = answer(path);
      return typeof result === 'number' ? new Response(null, { status: result }) : Response.json(result);
    }
    if (path === 'markets') return Response.json({ markets });
    const price = markets[Number(path.split('/')[1])].mark;
    return Response.json({ candles: [candle(price)], trades: [trade(price)] });
  });
  return paths;
}

test('BTC markets, candles and trades use their own prices and keep USD marks separate', async (t) => {
  const paths = mockFeed(t, () => ({
    ...btcUnit, market_id: 1, interval: 60,
    markets: [{ market_id: 1, mark: '31000000000', high_24h: '34000000000', session_open: true, halted: true }],
    candles: [candle('32000000000')], trades: [trade('33000000000')],
  }));
  const usd = await fetchFeeds(), btc = await fetchBtcFeeds();
  const pair = btcFeed(1, usd, btc);
  assert.deepEqual([pair.mark, pair.high24h, pair.halted, usd[1].mark], [31000000000n, 34000000000n, true, 300000000000n]);
  assert.equal(btcFeed(2, usd, btc).mark, 1000000000n);
  assert.equal(btcFeed(0, usd, btc), null);
  assert.equal((await fetchCandles(1, 60, 2, 'BTC'))[0].c, 32000000000n);
  assert.equal((await fetchTrades(1, 1, 'BTC'))[0].price, 33000000000n);
  assert.deepEqual(paths, ['markets', 'markets?priced_in=BTC', 'market/1/candles?interval=60&limit=2&priced_in=BTC', 'market/1/trades?limit=1&priced_in=BTC']);
});

test('a reported BTC pair respects a closure or halt on either USD leg', () => {
  const usd = parseFeeds({ markets: usdMarkets });
  const btc = parseFeeds({ markets: [{ market_id: 1, mark: '31000000000', session_open: true }] });
  for (const id of [0, 1]) {
    const closed = btcFeed(1, { ...usd, [id]: { ...usd[id], sessionOpen: false } }, btc);
    assert.equal(closed.sessionOpen, false);
    const halted = btcFeed(1, { ...usd, [id]: { ...usd[id], halted: true } }, btc);
    assert.equal(halted.halted, true);
  }
  assert.deepEqual(btcFeed(1, usd, btc), btc[1]);
});

test('BTC fallback omits ratios rounded to zero or above the price limit', async (t) => {
  const markets = [{ market_id: 0, mark: '10000000000000000' }, { market_id: 1, mark: '1' }];
  mockFeed(t, () => ({}), markets);
  for (const [base, btc] of [['1', '10000000000000000'], ['10000000000000000', '1']]) {
    markets[0].mark = btc;
    markets[1].mark = base;
    assert.equal(btcFeed(1, await fetchFeeds(), {}), null);
    assert.deepEqual(await fetchCandles(1, 60, 2, 'BTC'), []);
    assert.equal((await fetchTrades(1, 1, 'BTC'))[0].price, null);
  }
});

for (const reply of [400, 404, 503, 'empty', 'ignored', 'USD', 'wrong scale']) {
  test(`BTC prices fall back to both USD markets for a relay response of ${reply}`, async (t) => {
    const paths = mockFeed(t, () => {
      if (typeof reply === 'number') return reply;
      if (reply === 'empty') return { ...btcUnit, market_id: 1, interval: 60, markets: [], candles: [], trades: [] };
      const unit = reply === 'ignored' ? {} : { priced_in: reply === 'USD' ? 'USD' : 'BTC', price_decimals: 8 };
      return { ...unit, market_id: 1, interval: 60, markets: usdMarkets, candles: [candle('123')], trades: [trade('456')] };
    });
    const usd = await fetchFeeds(), btc = await fetchBtcFeeds();
    assert.equal(btcFeed(1, usd, btc).mark, 30000000000n);
    assert.equal((await fetchCandles(1, 60, 2, 'BTC'))[0].c, 30000000000n);
    assert.equal((await fetchTrades(1, 1, 'BTC'))[0].price, 30000000000n);
    assert.equal(paths.filter((p) => p.includes('priced_in=BTC')).length, 3);
  });
}
