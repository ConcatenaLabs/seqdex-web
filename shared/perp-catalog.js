// The 25 perpetual markets of the launch catalog (seqdex/perp, section 2.3), each priced in US
// dollars. Every market but BTC also trades as a pair against BTC (section 2.4): the same
// market and BTC-USD, filled together. Pure data: prices and sessions come from the relay.

// The filter chips of the Tickers panel, in order, and the order of its groups.
export const CLASSES = Object.freeze(['Crypto', 'Equities', 'Indices', 'Commodities']);

// Whether a market trades around the clock, in sessions, or in sessions over futures that roll.
export const REGIME = Object.freeze({ CRYPTO_24_7: 0, SESSION_TRADFI: 1, SESSION_ROLL_COMMODITY: 2 });

export const BTC_MARKET = 0;
const { CRYPTO_24_7: ALWAYS, SESSION_TRADFI: SESSION, SESSION_ROLL_COMMODITY: ROLL } = REGIME;

// [base, name, class, regime, decimals, max leverage, IMR, MMR, liquidation penalty, closed collar],
// the last four in basis points. A market's id is its place in the list. The leverage of the
// 667 bps tier is the specification's rounded figure.
const ROWS = [
  ['BTC', 'Bitcoin', 'Crypto', ALWAYS, 8, 40, 250, 125, 50, 0],
  ['ETH', 'Ethereum', 'Crypto', ALWAYS, 8, 25, 400, 200, 60, 0],
  ['SOL', 'Solana', 'Crypto', ALWAYS, 6, 20, 500, 250, 75, 0],
  ['SEQ', 'Sequence', 'Crypto', ALWAYS, 8, 10, 1000, 500, 100, 0],
  ['XRP', 'XRP', 'Crypto', ALWAYS, 6, 20, 500, 250, 75, 0],
  ['HYPE', 'Hyperliquid', 'Crypto', ALWAYS, 6, 10, 1000, 500, 100, 0],
  ['ZEC', 'Zcash', 'Crypto', ALWAYS, 8, 10, 1000, 500, 100, 0],
  ['DOGE', 'Dogecoin', 'Crypto', ALWAYS, 4, 10, 1000, 500, 100, 0],
  ['NVDA', 'NVIDIA', 'Equities', SESSION, 6, 20, 500, 250, 75, 500],
  ['TSLA', 'Tesla', 'Equities', SESSION, 6, 20, 500, 250, 75, 500],
  ['MSTR', 'Strategy', 'Equities', SESSION, 6, 15, 667, 333, 90, 500],
  ['AAPL', 'Apple', 'Equities', SESSION, 6, 20, 500, 250, 75, 500],
  ['AMZN', 'Amazon', 'Equities', SESSION, 6, 20, 500, 250, 75, 500],
  ['GOOGL', 'Alphabet', 'Equities', SESSION, 6, 20, 500, 250, 75, 500],
  ['META', 'Meta', 'Equities', SESSION, 6, 20, 500, 250, 75, 500],
  ['MSFT', 'Microsoft', 'Equities', SESSION, 6, 20, 500, 250, 75, 500],
  ['COIN', 'Coinbase', 'Equities', SESSION, 6, 15, 667, 333, 90, 500],
  ['HOOD', 'Robinhood', 'Equities', SESSION, 6, 15, 667, 333, 90, 500],
  ['SP500', 'S&P 500', 'Indices', SESSION, 6, 40, 250, 125, 50, 300],
  ['US100', 'US 100', 'Indices', SESSION, 6, 40, 250, 125, 50, 300],
  ['XAU', 'Gold', 'Commodities', SESSION, 6, 25, 400, 200, 60, 300],
  ['XAG', 'Silver', 'Commodities', SESSION, 6, 20, 500, 250, 75, 300],
  ['WTI', 'WTI crude oil', 'Commodities', ROLL, 6, 20, 500, 250, 75, 300],
  ['BRENT', 'Brent crude oil', 'Commodities', ROLL, 6, 20, 500, 250, 75, 300],
  ['COPPER', 'Copper', 'Commodities', ROLL, 6, 15, 667, 333, 90, 300],
];

const UNIT_PREFIX = { Crypto: 'CRYPTO', Equities: 'EQ', Indices: 'IDX', Commodities: 'COM' };
// The name its feed is identified by. SEQ is an issued asset and is identified by its asset id.
const unitOf = (base, cls) => (base === 'BTC' ? 'BTC' : base === 'SEQ' ? null : `${UNIT_PREFIX[cls]}:${base}:v1`);

export const MARKETS = Object.freeze(ROWS.map(([base, name, cls, regime, decimals, maxLeverage, imrBps, mmrBps, liqPenaltyBps, closedCollarBps], id) => Object.freeze({
  id, base, symbol: `${base}-USD`, name, class: cls, regime, decimals, maxLeverage,
  imrBps, mmrBps, liqPenaltyBps, closedCollarBps, unit: unitOf(base, cls),
})));

// The markets that also trade against BTC.
export const CROSS_MARKETS = Object.freeze(MARKETS.filter((m) => m.id !== BTC_MARKET));

export const marketById = (id) => (Number.isInteger(id) && id >= 0 && id < MARKETS.length ? MARKETS[id] : null);
export const marketsOfClass = (cls) => MARKETS.filter((m) => m.class === cls);

// 'ETH-USD' or 'ETH-BTC', as an address names a market and what it is priced in.
export const symbolOf = (market, pricedIn = 'USD') => `${market.base}-${pricedIn}`;
export function parseSymbol(raw) {
  const m = /^([A-Z0-9]{1,8})-(USD|BTC)$/.exec(String(raw || '').trim().toUpperCase());
  const market = m && MARKETS.find((x) => x.base === m[1]);
  if (!market || (m[2] === 'BTC' && market.id === BTC_MARKET)) return null;
  return { market, pricedIn: m[2] };
}

// The leverage a market allows now: margin requirements double while its session is closed.
export const maxLeverageOf = (market, sessionOpen = true) => (sessionOpen ? market.maxLeverage : Math.max(1, Math.floor(market.maxLeverage / 2)));
export const imrBpsOf = (market, sessionOpen = true) => (sessionOpen ? market.imrBps : market.imrBps * 2);
