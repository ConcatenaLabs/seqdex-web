import { test } from 'node:test';
import assert from 'node:assert/strict';
import { orient, mergeBook, rowOf, remaindersOf, priceAtoms, amountAtoms, estimate, bookIncludesResting } from '../shared/market-book.js';

const G = 'aa'.repeat(32), U = 'bb'.repeat(32), S = 'cc'.repeat(32);
const tick = { [G]: 'GOLD', [U]: 'USDX', [S]: 'tSEQ', BTC: 'BTC' };
const tickerOf = (h) => tick[h] || h;

test("a pair has the wallets' one orientation: BTC, then the fiat stablecoins, quote", () => {
  assert.deepEqual(orient(U, G, tickerOf), { base: G, quote: U });
  assert.deepEqual(orient('BTC', G, tickerOf), { base: G, quote: 'BTC' });
  assert.deepEqual(orient(U, 'BTC', tickerOf), { base: U, quote: 'BTC' });
  // The Sequence token is one asset among equals: USDX quotes it, as it quotes GOLD.
  assert.deepEqual(orient(S, U, tickerOf), { base: S, quote: U });
  // EURX quotes everything but BTC and USDX.
  const E = 'ee'.repeat(32);
  const t2 = (h) => (h === E ? 'EURX' : tickerOf(h));
  assert.deepEqual(orient(E, G, t2), { base: G, quote: E });
  assert.deepEqual(orient(E, U, t2), { base: E, quote: U });
  // The bridged stablecoins quote too: tSEQ / USDC.e, GOLD / EURC.e.
  const C = '11'.repeat(32), D = '12'.repeat(32);
  const t3 = (h) => (h === C ? 'USDC.e' : h === D ? 'EURC.e' : tickerOf(h));
  assert.deepEqual(orient(C, S, t3), { base: S, quote: C });
  assert.deepEqual(orient(D, G, t3), { base: G, quote: D });
  assert.deepEqual(orient(C, U, t3), { base: C, quote: U });
  // Two other assets: the id that sorts first is the base, whatever their prices.
  assert.deepEqual(orient(S, G, tickerOf), { base: G, quote: S });
  assert.deepEqual(orient(G, S, tickerOf), { base: G, quote: S });
});

const cov = (sell, want, locked, num, den, extra = {}) => ({
  offer_id: 'o' + Math.random(), offer_asset: sell, want_asset: want, offer_amount: String(locked), expires_at_unix: '0',
  covenant: { rate_num: String(num), rate_den: String(den), covenant_txid: extra.txid || '1'.repeat(64), covenant_vout: extra.vout ?? 0 }, ...extra,
});

test('covenant orders both ways round make one book: asks and bids', () => {
  const opts = { base: G, quote: U, basePrec: 8, quotePrec: 8 };
  const ask = rowOf(cov(G, U, 50_000_000, 4146, 1), opts);
  assert.equal(ask.side, 'ask'); assert.equal(ask.price, 4146); assert.equal(ask.size, 50_000_000n); assert.equal(ask.total, 50_000_000n * 4146n);
  // Sells 4000 U for G at 1/4000: a bid of 1 G at 4000.
  const bid = rowOf(cov(U, G, 4000n * 100_000_000n, 1, 4000), opts);
  assert.equal(bid.side, 'bid'); assert.equal(bid.price, 4000); assert.equal(bid.size, 100_000_000n);
  // Interactive, cross-chain and other pairs' offers are not rows here.
  assert.equal(rowOf({ offer_asset: G, want_asset: U, same_chain: {}, offer_amount: '1' }, opts), null);
  assert.equal(rowOf(cov(S, U, 10, 1, 1), opts), null);
});

test('the merged book groups levels and runs depth; a re-rested order shows what it holds', () => {
  const opts = { base: G, quote: U, basePrec: 8, quotePrec: 8 };
  const a1 = cov(G, U, 100, 4146, 1, { txid: '2'.repeat(64) }), a2 = cov(G, U, 50, 4146, 1, { txid: '3'.repeat(64) }), a3 = cov(G, U, 10, 4200, 1);
  const b1 = cov(U, G, 4000 * 30, 1, 4000);
  const book = mergeBook([a3, b1, a1, a2], opts);
  assert.deepEqual(book.asks.map((l) => [l.price, l.size, l.orders, l.depth]), [[4146, 150n, 2, 150n], [4200, 10n, 1, 160n]]);
  assert.deepEqual(book.bids.map((l) => [l.price, l.size]), [[4000, 30n]]);
  // a1 was filled down to 40, resting again at 2222…:1.
  const rem = remaindersOf([{ txid: '4'.repeat(64), rest: { vout: 1 }, remainder: 40, state: 'final' }]);
  const a1moved = { ...a1, covenant: { ...a1.covenant, covenant_txid: '4'.repeat(64), covenant_vout: 1 } };
  const after = mergeBook([a1moved, a2], { ...opts, remainders: rem });
  assert.equal(after.asks[0].size, 90n);
  assert.equal(remaindersOf([{ txid: '4'.repeat(64), rest: { vout: 1 }, remainder: 40, state: 'undone' }]).size, 0);
});

test('against BTC the book is the instant makers\' quotes only', () => {
  const opts = { base: G, quote: 'BTC', basePrec: 8, quotePrec: 8 };
  const pure = { offer_id: 'p', pair: { base_asset: G, quote_asset: 'BTC' }, trade_dir: 'TRADE_DIR_SELL', base_amount: '100000000', want_amount: '4900000', offer_amount: '100000000', lightning: { ln_direction: 2 }, expires_at_unix: '0' };
  const sub = { ...pure, lightning: { ln_direction: 0 } };
  const r = rowOf(pure, opts);
  assert.equal(r.side, 'ask'); assert.equal(r.price, 0.049);
  assert.equal(rowOf(sub, opts), null);
});

test('typed prices and amounts become atoms exactly', () => {
  assert.equal(priceAtoms('4146', 8), 414_600_000_000n);
  assert.equal(priceAtoms('0.5', 2), 50n);
  assert.throws(() => priceAtoms('1e3', 8), /valid price/);
  assert.throws(() => priceAtoms('0.001', 2), /at most 2 decimals/);
  assert.equal(amountAtoms('0.2', 8), 20_000_000n);
  assert.throws(() => amountAtoms('0', 8), /above zero/);
});

test('the form\'s estimate walks the levels from the best', () => {
  const book = { asks: [{ price: 4146, size: 100n, total: 414600n }, { price: 4200, size: 100n, total: 420000n }], bids: [] };
  assert.deepEqual(estimate(book, 'buy', 150n), { base: 150n, quote: 414600n + 210000n, short: false });
  assert.equal(estimate(book, 'buy', 500n).short, true);
  assert.equal(estimate(book, 'sell', 1n).short, true);
});

test('a resting order is excluded by default and included only when resting is enabled, at what its coin holds', () => {
  const A = 'aa'.repeat(32), B = 'bb'.repeat(32);
  const ask = { offer_id: 'r', offer_asset: A, want_asset: B, offer_amount: '600000', _active: '400000',
    resting_leaf: { rate_num: '2', rate_den: '1', value: '400000', coin: 'e2'.repeat(32) } };
  const bid = { offer_id: 'q', offer_asset: B, want_asset: A, offer_amount: '1000000',
    resting_leaf: { rate_num: '1', rate_den: '4', value: '800000', coin: 'e3'.repeat(32) } };
  const opts = { base: A, quote: B, basePrec: 0, quotePrec: 0 };
  // Default (user mode / disconnected): resting leaf orders are not listed.
  assert.equal(rowOf(ask, opts), null);
  assert.equal(rowOf(bid, opts), null);
  assert.equal(rowOf({ offer_id: 'rc', offer_asset: A, want_asset: B, offer_amount: '600000', restingLeaf: { rate_num: '2', rate_den: '1', value: '400000' } }, opts), null);
  // Enabled (developer view or wallet advertising user-mode resting fills): listed at active size.
  const devOpts = { ...opts, resting: true };
  assert.deepEqual(rowOf(ask, devOpts), { side: 'ask', size: 400000n, total: 800000n, price: 2, id: 'r' });
  assert.deepEqual(rowOf(bid, devOpts), { side: 'bid', size: 200000n, total: 800000n, price: 4, id: 'q' });
  assert.equal(rowOf({ ...ask, _active: '0' }, devOpts), null);
  const book = mergeBook([ask, bid], devOpts);
  assert.equal(book.best.ask, 2);
  assert.equal(book.best.bid, 4);
  assert.equal(book.asks[0].restingOrders, 1);
  assert.equal(book.bids[0].restingOrders, 1);
});

test('bookIncludesResting excludes resting leaves in user mode and when disconnected, and includes them in developer view', async () => {
  const { developerView } = await import('../shared/app.js');
  // Disconnected in default view: false (never mislead unauthenticated visitors).
  assert.equal(bookIncludesResting({ dev: developerView(null), connected: false, features: new Set() }), false);
  // Connected in user mode with extension capabilities: 'resting-orders' is dev-mode-only -> false!
  assert.equal(bookIncludesResting({
    dev: developerView('user'),
    connected: true,
    features: new Set(['orders', 'leaves', 'resting-orders', 'order-no-rest']),
  }), false);
  // Connected in user mode with Sequentia Core or web wallet default capabilities -> false!
  assert.equal(bookIncludesResting({ dev: developerView('user'), connected: true, features: new Set(['sequentia-core']) }), false);
  assert.equal(bookIncludesResting({ dev: developerView('user'), connected: true, features: new Set(['orders', 'balances-total']) }), false);
  // User mode requesting route 'leaf' directly still stays false.
  assert.equal(bookIncludesResting({ dev: false, route: 'leaf', connected: true, features: new Set(['market-resting-leaves']) }), false);
  // Connected in user mode with explicit user-mode resting-leaf market capability -> true.
  assert.equal(bookIncludesResting({ dev: developerView('user'), connected: true, features: new Set(['market-resting-leaves']) }), true);
  assert.equal(bookIncludesResting({ dev: false, connected: true, features: ['market-resting-leaves'] }), true);
  // Disconnected even with stale features -> false.
  assert.equal(bookIncludesResting({ dev: false, connected: false, features: new Set(['market-resting-leaves']) }), false);
  // Developer view (developerView('developer') === true) continues showing resting leaf orders.
  assert.equal(developerView('developer'), true);
  assert.equal(bookIncludesResting({ dev: developerView('developer'), route: 'one', connected: true, features: new Set(['resting-orders']) }), true);
  assert.equal(bookIncludesResting({ dev: developerView('developer'), route: 'leaf', connected: false, features: new Set() }), true);
});

test('user mode hides untakeable resting leaf orders from rows, spread, inverted book, and market preview while keeping covenant orders', async () => {
  const { estimateMarketImpact, estimateLimitOrder, invertBook, buildCanonicalOrder } = await import('../shared/market-book.js');
  const ONE = 10n ** 8n;
  const restingAsk = {
    offer_id: 'rl-ask', offer_asset: G, want_asset: U, offer_amount: String(2n * ONE), _active: String(2n * ONE), expires_at_unix: '0',
    resting_leaf: { rate_num: '4000', rate_den: '1', value: String(2n * ONE), coin: 'a1'.repeat(32) },
  };
  const restingBid = {
    offer_id: 'rl-bid', offer_asset: U, want_asset: G, offer_amount: String(3990n * ONE), _active: String(3990n * ONE), expires_at_unix: '0',
    resting_leaf: { rate_num: '1', rate_den: '3990', value: String(3990n * ONE), coin: 'a2'.repeat(32) },
  };
  const covAsk = cov(G, U, Number(3n * ONE), 4100, 1, { txid: 'c1'.repeat(32) });
  const interactive = { offer_id: 'int-1', offer_asset: G, want_asset: U, offer_amount: String(ONE), same_chain: {} };
  const allOffers = [restingAsk, restingBid, covAsk, interactive];
  const baseOpts = { base: G, quote: U, basePrec: 8, quotePrec: 8 };

  // User mode (resting: false): resting leaf orders excluded, covenant ask kept, interactive excluded.
  const userBook = mergeBook(allOffers, {
    ...baseOpts,
    resting: bookIncludesResting({ dev: false, connected: true, features: new Set(['resting-orders', 'orders']) }),
  });
  assert.equal(userBook.asks.length, 1);
  assert.equal(userBook.asks[0].price, 4100);
  assert.equal(userBook.asks[0].size, 3n * ONE);
  assert.equal(userBook.asks[0].restingOrders, 0);
  assert.equal(userBook.bids.length, 0);
  assert.equal(userBook.best.ask, 4100);
  assert.equal(userBook.best.bid, null);

  // Market buy preview quotes the covenant ask (4100), never the hidden resting ask (4000).
  const userBuyImp = estimateMarketImpact(userBook, 'buy', 1n * ONE, 8, 8);
  assert.equal(userBuyImp.bestPrice, 4100);
  assert.equal(userBuyImp.avgPrice, 4100);
  // Limit buy at 4050 rests whole in user mode instead of falsely promising immediate fill against resting leaf at 4000.
  const userLim = estimateLimitOrder(userBook, 'buy', 1n * ONE, 4050n * ONE, 8, 8);
  assert.equal(userLim.fillsNowBase, 0n);
  assert.equal(userLim.restsBase, 1n * ONE);
  // Market sell in user mode fails closed (no bids once resting bid is filtered out).
  assert.throws(() => buildCanonicalOrder({
    type: 'market', side: 'sell', inv: false, canon: { base: G, quote: U },
    baseAtoms: 1n * ONE, quoteAtoms: 0n,
    viewBasePrec: 8, viewQuotePrec: 8, canonBasePrec: 8, canonQuotePrec: 8,
    book: userBook, bookLoaded: true, slippageCap: 1, supportsNoRest: true,
  }), /No liquidity/);

  // Resting-only book in user mode / disconnected is completely empty.
  const restingOnlyUser = mergeBook([restingAsk, restingBid], { ...baseOpts, resting: false });
  assert.deepEqual(restingOnlyUser.asks, []);
  assert.deepEqual(restingOnlyUser.bids, []);
  assert.deepEqual(restingOnlyUser.best, { ask: null, bid: null });

  // Developer mode (resting: true): both resting leaf orders and covenant order appear, badged via restingOrders.
  const devBook = mergeBook(allOffers, {
    ...baseOpts,
    resting: bookIncludesResting({ dev: true, connected: true, features: new Set(['resting-orders', 'orders']) }),
  });
  assert.equal(devBook.asks.length, 2);
  assert.equal(devBook.asks[0].price, 4000);
  assert.equal(devBook.asks[0].restingOrders, 1);
  assert.equal(devBook.asks[1].price, 4100);
  assert.equal(devBook.asks[1].restingOrders, 0);
  assert.equal(devBook.bids.length, 1);
  assert.equal(devBook.bids[0].price, 3990);
  assert.equal(devBook.bids[0].restingOrders, 1);
  assert.equal(devBook.best.ask, 4000);
  assert.equal(devBook.best.bid, 3990);
  // Inverted book preserves restingOrders badge counts.
  const devInv = invertBook(devBook);
  assert.equal(devInv.asks[0].restingOrders, 1);
  assert.equal(devInv.bids[0].restingOrders, 1);
  assert.equal(devInv.bids[1].restingOrders, 0);
  // Developer market buy preview sees the resting ask at 4000.
  const devBuyImp = estimateMarketImpact(devBook, 'buy', 1n * ONE, 8, 8);
  assert.equal(devBuyImp.bestPrice, 4000);
  assert.equal(devBuyImp.avgPrice, 4000);
});

test('routeCountsOf counts only valid, unexpired, active offers per route for developer chips', async () => {
  const { routeCountsOf } = await import('../shared/market-book.js');
  const ONE = 10n ** 8n;
  const nowSec = 1_700_000_000;
  const validResting = {
    offer_id: 'r-ok', offer_asset: G, want_asset: U, offer_amount: String(ONE), _active: String(ONE), expires_at_unix: String(nowSec + 60),
    resting_leaf: { rate_num: '4000', rate_den: '1', value: String(ONE), coin: 'a1'.repeat(32) },
  };
  const zeroActiveResting = { ...validResting, offer_id: 'r-zero', _active: '0' };
  const expiredResting = { ...validResting, offer_id: 'r-exp', expires_at_unix: String(nowSec - 1) };
  const validCov = cov(G, U, Number(ONE), 4100, 1, { txid: 'c1'.repeat(32) });
  const interactive = { offer_id: 'int-1', offer_asset: G, want_asset: U, offer_amount: String(ONE), same_chain: {} };
  const counts = routeCountsOf(
    [validResting, zeroActiveResting, expiredResting, validCov, interactive],
    { base: G, quote: U, basePrec: 8, quotePrec: 8, nowSec },
  );
  assert.deepEqual(counts, { covenant: 1, leaf: 1, pool: 0, ln: 0 });
});

test('a book read the other way round: asks become bids at the inverse price, sizes swap', async () => {
  const { invertBook, spendableOf } = await import('../shared/market-book.js');
  const book = {
    asks: [{ price: 4000, size: 2n, total: 8000n, orders: 1 }, { price: 4100, size: 1n, total: 4100n, orders: 1 }],
    bids: [{ price: 3900, size: 3n, total: 11700n, orders: 2 }],
  };
  const inv = invertBook(book);
  assert.deepEqual(inv.asks.map((l) => [l.price, l.size, l.total, l.depth]), [[1 / 3900, 11700n, 3n, 11700n]]);
  assert.deepEqual(inv.bids.map((l) => [l.price, l.size, l.total]), [[1 / 4000, 8000n, 2n], [1 / 4100, 4100n, 1n]]);
  assert.equal(inv.bids[1].depth, 12100n);
  assert.equal(inv.best.bid, 1 / 4000); assert.equal(inv.best.ask, 1 / 3900);
  // The wallet's one figure per asset: its total where it answers one, else chain + leaves.
  assert.deepEqual(spendableOf({ total: { a: '5' }, assets: { a: '1' } }), { a: '5' });
  assert.deepEqual(spendableOf({ btc: '7', assets: { a: '1' }, leaves: { a: '2' } }), { BTC: '7', a: '3' });
  assert.deepEqual(spendableOf({ btc: '7', btc_ark: '3', assets: {}, leaves: { a: '2' } }), { BTC: '10', a: '2' });
});

test('a market order read from the quote: the base it gets or gives, walking the levels', async () => {
  const { estimateQuote, estimate } = await import('../shared/market-book.js');
  const book = { asks: [{ price: 4000, size: 2n, total: 8000n }, { price: 4100, size: 1n, total: 4100n }],
    bids: [{ price: 3900, size: 3n, total: 11700n }] };
  assert.deepEqual(estimateQuote(book, 'buy', 8000n), { base: 2n, quote: 8000n, short: false });
  assert.deepEqual(estimateQuote(book, 'buy', 12100n), { base: 3n, quote: 12100n, short: false });
  assert.deepEqual(estimateQuote(book, 'buy', 20000n), { base: 3n, quote: 12100n, short: true });
  assert.deepEqual(estimateQuote(book, 'sell', 3900n), { base: 1n, quote: 3900n, short: false });
  // Both ways round agree on a level boundary.
  assert.equal(estimate(book, 'buy', 3n).quote, estimateQuote(book, 'buy', 12100n).quote);
});

test('a smallest fill typed in the shown base becomes the canonical base, at the price when inverted', async () => {
  const { minFillAtoms } = await import('../shared/market-book.js');
  assert.equal(minFillAtoms(25000000n, false, 4000n * 10n ** 8n, 8), 25000000n);
  // Shown XTEST / YUSD, canonical YUSD / XTEST at 0.5 XTEST per YUSD: 1 XTEST is 2 YUSD.
  assert.equal(minFillAtoms(10n ** 8n, true, 5n * 10n ** 7n, 8), 2n * 10n ** 8n);
  // Rounded up: never a fill smaller than asked.
  assert.equal(minFillAtoms(1n, true, 3n * 10n ** 8n, 8), 1n);
  assert.throws(() => minFillAtoms(1n, true, 0n, 8), /price above zero/);
});

test('orientDisplay separates human display orientation from wire orientation: BTC/USDX, never USDX/BTC or BTC/GOLD', async () => {
  const { orientDisplay, orientWire } = await import('../shared/market-book.js');
  const E = 'ee'.repeat(32);
  const t2 = (h) => (h === E ? 'EURX' : tickerOf(h));
  // Wire keeps BTC as quote for /seqob-pln; display puts USDX/EURX as quote!
  assert.deepEqual(orientWire('BTC', U, t2), { base: U, quote: 'BTC' });
  assert.deepEqual(orientDisplay('BTC', U, t2), { base: 'BTC', quote: U });
  assert.deepEqual(orientDisplay(U, 'BTC', t2), { base: 'BTC', quote: U });
  assert.deepEqual(orientDisplay('BTC', E, t2), { base: 'BTC', quote: E });
  // Against GOLD, BTC is quote -> GOLD / BTC, NEVER BTC / GOLD
  assert.deepEqual(orientDisplay('BTC', G, t2), { base: G, quote: 'BTC' });
  assert.deepEqual(orientDisplay(G, 'BTC', t2), { base: G, quote: 'BTC' });
  // Against tSEQ, USDX > BTC > tSEQ > GOLD
  assert.deepEqual(orientDisplay(S, U, t2), { base: S, quote: U });
  assert.deepEqual(orientDisplay(S, 'BTC', t2), { base: S, quote: 'BTC' });
  assert.deepEqual(orientDisplay(G, S, t2), { base: G, quote: S });
});

test('estimateLimitOrder computes fillsNow, restsBase, and totalQuote strictly in view orientation for both inv=false and inv=true', async () => {
  const { estimateLimitOrder, invertBook } = await import('../shared/market-book.js');
  // Canonical wire book: USDX / BTC (base=USDX, quote=BTC).
  // Ask: selling 50,000 USDX at 0.00002 BTC/USDX (total 1 BTC)
  // Bid: buying 50,000 USDX at 0.0000198 BTC/USDX (total 0.99 BTC)
  const ONE = 10n ** 8n;
  const wireBook = {
    asks: [{ price: 0.00002, size: 50000n * ONE, total: 1n * ONE, orders: 1 }],
    bids: [{ price: 0.0000198, size: 50000n * ONE, total: 99_000_000n, orders: 1 }],
  };

  // Case 1: inv === false (viewing wire orientation USDX/BTC directly).
  // Buy 60,000 USDX at limit 0.00002 BTC/USDX -> 50,000 USDX fills now, 10,000 USDX rests, pay at most 1.2 BTC.
  const limDirect = estimateLimitOrder(wireBook, 'buy', 60000n * ONE, 2000n, 8, 8);
  assert.equal(limDirect.fillsNowBase, 50000n * ONE);
  assert.equal(limDirect.restsBase, 10000n * ONE);
  assert.equal(limDirect.totalQuote, 120_000_000n); // 1.2 BTC

  // Case 2: inv === true (human display BTC / USDX -> inverted book!).
  // Inverted asks come from wire bids: selling 0.99 BTC for 50,000 USDX (price ~50,505.05 USDX/BTC).
  // User places Buy 2 BTC at limit 51,000 USDX/BTC:
  //   Fills now: 0.99 BTC (in view.base = BTC!)
  //   Rests on book: 1.01 BTC (in view.base = BTC!)
  //   You pay at most: 102,000 USDX (in view.quote = USDX!)
  const viewBook = invertBook(wireBook);
  const limInv = estimateLimitOrder(viewBook, 'buy', 2n * ONE, 51000n * ONE, 8, 8);
  assert.equal(limInv.fillsNowBase, 99_000_000n); // 0.99 BTC
  assert.equal(limInv.restsBase, 101_000_000n);  // 1.01 BTC
  assert.equal(limInv.totalQuote, 102000n * ONE); // 102,000 USDX

  // Sell 1.5 BTC at limit 49,000 USDX/BTC against inverted bid (1 BTC at 50,000 USDX/BTC):
  //   Fills now: 1 BTC, rests: 0.5 BTC, receive at least: 73,500 USDX
  const sellInv = estimateLimitOrder(viewBook, 'sell', 150_000_000n, 49000n * ONE, 8, 8);
  assert.equal(sellInv.fillsNowBase, 1n * ONE);
  assert.equal(sellInv.restsBase, 50_000_000n);
  assert.equal(sellInv.totalQuote, 73500n * ONE);
});

test('estimateMarketImpact computes avgPrice, impactPct, worstPrice, refDeviationPct, severity, and slippage cap', async () => {
  const { estimateMarketImpact, limitPriceForSlippage } = await import('../shared/market-book.js');
  const ONE = 10n ** 8n;
  const book = {
    asks: [
      { price: 100, size: 1n * ONE, total: 100n * ONE },
      { price: 103, size: 1n * ONE, total: 103n * ONE },
      { price: 115, size: 2n * ONE, total: 230n * ONE },
    ],
    bids: [{ price: 99, size: 2n * ONE, total: 198n * ONE }],
  };
  // Small buy within top level: 0% impact -> 'ok'
  const ok = estimateMarketImpact(book, 'buy', 50_000_000n, 8, 8, 100);
  assert.equal(ok.avgPrice, 100);
  assert.equal(ok.worstPrice, 100);
  assert.equal(ok.impactPct, 0);
  assert.equal(ok.severity, 'ok');

  // Medium buy across 2 levels: avg = 101.5, impact = 1.5% -> 'warn'
  const warn = estimateMarketImpact(book, 'buy', 2n * ONE, 8, 8, 100);
  assert.ok(Math.abs(warn.avgPrice - 101.5) < 1e-9);
  assert.equal(warn.worstPrice, 103);
  assert.ok(warn.impactPct > 1.49 && warn.impactPct < 1.51);
  assert.equal(warn.severity, 'warn');

  // Large buy across all 3 levels: avg = 433 / 4 = 108.25, impact = 8.25% -> 'high'
  const high = estimateMarketImpact(book, 'buy', 4n * ONE, 8, 8, 100);
  assert.ok(Math.abs(high.avgPrice - 108.25) < 1e-9);
  assert.equal(high.worstPrice, 115);
  assert.ok(high.impactPct > 8.2 && high.impactPct < 8.3);
  assert.equal(high.severity, 'high');

  // Slippage cap: +1% on 100 -> 101 * 1e8; -1% on 99 -> 98.01 * 1e8
  assert.equal(limitPriceForSlippage(100, 'buy', 1, 8), 101n * ONE);
  assert.equal(limitPriceForSlippage(99, 'sell', 1, 8), 98_0100_0000n);
});

test('buildCanonicalOrder fails closed on relay errors, unloaded/empty book, missing cap support, and unconfirmed >5% impact', async () => {
  const { buildCanonicalOrder } = await import('../shared/market-book.js');
  const ONE = 10n ** 8n;
  const thinBook = {
    asks: [
      { price: 100, size: 1n * ONE, total: 100n * ONE },
      { price: 115, size: 2n * ONE, total: 230n * ONE },
    ],
    bids: [{ price: 99, size: 2n * ONE, total: 198n * ONE }],
  };
  const baseArgs = {
    type: 'market', side: 'buy', inv: false, canon: { base: G, quote: U },
    baseAtoms: 1n * ONE, quoteAtoms: 100n * ONE,
    viewBasePrec: 8, viewQuotePrec: 8, canonBasePrec: 8, canonQuotePrec: 8,
    book: thinBook, bookLoaded: true, bookError: null,
    slippageCap: 1, supportsNoRest: true,
  };

  // Relay error -> refuses cleanly (never sends uncapped market order)
  assert.throws(() => buildCanonicalOrder({ ...baseArgs, bookError: 'HTTP 502' }), /Order book unavailable/);
  assert.throws(() => buildCanonicalOrder({ ...baseArgs, bookLoaded: false }), /Order book unavailable/);
  // Empty counterparty side -> refuses cleanly
  assert.throws(() => buildCanonicalOrder({ ...baseArgs, book: { asks: [], bids: thinBook.bids } }), /No liquidity/);
  // Explicit 1% slippage cap submits IOC limit (type: 'limit', rest: false) at bestAsk * 1.01
  const capped = buildCanonicalOrder(baseArgs);
  assert.equal(capped.type, 'limit');
  assert.equal(capped.rest, false);
  assert.equal(capped.price, (101n * ONE).toString());
  // If wallet lacks order-no-rest and slippageCap != null -> refuses cleanly instead of silently downgrading!
  assert.throws(() => buildCanonicalOrder({ ...baseArgs, supportsNoRest: false }), /does not support capped market orders/);
  // High impact (>5%) refused unless confirmed with a recorded confirmedImpactPct AND not worsened by >1%
  assert.throws(() => buildCanonicalOrder({ ...baseArgs, baseAtoms: 3n * ONE, highImpactConfirmed: false }), /High price impact/);
  assert.throws(() => buildCanonicalOrder({ ...baseArgs, baseAtoms: 3n * ONE, highImpactConfirmed: true, confirmedImpactPct: null }), /High price impact/);
  assert.throws(() => buildCanonicalOrder({ ...baseArgs, baseAtoms: 3n * ONE, highImpactConfirmed: true, confirmedImpactPct: 5.0 }), /High price impact/);
  const okHigh = buildCanonicalOrder({ ...baseArgs, baseAtoms: 3n * ONE, highImpactConfirmed: true, confirmedImpactPct: 10.0, slippageCap: null });
  assert.equal(okHigh.type, 'market');
});

test('inverted canonical limit prices (BTC/USDX at 47,570) round strictly in user favor and match signed quote exactness', async () => {
  const { invertPriceToCanon, buildCanonicalOrder, estimateLimitOrder, priceAtoms } = await import('../shared/market-book.js');
  const ONE = 10n ** 8n;
  const p47570 = priceAtoms('47570', 8);

  // BTC / USDX (inv = true, canon = USDX / BTC):
  // View Buy BTC at 47,570 -> canon Sell USDX -> MUST ceil to 2103 sats/USDX (1/0.00002103 = 47,551.12 <= 47,570!)
  const buyCanon = invertPriceToCanon(p47570, 'buy', 8, 8);
  assert.equal(buyCanon, 2103n);
  assert.ok(1e8 / Number(buyCanon) <= 47570);

  // View Sell BTC at 47,570 -> canon Buy USDX -> MUST floor to 2102 sats/USDX (1/0.00002102 = 47,573.74 >= 47,570!)
  const sellCanon = invertPriceToCanon(p47570, 'sell', 8, 8);
  assert.equal(sellCanon, 2102n);
  assert.ok(1e8 / Number(sellCanon) >= 47570);

  // buildCanonicalOrder emits exact favorable rounded canonical price for inverted BTC/USDX
  const ord = buildCanonicalOrder({
    type: 'limit', side: 'buy', inv: true, canon: { base: U, quote: 'BTC' },
    baseAtoms: 1n * ONE, quoteAtoms: 47570n * ONE, viewPriceAtoms: p47570,
    viewBasePrec: 8, viewQuotePrec: 8, canonBasePrec: 8, canonQuotePrec: 8,
    book: { asks: [], bids: [] }, bookLoaded: true,
  });
  assert.equal(ord.side, 'sell');
  assert.equal(ord.price, '2103');
  assert.equal(ord.amount, (47570n * ONE).toString());

  // Preview totalQuote matches exact signed canonical quote (47,570.00 USDX), deriving base from signed price!
  const lim = estimateLimitOrder({ asks: [], bids: [] }, 'buy', 1n * ONE, p47570, 8, 8, {
    inv: true, canonQuotePrec: 8, quoteAtoms: 47570n * ONE,
  });
  assert.equal(lim.canonPriceAtoms, 2103n);
  assert.equal(lim.totalQuote, 47570n * ONE);
  assert.equal(lim.effectiveBase, (47570n * ONE * 2103n) / ONE);

  // Non-inverted Buy rounds totalQuote UP (ceiling) matching wallet restTerms
  const nonInvBuy = estimateLimitOrder({ asks: [], bids: [] }, 'buy', 1n, 3n, 8, 8);
  assert.equal(nonInvBuy.totalQuote, 1n);

  // Extreme 2-decimal edge case where floor truncates to 0 -> refused cleanly!
  assert.throws(() => invertPriceToCanon(priceAtoms('500', 2), 'sell', 2, 2), /outside the market tick precision/);
});

test('malformed offers (price <= 0, size <= 0, or bad pool ask_den === 0) are skipped without crashing the book', async () => {
  const { rowOf, mergeBook, estimateMarketImpact, invertBook } = await import('../shared/market-book.js');
  const ONE = 10n ** 8n;
  // Malformed Lightning offer with offer_amount = "0" (price = 0) rejected by rowOf
  const badLn = {
    offer_id: 'bad', pair: { base_asset: G, quote_asset: 'BTC' },
    trade_dir: 'TRADE_DIR_BUY', base_amount: '100000000', offer_amount: '0', want_amount: '100000000',
    lightning: { ln_direction: 2 }, expires_at_unix: '0',
  };
  assert.equal(rowOf(badLn, { base: G, quote: 'BTC', basePrec: 8, quotePrec: 8 }), null);

  // Malformed pool offer with ask_den = "0" is skipped by mergeBook without crashing valid orders
  const badPool = {
    offer_id: 'badpool', offer_asset: G, want_asset: U, offer_amount: '100',
    pool: { ask_num: '10', ask_den: '0', reserve: '0' },
  };
  const goodCov = cov(G, U, 100, 4100, 1);
  const merged = mergeBook([badPool, goodCov], { base: G, quote: U, basePrec: 8, quotePrec: 8, pools: true });
  assert.equal(merged.asks.length, 1);
  assert.equal(merged.asks[0].price, 4100);

  // Malformed price=0 ask level at index 0 is skipped before reading bestPrice in estimateMarketImpact
  const dirtyBook = {
    asks: [
      { price: 0, size: 10n * ONE, total: 0n },
      { price: 100, size: 1n * ONE, total: 100n * ONE },
      { price: 112, size: 2n * ONE, total: 224n * ONE },
    ],
    bids: [
      { price: 0, size: 5n * ONE, total: 0n },
      { price: 99, size: 1n * ONE, total: 99n * ONE },
    ],
  };
  const imp = estimateMarketImpact(dirtyBook, 'buy', 3n * ONE, 8, 8);
  assert.equal(imp.bestPrice, 100);
  assert.equal(imp.severity, 'high');
  const inv = invertBook(dirtyBook);
  assert.equal(inv.asks.length, 1);
  assert.equal(inv.bids.length, 2);
  assert.ok(inv.asks[0].price > 0 && Number.isFinite(inv.asks[0].price));
});

test('buildCanonicalOrder attaches display_base/display_quote only when inverted and orderDisplayRow projects Open orders consistently', async () => {
  const { buildCanonicalOrder, priceAtoms } = await import('../shared/market-book.js');
  const { orderDisplayRow } = await import('../js/orders-view.js');
  const ONE = 10n ** 8n;
  const YUSD = '11'.repeat(32);
  const XTEST = '22'.repeat(32);
  const names = { [YUSD]: 'YUSD', [XTEST]: 'XTEST', [U]: 'USDX', BTC: 'BTC' };
  const tkFn = (h) => names[h] || h;
  const precFn = () => 8;
  const isVerifiedFn = () => true;

  // Non-inverted order omits display_base/display_quote.
  const canonOrd = buildCanonicalOrder({
    type: 'limit', side: 'sell', inv: false, canon: { base: G, quote: U },
    baseAtoms: 1n * ONE, quoteAtoms: 100n * ONE, viewPriceAtoms: priceAtoms('100', 8),
    viewBasePrec: 8, viewQuotePrec: 8, canonBasePrec: 8, canonQuotePrec: 8,
    book: { asks: [], bids: [] }, bookLoaded: true,
  });
  assert.equal('display_base' in canonOrd, false);
  assert.equal('display_quote' in canonOrd, false);

  // Inverted limit sale of 10 XTEST at 2 YUSD (canonical Buy 20 YUSD at 0.5 XTEST) emits display orientation hint.
  const invLim = buildCanonicalOrder({
    type: 'limit', side: 'sell', inv: true, canon: { base: YUSD, quote: XTEST },
    baseAtoms: 10n * ONE, quoteAtoms: 20n * ONE, viewPriceAtoms: priceAtoms('2', 8),
    viewBasePrec: 8, viewQuotePrec: 8, canonBasePrec: 8, canonQuotePrec: 8,
    book: { asks: [], bids: [] }, bookLoaded: true,
  });
  assert.equal(invLim.base, YUSD);
  assert.equal(invLim.quote, XTEST);
  assert.equal(invLim.side, 'buy');
  assert.equal(invLim.display_base, XTEST);
  assert.equal(invLim.display_quote, YUSD);

  // Inverted market order (both capped and uncapped) emits display orientation hint.
  const invBook = {
    asks: [{ price: 2.0, size: 50n * ONE, total: 100n * ONE }],
    bids: [{ price: 1.9, size: 50n * ONE, total: 95n * ONE }],
  };
  const invMktCapped = buildCanonicalOrder({
    type: 'market', side: 'sell', inv: true, canon: { base: YUSD, quote: XTEST },
    baseAtoms: 10n * ONE, quoteAtoms: 19n * ONE,
    viewBasePrec: 8, viewQuotePrec: 8, canonBasePrec: 8, canonQuotePrec: 8,
    book: invBook, bookLoaded: true, slippageCap: 1, supportsNoRest: true,
  });
  assert.equal(invMktCapped.display_base, XTEST);
  assert.equal(invMktCapped.display_quote, YUSD);
  const invMktUncapped = buildCanonicalOrder({
    type: 'market', side: 'sell', inv: true, canon: { base: YUSD, quote: XTEST },
    baseAtoms: 10n * ONE, quoteAtoms: 19n * ONE,
    viewBasePrec: 8, viewQuotePrec: 8, canonBasePrec: 8, canonQuotePrec: 8,
    book: invBook, bookLoaded: true, slippageCap: null, supportsNoRest: true,
  });
  assert.equal(invMktUncapped.display_base, XTEST);
  assert.equal(invMktUncapped.display_quote, YUSD);

  // Open orders row projection: canonical Buy 20 YUSD at 0.5 XTEST with wallet display metadata.
  const ordWithDisp = {
    market: { base: YUSD, quote: XTEST },
    side: 'buy',
    amount: (20n * ONE).toString(),
    filled: (8n * ONE).toString(),
    price: (50_000_000n).toString(),
    display: {
      inverted: true,
      market: { base: XTEST, quote: YUSD },
      side: 'sell',
      amount: (10n * ONE).toString(),
      filled: (4n * ONE).toString(),
      price: (200_000_000n).toString(),
      price_text: '2',
    },
  };
  // Active inverted market view renders Sell 10 XTEST at 2 YUSD (40% filled), preserving wallet price_text.
  const onInvMarket = orderDisplayRow(ordWithDisp, { market: { base: XTEST, quote: YUSD }, precFn, tkFn, isVerifiedFn });
  assert.equal(onInvMarket.inverted, true);
  assert.deepEqual(onInvMarket.market, { base: XTEST, quote: YUSD });
  assert.equal(onInvMarket.side, 'sell');
  assert.equal(onInvMarket.amount, 10n * ONE);
  assert.equal(onInvMarket.filled, 4n * ONE);
  assert.equal(onInvMarket.priceText, '2 YUSD');

  // Sub-atom wallet price_text (e.g. ~0.000000003334) is preserved verbatim instead of collapsing to 0.00000000.
  const subAtomDisp = orderDisplayRow({
    market: { base: YUSD, quote: XTEST },
    side: 'sell',
    amount: '1000000000',
    filled: '0',
    price: '30000000000000000',
    display: {
      inverted: true,
      market: { base: XTEST, quote: YUSD },
      side: 'buy',
      amount: '300000000000000000',
      filled: '0',
      price: null,
      price_text: '~0.000000003334',
    },
  }, { market: { base: XTEST, quote: YUSD }, precFn, tkFn, isVerifiedFn });
  assert.equal(subAtomDisp.priceText, '~0.000000003334 YUSD');

  // Legacy wallet without o.display: inverted buy rounds partial fills upward (matching credit) and
  // caps below 100% while holds > 0.
  const legacyInvBuy = orderDisplayRow({
    market: { base: YUSD, quote: XTEST },
    side: 'sell',
    amount: '10',
    filled: '1',
    holds: '9',
    price: '50000000',
  }, { market: { base: XTEST, quote: YUSD }, precFn, tkFn, isVerifiedFn });
  assert.equal(legacyInvBuy.side, 'buy');
  assert.equal(legacyInvBuy.amount, 5n);
  assert.equal(legacyInvBuy.filled, 1n);

  const legacyNearFull = orderDisplayRow({
    market: { base: YUSD, quote: XTEST },
    side: 'sell',
    amount: '3',
    filled: '2',
    holds: '1',
    price: '50000000',
    fills: [{ credit: '1' }, { credit: '1' }],
  }, { market: { base: XTEST, quote: YUSD }, precFn, tkFn, isVerifiedFn });
  assert.equal(legacyNearFull.amount, 2n);
  assert.equal(legacyNearFull.filled, 1n);

  // Portfolio / all-markets view (market = null) honors wallet o.display.
  const allMarkets = orderDisplayRow(ordWithDisp, { market: null, precFn, tkFn, isVerifiedFn });
  assert.equal(allMarkets.side, 'sell');
  assert.deepEqual(allMarkets.market, { base: XTEST, quote: YUSD });
  assert.equal(allMarkets.amount, 10n * ONE);

  // Active canonical market view renders canonical Buy 20 YUSD at 0.5 XTEST.
  const onCanonMarket = orderDisplayRow(ordWithDisp, { market: { base: YUSD, quote: XTEST }, precFn, tkFn, isVerifiedFn });
  assert.equal(onCanonMarket.inverted, false);
  assert.equal(onCanonMarket.side, 'buy');
  assert.equal(onCanonMarket.amount, 20n * ONE);

  // Older wallet without o.display on wire-canonical USDX / BTC falls back to orientDisplay (BTC / USDX).
  const btcUsdxOrd = {
    market: { base: U, quote: 'BTC' },
    side: 'sell',
    amount: (47570n * ONE).toString(),
    filled: '0',
    price: '2103',
  };
  const natRow = orderDisplayRow(btcUsdxOrd, { market: null, precFn, tkFn, isVerifiedFn });
  assert.equal(natRow.inverted, true);
  assert.deepEqual(natRow.market, { base: 'BTC', quote: U });
  assert.equal(natRow.side, 'buy');
  assert.ok(natRow.amount > 0n);
  assert.match(natRow.priceText, /USDX$/);
});
