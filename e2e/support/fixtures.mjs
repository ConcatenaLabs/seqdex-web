// The one market the checks run on: assets, prices, markets, orders, trades and candles, all
// fixed. Amounts are atoms, prices quote atoms per base atom, as the relay serves them.

// The browser's clock stands here (harness.mjs), so ages, expiries and candles never move.
export const NOW_MS = Date.UTC(2026, 5, 15, 12, 0, 0);
const NOW = NOW_MS / 1000;
const DAY = 86400;
const UNIT = 10n ** 8n;
const atoms = (units) => (BigInt(Math.round(units * 1e4)) * UNIT / 10_000n).toString();
const hex = (byte) => byte.repeat(32);
// Pool terms carry asset ids in internal byte order.
const internal = (id) => id.match(/../g).reverse().join('');

// tSEQ's id is the testnet policy asset the site knows by itself (shared/meta.js).
export const ID = Object.freeze({
  BTC: 'BTC',
  tSEQ: 'c8eccacf0953e1931cd31e434d8319101cc36e6c38b0e2104d8687552fae3e40',
  USDX: hex('bb'),
  EURX: hex('ee'),
  GOLD: hex('aa'),
  OILX: hex('11'),
  USDCe: hex('91'),
});

// [domain, ticker, name, precision, verified, supervised]
export const registry = {
  [ID.USDX]: ['sequentia.io', 'USDX', 'USD Stablecoin', 8, true, false],
  [ID.EURX]: ['sequentia.io', 'EURX', 'Euro Stablecoin', 8, true, false],
  [ID.GOLD]: ['sequentia.io', 'GOLD', 'Gold (troy ounce)', 8, true, false],
  [ID.OILX]: ['sequentia.io', 'OILX', 'Crude Oil (barrel)', 8, true, false],
  [ID.USDCe]: ['bridge.sequentia.io', 'USDC.e', 'Bridged USDC', 6, false, true],
};
export const prices = {
  BTC: { price: 100000 }, SEQ: { price: 0.2 }, USDX: { price: 1 },
  EURX: { price: 1.1 }, GOLD: { price: 4000 }, OILX: { price: 80 },
};

const ticker = (base, quote, last, change, baseVolume, quoteVolume, trades) => ({
  base, quote, last,
  high_24h: last * 1.05, low_24h: last * 0.95, best_ask: last * 1.0025, best_bid: last * 0.9975,
  change_pct_24h: change, volume_24h: baseVolume, quote_volume_24h: quoteVolume, trades_24h: trades,
  last_ts: NOW - 60,
  spark_7d: [0.97, 0.98, 0.96, 0.99, 1.01, 0.99, 1].map((x) => x * last),
});
// Five active markets, of $250,000, $40,000, $80,000, $11,000 and $5,000, and one with no trade.
export const tickers = [
  ticker(ID.USDX, ID.BTC, 1 / 100000, -2, 250000e8, 2.5e8, 64),
  ticker(ID.tSEQ, ID.USDX, 0.2, 3.5, 200000e8, 40000e8, 120),
  ticker(ID.GOLD, ID.USDX, 4000, 1.25, 20e8, 80000e8, 52),
  ticker(ID.tSEQ, ID.EURX, 0.18, -0.75, 55000e8, 10000e8, 32),
  ticker(ID.USDCe, ID.USDX, 100, 0.1, 5000e6, 5000e8, 10),
  { base: ID.OILX, quote: ID.BTC, last: 0, trades_24h: 0, volume_24h: 0, quote_volume_24h: 0, spark_7d: [] },
];

// ---- the tSEQ / USDX book, its prices in ten-thousandths of a USDX ----
let serial = 0;
const txid = () => (++serial).toString(16).padStart(64, '0');
function offer(sells, wants, units, num, den, kind) {
  const offerAmount = BigInt(atoms(units));
  const id = txid();
  const terms = { rate_num: String(num), rate_den: String(den), min_lot: '1000000' };
  return {
    offer_id: `offer-${serial}`,
    pair: { base_asset: sells, quote_asset: wants },
    trade_dir: 'TRADE_DIR_SELL',
    offer_asset: sells, want_asset: wants,
    offer_amount: offerAmount.toString(),
    want_amount: ((offerAmount * BigInt(num) + BigInt(den) - 1n) / BigInt(den)).toString(),
    base_amount: offerAmount.toString(),
    allow_partial: true, min_fill: '1000000',
    expires_at_unix: String(NOW + 7 * DAY),
    maker_pubkey: '02' + hex('5a'),
    ...(kind === 'leaf'
      ? { resting_leaf: { ...terms, operator_key: OPERATOR_KEY, operator_url: 'https://operator.invalid', order_id: `order-${serial}`, coin: id + ':0', value: offerAmount.toString() } }
      : { covenant: { ...terms, covenant_txid: id, covenant_vout: 0 } }),
  };
}
export const OPERATOR_KEY = '03' + hex('7c');
const ask = (price, units, kind) => offer(ID.tSEQ, ID.USDX, units, price, 10000, kind);
const bid = (price, units, kind) => offer(ID.USDX, ID.tSEQ, units, 10000, price, kind);

const poolTerms = {
  base: internal(ID.tSEQ), quote: internal(ID.USDX),
  bid_num: '1980', bid_den: '10000', ask_num: '2020', ask_den: '10000', min_lot: '1000000',
  reserve_base: atoms(100), reserve_quote: atoms(20), maker_key: '02' + hex('6b'),
  base_txid: hex('a1'), base_vout: 0, quote_txid: hex('b2'), quote_vout: 1,
};
const poolSide = (o, active) => { const { covenant, ...rest } = o; return { ...rest, pool: poolTerms, _active: atoms(active) }; };

const priced = (from, step, sizes, make) => sizes.map((units, i) => make(from + i * step, units));
const books = {
  seqob: {
    // Orders that sell tSEQ. The one at 0.1998 rests in an operator's tree: it is priced ahead
    // of every other, and the default view must not quote it.
    [`${ID.tSEQ}/${ID.USDX}`]: [
      ...priced(2005, 5, [1500, 2200, 1800, 4000, 3500, 6000], ask),
      ask(1998, 900, 'leaf'),
      poolSide(ask(2020, 1000), 700),
    ],
    // Orders that sell USDX: the same market's bids.
    [`${ID.USDX}/${ID.tSEQ}`]: [
      ...priced(1995, -5, [300, 420, 380, 800, 700, 1200], bid),
      poolSide(bid(1980, 200), 150),
    ],
  },
  'seqob-pln': {
    [`${ID.USDX}/BTC`]: [0, 1].map((i) => ({
      offer_id: `quote-${i}`,
      pair: { base_asset: ID.USDX, quote_asset: 'BTC' },
      trade_dir: i ? 'TRADE_DIR_BUY' : 'TRADE_DIR_SELL',
      base_amount: atoms(5000), want_amount: '5010000', offer_amount: '4990000',
      allow_partial: true, min_fill: '1000000', expires_at_unix: String(NOW + DAY),
      lightning: { ln_direction: i ? 3 : 2 },
    })),
  },
  'seqob-conf': {},
};
export const MOUNTS = Object.keys(books);

export function orderbook(mount, base, quote) {
  const offers = (books[mount][`${base}/${quote}`] || []);
  return {
    offers: offers.map(({ _active, ...o }) => o),
    statuses: offers.map((o) => ({ active_amount: o._active ?? o.offer_amount })),
  };
}
export function markets(mount) {
  if (mount === 'seqob-conf') {
    return [{ pair: { base_asset: ID.GOLD, quote_asset: ID.USDX, confidential: true }, n_orders: 0 }];
  }
  return Object.entries(books[mount]).map(([key, offers]) => {
    const [base, quote] = key.split('/');
    return { pair: { base_asset: base, quote_asset: quote, confidential: false }, n_orders: offers.length };
  });
}

export const rounds = [{
  txid: hex('c3'), state: 'final', anchor_depth: 12, clearer: '02' + hex('d4'),
  price: { base: ID.tSEQ, quote: ID.USDX, n: '2', d: '10' },
  fills: [{ offer_id: 'round-order-1', filled: atoms(40), credit: { value: atoms(8), asset: ID.USDX }, state: 'final' }],
  pool_moves: [],
}];

// ---- a market read either way round ----
const inverse = (x) => (x > 0 ? 1 / x : x);
export function tickerOf(base, quote) {
  const same = tickers.find((t) => t.base === base && t.quote === quote);
  if (same) return same;
  const t = tickers.find((x) => x.base === quote && x.quote === base);
  return t ? {
    ...t, base, quote, last: inverse(t.last), high_24h: inverse(t.low_24h), low_24h: inverse(t.high_24h),
    best_ask: inverse(t.best_bid), best_bid: inverse(t.best_ask),
    change_pct_24h: 100 / (1 + t.change_pct_24h / 100) - 100,
    volume_24h: t.quote_volume_24h, quote_volume_24h: t.volume_24h,
  } : null;
}
// A wave that ends at the market's last price: every candle has a body, and both colours show.
export function candles(t, interval, limit) {
  const n = Math.min(limit, 120);
  const end = Math.floor(NOW / interval) * interval;
  const at = (i) => t.last * (1 + 0.03 * Math.sin((n - i) / 5) + 0.01 * Math.sin((n - i) / 1.7));
  return Array.from({ length: n }, (_, k) => {
    const o = at(k), c = at(k + 1);
    return { t: end - (n - 1 - k) * interval, o, c, h: Math.max(o, c) * 1.004, l: Math.min(o, c) * 0.996, v: (100 + 40 * (k % 7)) * 1e8 };
  });
}
const RAILS = ['onchain-fill', 'leaf-resting', 'clearing-round', 'lightning'];
// Oldest first, as the relay serves them.
export function trades(t, limit) {
  return Array.from({ length: Math.min(limit, 24) }, (_, k) => ({
    price: t.last * (1 + 0.001 * ((k % 5) - 3)), size: Math.round((50 + 25 * (k % 6)) * 1e8),
    side: k % 3 ? 'buy' : 'sell', rail: RAILS[k % RAILS.length], ts: NOW - (24 - k) * 300,
  }));
}

// ---- what the connected wallet holds and has on the books ----
const HOUR_MS = 3600_000;
const seqUsdx = { base: ID.tSEQ, quote: ID.USDX }, goldUsdx = { base: ID.GOLD, quote: ID.USDX };
export const ADDRESS = 'tsq1qe2efixturefixturefixturefixture0000';
export const wallet = {
  balances: {
    total: { BTC: atoms(0.5), [ID.USDX]: atoms(12000), [ID.tSEQ]: atoms(10000), [ID.GOLD]: atoms(1.5) },
    spendable: { BTC: atoms(0.5), [ID.USDX]: atoms(12000), [ID.tSEQ]: atoms(10000), [ID.GOLD]: atoms(1.5) },
    arriving: { [ID.tSEQ]: atoms(500) },
  },
  orders: {
    orders: [
      { order: 'open-sell', market: seqUsdx, side: 'sell', price: atoms(0.25), at: NOW_MS - 5 * HOUR_MS, amount: atoms(1000), filled: atoms(250), holds: atoms(750), state: 'open', can_take_back: true, fills: [] },
      { order: 'open-buy', market: goldUsdx, side: 'buy', price: atoms(3900), at: NOW_MS - 2 * HOUR_MS, amount: atoms(1), filled: '0', holds: atoms(3900), state: 'open', can_take_back: false, take_back_from_text: '16 Jun, 10:00', fills: [] },
      { order: 'done-sell', market: seqUsdx, side: 'sell', price: atoms(0.21), at: NOW_MS - 30 * HOUR_MS, amount: atoms(400), filled: atoms(400), holds: '0', state: 'filled', settled: true, fills: [] },
    ],
    trades: [
      { trade: 'trade-1', market: seqUsdx, side: 'buy', at: NOW_MS - 8 * HOUR_MS, state: 'settled', fills: [{ base: atoms(600), quote: atoms(120), state: 'settled' }] },
      { trade: 'trade-2', market: goldUsdx, side: 'sell', at: NOW_MS - 26 * HOUR_MS, state: 'sent', fills: [{ base: atoms(0.25), quote: atoms(1000), state: 'sent' }] },
    ],
  },
  channels: {
    deployed: true,
    channels: [
      { kind: 'BTC', scid: '101x1x0', spendable: atoms(0.02), receivable: atoms(0.03) },
      { kind: ID.USDX, scid: '102x1x0', spendable: atoms(500), receivable: atoms(1500) },
    ],
  },
  operator: {
    operator: OPERATOR_KEY, server: 'https://operator.invalid', forfeit_window_seconds: 600,
    assets: [ID.tSEQ, ID.USDX].map((asset) => ({ asset, fees: { offboard_ppm: 100, offboard_base: 10 } })),
  },
  leaves: { leaves: { [ID.USDX]: { total: atoms(75), states: { live: atoms(75) } } } },
};

// ---- the perpetuals: 25 markets priced in 1/1e8 USD, as the relay serves them ----
// [price, its change in a day in percent, a day's volume in USD], by market id. Shares trade in
// sessions and are closed at this hour; the other session markets are open.
const PERPS = [
  [100000, 2, 2.4e9], [3000, 1, 1.1e9], [150, -3, 4e8], [0.2, 3.5, 2e6], [2.5, -1, 9e7], [40, 4, 6e7], [50, -2, 1e7], [0.2, 1.5, 8e7],
  [180, 1.2, 5e8], [300, -2.5, 6e8], [400, 3, 2e8], [200, 0.4, 3e8], [220, 0.6, 2e8], [190, -0.3, 1e8], [600, 1.1, 2e8], [450, 0.2, 2e8], [250, -4, 9e7], [60, 5, 4e7],
  [6000, 0.5, 8e8], [22000, 0.8, 7e8], [4000, 0.9, 3e8], [50, 1.4, 8e7], [80, -1.6, 2e8], [84, -1.5, 1e8], [4.5, 0.7, 3e7],
];
const PERP_DECIMALS = [8, 8, 6, 8, 6, 6, 8, 4, ...Array(17).fill(6)];
export const PERP_COUNT = PERPS.length;
const e8 = (usd) => String(Math.round(usd * 1e8));
const perpSize = (id, units) => String(Math.round(units * 10 ** PERP_DECIMALS[id]));
export const perpMarkets = PERPS.map(([price, change, volume], id) => ({
  market_id: id, mark: e8(price), twap60: e8(price), funding: '0', funding_rate_e8: id ? '2500' : '1250',
  open_24h: e8(price / (1 + change / 100)), high_24h: e8(price * 1.03), low_24h: e8(price * 0.97), volume_usd_24h: e8(volume),
  session_open: !(id >= 8 && id <= 17), halted: false,
}));
// Twelve levels a side, five hundredths of a percent apart, each worth some $30,000 more than the last.
export function perpBook(id) {
  const [price] = PERPS[id];
  const side = (way) => Array.from({ length: 12 }, (_, i) => {
    const p = price * (1 + way * 0.0005 * (i + 1));
    return { price: e8(p), size: perpSize(id, 30000 * (i + 1) / price) };
  });
  return { bids: side(-1), asks: side(1) };
}
// What the live relay serves, in its own shapes: keys and ids as lists of bytes, amounts as bare numbers.
// Its quotes are the levels above, one quote each. A maker also quotes in BTC, which is in no USD book.
const bytes = (byte, n = 32) => Array(n).fill(byte);
const SIGNATURE = bytes(5, 64);
export const perpMakers = [{
  Maker: bytes(0x6d), SettleAsset: bytes(0xbb), ReserveAtoms: 250000000000, Collateral: 9, LiqBondAtoms: 100000000,
  FeeBPS: 2, ExpiresAt: NOW + 60, SeqNo: 1, Signature: SIGNATURE,
}];
export function perpQuotes(id, { bids, asks } = perpBook(id)) {
  const quote = (Side, k, { price, size }, PricedInBTC = false) => ({
    Maker: bytes(0x6d), MarketID: id, PricedInBTC, Side, PriceE8: Number(price), SizeAtoms: Number(size), MaxIMRBPS: 500,
    StateSeqHint: 1, SessionOpen: !(id >= 8 && id <= 17), ExpiresAt: NOW + 30, QuoteID: [Side, k, ...bytes(7, 30)], Signature: SIGNATURE,
  });
  return [...bids.map((l, k) => quote(1, k, l)), ...asks.map((l, k) => quote(2, k, l)), ...(id ? [quote(1, 99, { price: 7, size: 1 }, true)] : [])];
}
export const perpLocks = [{
  Bitcoin: { TxID: [...bytes(0x1c, 31), 0x2d], Vout: 1 }, LockScript: [0x51, 0x20, ...bytes(0x3e)], Deadline: 143500, Maker: bytes(0x6d), Signature: 'BQU=',
}];
export const perpCross = { digest_a: hex('a1'), digest_b: hex('b2'), state: 'locked' };
export function perpCandles(id, interval, limit) {
  const wave = candles({ last: PERPS[id][0] }, interval, limit);
  // BTC moves on its own, so a price in BTC is not the price in dollars drawn to another scale.
  const own = (x, k) => x * (id ? 1 : 1 + 0.02 * Math.sin((wave.length - k) / 3));
  return wave.map((c, k) => {
    const [o, cl] = [own(c.o, k), own(c.c, k + 1)];
    return { t: c.t, o: e8(o), c: e8(cl), h: e8(Math.max(o, cl) * 1.004), l: e8(Math.min(o, cl) * 0.996), v: perpSize(id, 100 + 40 * (k % 7)) };
  });
}
export const perpTrades = (id, limit) => trades({ last: PERPS[id][0] }, limit)
  .map((t, k) => ({ price: e8(t.price), size: perpSize(id, 1 + k % 6), side: t.side, ts: t.ts }));

// The perpetuals account of a wallet that keeps one: $10,000, two ETH
// bought against BTC at 2,900, and an order on the book.
export const perpAccount = {
  settle: { ticker: 'USDC', decimals: 6, balance: '10000000000' }, realized_pnl_usd: '0', collateral: [], btc_pledge: null,
  positions: [
    { market_id: 0, size: '-5800000', entry_price: e8(100000), entry_funding: '0' },
    { market_id: 1, size: '200000000', entry_price: e8(2900), entry_funding: '0' },
  ],
  orders: [{ order: 'perp-1', market_id: 20, priced_in: 'USD', side: 'buy', size: '500000', filled: '0', price: e8(3900) }],
};
