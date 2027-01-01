// The relay, the registry and the prices, answered from the fixtures. `answer` gives a path's
// JSON, or null for one the fixtures do not know: the harness fails the check on it, so a
// request the site starts to make has to be mocked before it can pass.
import * as F from './fixtures.mjs';

const MARKET = /^\/v1\/market\/([^/]+)\/([^/]+)\/(ticker|candles|trades|fills|orderbook)$/;

export function isRelayPath(path) {
  return path === '/prices' || path.startsWith('/registry/') || path.startsWith('/seqob');
}

export function answer(url) {
  const path = url.pathname;
  if (path === '/prices') return F.prices;
  if (path === '/registry/index.minimal.json') return F.registry;
  const mount = F.MOUNTS.find((m) => path.startsWith(`/${m}/`));
  if (!mount) return null;
  const sub = path.slice(mount.length + 1);
  if (sub === '/v1/markets') return { markets: F.markets(mount) };
  if (mount === 'seqob' && sub === '/v1/tickers') return { tickers: F.tickers };
  if (mount === 'seqob' && sub === '/v1/rounds') return { rounds: F.rounds };
  const m = MARKET.exec(sub);
  if (!m) return null;
  const [base, quote] = [m[1], m[2]].map(decodeURIComponent);
  const t = F.tickerOf(base, quote);
  if (!t) return null;
  const number = (key, fallback) => Number(url.searchParams.get(key) || fallback);
  switch (m[3]) {
    case 'ticker': return t;
    case 'candles': return { candles: F.candles(t, number('interval', 3600), number('limit', 200)) };
    case 'trades': return { trades: F.trades(t, number('limit', 60)) };
    case 'fills': return { fills: [] };
    default: return F.orderbook(mount, base, quote);
  }
}
