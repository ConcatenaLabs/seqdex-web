// What the perpetuals read from a relay and a wallet: what does not read as a whole number is
// left out, and an account is refused whole.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFeeds, parseBook, parseCandles, parseTrades, parseAccount } from '../shared/perp-feed.js';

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
