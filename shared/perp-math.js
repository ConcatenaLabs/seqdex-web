// The integer arithmetic of the perpetuals (seqdex/perp, sections 2.4, 4.2 and 4.3), the same
// rules as seqdex's daemon/pkg/perpmath. Everything that is counted is a BigInt: a Number is
// refused, so no rounding of a float can reach a fee, a hedge, a quote or a margin figure.
//   price      1/100000000 USD per whole contract unit
//   size       base atoms, signed (a whole unit is 10^decimals atoms)
//   funding    1/2^32 price atoms, cumulative
//   USD figure 1/100000000 USD
import { MARKETS, BTC_MARKET, marketById, imrBpsOf } from './perp-catalog.js';

export const E8 = 100_000_000n;
export const BPS = 10_000n;
export const FUNDING_ONE = 1n << 32n;
export const FEE_BPS = 2n;
export const BTC_INIT_BPS = 9000n;
export const BTC_MAINT_BPS = 9500n;
export const MIN_PLEDGE_SATS = 50_000n;
// The decimals a price in BTC is shown and entered with: the cheapest markets are worth a few
// hundred satoshis, too few whole ones to tell two prices apart.
export const RATIO_DECIMALS = 12;
export const RATIO_ONE = 10n ** BigInt(RATIO_DECIMALS);
export const MAX = 10n ** 16n;   // the largest price and the largest size

const abs = (a) => (a < 0n ? -a : a);
const min = (a, b) => (a < b ? a : b);
const maxOf = (a, b) => (a > b ? a : b);
function int(v, what) {
  if (typeof v !== 'bigint') throw new TypeError(`${what} must be a BigInt`);
  return v;
}
function price(v) {
  if (int(v, 'price') < 1n || v > MAX) throw new RangeError('price outside its domain');
  return v;
}
function size(v) {
  if (int(v, 'size') === 0n || abs(v) > MAX) throw new RangeError('size outside its domain');
  return v;
}
function market(id) {
  const m = marketById(id);
  if (!m) throw new RangeError('unknown market');
  return m;
}
const scaleOf = (m) => 10n ** BigInt(m.decimals);
function cross(id) {
  if (id === BTC_MARKET) throw new RangeError('BTC has no pair against itself');
  return market(id);
}

// ---- division (every divisor is positive) ----
function divisor(v) { if (int(v, 'divisor') <= 0n) throw new RangeError('divisor must be positive'); return v; }
export function floorDiv(a, b) {
  const q = int(a, 'dividend') / divisor(b);
  return a % b < 0n ? q - 1n : q;
}
export function ceilDiv(a, b) { return -floorDiv(-int(a, 'dividend'), b); }
export function roundHalfAway(a, b) {
  divisor(b);
  const q = (2n * abs(int(a, 'dividend')) + b) / (2n * b);
  return a < 0n ? -q : q;
}

// ---- one position ----
// The USD a size is worth, rounded up.
export function notionalUsd(id, qty, p) {
  return ceilDiv(abs(size(qty)) * price(p), scaleOf(market(id)));
}
// Price and funding in one numerator, floored once.
export function positionPnl({ marketId, size: q, entryPrice, entryFunding = 0n }, p, funding = 0n) {
  const moved = (price(p) - price(entryPrice)) * FUNDING_ONE - (int(funding, 'funding') - int(entryFunding, 'funding'));
  return floorDiv(size(q) * moved, scaleOf(market(marketId)) * FUNDING_ONE);
}

// ---- a pair against BTC ----
// The signed satoshis of BTC-USD that go with `qty` of another market: the opposite side, to
// the nearest satoshi.
export function hedgeSatoshis(id, qty, basePrice, btcPrice) {
  return roundHalfAway(-size(qty) * price(basePrice) * E8, price(btcPrice) * scaleOf(cross(id)));
}
// A price in BTC, `one` parts to the bitcoin: 1e8 reads in satoshis.
export function btcRatio(basePrice, btcPrice, one = E8, round = roundHalfAway) {
  return round(price(basePrice) * int(one, 'ratio scale'), price(btcPrice));
}

// Whether the best bid is above the best ask. The levels of such a book are still each good by
// themselves; what it has no answer to is at which price the next order trades.
export const isCrossed = ({ bids, asks }) => bids.length > 0 && asks.length > 0 && bids[0].price > asks[0].price;
function checkBook(book, allowCrossed = false) {
  for (const [levels, up] of [[book.bids, false], [book.asks, true]]) {
    levels.forEach((l, i) => {
      price(l.price);
      if (size(l.size) < 0n) throw new RangeError('size outside its domain');
      if (i && (up ? l.price < levels[i - 1].price : l.price > levels[i - 1].price)) throw new Error('the book is not sorted');
    });
  }
  if (!allowCrossed && isCrossed(book)) throw new Error('the book is crossed');
}
// The book of a market against BTC, out of the two books in USD: its asks are the market's asks
// against the bids of BTC, its bids the market's bids against the asks of BTC, matched by the
// USD each level is worth. That worth stays exact from level to level (`depth`, in
// 1/10^16 USD); only the quote is rounded, never in the trader's favour: a bid down, an ask up.
// A crossed book gives none, except to be shown (`allowCrossed`): each side comes from one side of each.
export function impliedBtcBook(id, base, btc, { one = E8, allowCrossed = false } = {}) {
  const unit = scaleOf(cross(id));
  checkBook(base, allowCrossed); checkBook(btc, allowCrossed);
  const match = (a, b, round) => {
    const out = [];
    let i = 0, j = 0, left = 0n, right = 0n;
    while (i < a.length && j < b.length) {
      if (!left) left = a[i].size * a[i].price * (E8 / unit);
      if (!right) right = b[j].size * b[j].price;
      const depth = min(left, right);
      const quote = btcRatio(a[i].price, b[j].price, one, round);
      if (quote > 0n) out.push({ price: quote, depth, size: depth / (a[i].price * (E8 / unit)), basePrice: a[i].price, btcPrice: b[j].price });
      left -= depth; right -= depth;
      if (!left) i++;
      if (!right) j++;
    }
    return out;
  };
  return { bids: match(base.bids, btc.asks, floorDiv), asks: match(base.asks, btc.bids, ceilDiv) };
}

// A market's candles divided by BTC's at the same times. Open and close are exact ratios. Two
// candles do not say when within them each high and low fell, so a wick is the ratio of the two
// highs or of the two lows, widened to hold the body. A time BTC did not trade at takes its last
// close; one before BTC's first candle is left out.
export function btcRatioCandles(base, btc, { one = E8 } = {}) {
  const sorted = (c) => [...c].sort((x, y) => x.t - y.t);
  const ref = sorted(btc);
  const out = [];
  let k = 0, last = null;
  for (const c of sorted(base)) {
    while (k < ref.length && ref[k].t <= c.t) last = ref[k++];
    if (!last) continue;
    const b = last.t === c.t ? last : { o: last.c, h: last.c, l: last.c, c: last.c };
    const [o, h, l, cl] = [[c.o, b.o], [c.h, b.h], [c.l, b.l], [c.c, b.c]].map(([x, y]) => btcRatio(x, y, one));
    const all = [o, h, l, cl];
    out.push({ t: c.t, o, h: all.reduce(maxOf), l: all.reduce(min), c: cl, v: c.v });
  }
  return out;
}

// ---- fees ----
// A fill is { marketId, delta, price, aggressor }: one market's signed change in one step, and
// whether this side took the price (a resting order pays nothing).
// Fee in atoms of the settlement asset, `settleScale` USD atoms to one of them. A step that
// changes one market and BTC only, on opposite sides, pays once, on the larger of its two USD
// amounts: min + |difference| = max, so splitting the matched part from the rest changes
// nothing. Any other step pays for each market.
export function compositeFeeAtoms(fills, { settleScale = 1n, feeBps = FEE_BPS } = {}) {
  if (settleScale !== 1n && settleScale !== 100n) throw new RangeError('unknown settlement scale');
  if (int(feeBps, 'fee') < FEE_BPS || feeBps > BPS) throw new RangeError('fee outside its domain');
  if (!fills.length || new Set(fills.map((f) => f.marketId)).size !== fills.length) throw new Error('one fill per market');
  const charge = (usd) => (usd / settleScale) * feeBps / BPS;
  const taken = fills.map((f) => { const n = notionalUsd(f.marketId, f.delta, f.price); return f.aggressor ? n : 0n; });
  const paired = fills.length === 2 && fills.some((f) => f.marketId === BTC_MARKET) && (fills[0].delta > 0n) !== (fills[1].delta > 0n);
  return paired ? charge(taken.reduce(maxOf)) : taken.reduce((sum, n) => sum + charge(n), 0n);
}

// ---- the whole account ----
// account: { settleBalance, settleScale, realizedPnl, aux: [{ marketId, balance, initBps, maintBps }],
//            btcPledge: { sats, creditActive } | null, positions: [{ marketId, size, entryPrice, entryFunding }] }
// feeds[marketId]: { mark, twap, funding, sessionOpen }
function feedOf(feeds, id) {
  const f = feeds[id];
  if (!f) throw new Error(`no price for ${market(id).symbol}`);
  return f;
}
function marginAt(account, feeds, priceOf) {
  const cash = account.settleBalance * account.settleScale;
  const r = { raw: cash, init: cash, maint: cash, pnl: 0n, im: 0n, mm: 0n, notional: 0n };
  const hold = (id, balance, initBps, maintBps) => {
    const worth = balance * price(priceOf(feedOf(feeds, id)));
    const weigh = (w) => floorDiv(worth * w, scaleOf(market(id)) * BPS);
    r.raw += weigh(BPS); r.init += weigh(initBps); r.maint += weigh(maintBps);
  };
  for (const a of account.aux || []) if (a.balance > 0n) hold(a.marketId, a.balance, a.initBps, a.maintBps);
  const pledge = account.btcPledge;
  if (pledge && pledge.creditActive && pledge.sats > 0n) hold(BTC_MARKET, pledge.sats, BTC_INIT_BPS, BTC_MAINT_BPS);
  for (const p of account.positions) {
    const m = market(p.marketId), f = feedOf(feeds, p.marketId), px = priceOf(f);
    const n = notionalUsd(m.id, p.size, px);
    r.pnl += positionPnl(p, px, f.funding);
    r.notional += n;
    r.im += ceilDiv(n * BigInt(imrBpsOf(m, f.sessionOpen)), BPS);
    r.mm += ceilDiv(n * BigInt(m.mmrBps), BPS);
  }
  return r;
}
// The price of one market at which maintenance margin is no longer covered, every other price as
// it is; null when no price of it gets there. Never further away than it is: every price between
// the one now and this one is covered by marginAt's own count, roundings included.
function breachPrice(account, feeds, id, slack) {
  const m = market(id), f = feedOf(feeds, id), mark = f.mark;
  const pos = account.positions.find((p) => p.marketId === id);
  // What one price atom adds to equity less maintenance margin, over 10^decimals * 10^4.
  let slope = pos ? pos.size * BPS - abs(pos.size) * BigInt(m.mmrBps) : 0n;
  for (const a of account.aux || []) if (a.marketId === id) slope += a.balance * a.maintBps;
  if (id === BTC_MARKET && account.btcPledge && account.btcPledge.creditActive) slope += account.btcPledge.sats * BTC_MAINT_BPS;
  // Only this market's part of the margin moves with its price.
  const own = {
    settleBalance: 0n, settleScale: 1n, positions: pos ? [pos] : [],
    aux: (account.aux || []).filter((a) => a.marketId === id), btcPledge: id === BTC_MARKET ? account.btcPledge : null,
  };
  const ownSlack = (p) => { const r = marginAt(own, { [id]: f }, () => p); return r.maint + r.pnl - r.mm; };
  const rest = slack - ownSlack(mark);
  // Each rounding takes less than one atom from a figure that is otherwise a straight line in the
  // price: one for the result, one for each collateral, and for the margin one and a fraction.
  // With this much left at both ends of a range, no price inside it is short.
  const spare = BigInt(own.aux.length) + (own.btcPledge ? 1n : 0n) + 2n;
  const safe = (p) => rest + ownSlack(p) >= spare;
  if (!safe(mark)) return mark;
  if (!slope) return null;
  let near = mark, far = slope > 0n ? 1n : MAX;
  if (safe(far)) return null;
  while (abs(far - near) > 1n) {
    const mid = (near + far) / 2n;
    if (safe(mid)) near = mid; else far = mid;
  }
  return far;
}
export function portfolioHealth(account, feeds) {
  const now = marginAt(account, feeds, (f) => f.mark);
  const totalPnl = account.realizedPnl + now.pnl;
  const equity = now.raw + totalPnl, initEquity = now.init + totalPnl, maintEquity = now.maint + totalPnl;
  const slow = marginAt(account, feeds, (f) => f.twap ?? f.mark);
  // Both the price now and the average of the last minute have to say so.
  const liquidatable = maintEquity < now.mm && slow.maint + account.realizedPnl + slow.pnl < slow.mm;
  const slack = maintEquity - now.mm;
  const ids = new Set(account.positions.map((p) => p.marketId));
  if (ids.size && account.btcPledge && account.btcPledge.creditActive) ids.add(BTC_MARKET);
  const liquidation = [...ids].map((marketId) => {
    const mark = feedOf(feeds, marketId).mark;
    const at = slack > 0n ? breachPrice(account, feeds, marketId, slack) : mark;
    return { marketId, price: at, distanceBps: at == null ? null : abs(at - mark) * BPS / mark };
  });
  const near = liquidation.map((l) => l.distanceBps).filter((d) => d != null);
  return {
    collateral: now.raw, unrealizedPnl: now.pnl, totalPnl, notional: now.notional,
    equity, initEquity, maintEquity, im: now.im, mm: now.mm,
    available: initEquity - now.im,
    // 10000 with nothing at risk, 0 where maintenance margin takes all the equity.
    healthBps: now.mm === 0n ? (maintEquity >= 0n ? BPS : 0n) : maintEquity <= now.mm ? 0n : BPS - ceilDiv(now.mm * BPS, maintEquity),
    // Hundredths of one times; null when there is no equity to divide by.
    leverageE2: equity > 0n ? roundHalfAway(now.notional * 100n, equity) : null,
    liquidation, distanceBps: near.length ? near.reduce(min) : null, liquidatable,
  };
}

// Whether a fill only makes the position it meets smaller, and whether every fill of a step does:
// a pair against BTC reduces only when its BTC side does too.
export const reducesPosition = (held, delta) => !!held && delta !== 0n && (delta > 0n) !== (held.size > 0n) && abs(delta) <= abs(held.size);
export const reducesOnly = (positions, fills) => fills.every((f) => reducesPosition(positions.find((p) => p.marketId === f.marketId), f.delta));

// The account after a step's fills, for a preview. An increase realizes the position's result at
// the fill and starts the whole of it again there; a decrease keeps the entry of what is left.
export function applyFills(account, fills, feeds) {
  const slots = new Map(account.positions.map((p) => [p.marketId, p]));
  let realizedPnl = account.realizedPnl, increases = false;
  for (const f of fills) {
    const funding = feedOf(feeds, f.marketId).funding, old = slots.get(f.marketId);
    const q = (old ? old.size : 0n) + size(f.delta);
    const reduces = reducesPosition(old, f.delta);
    if (!reduces) increases = true;
    if (old) realizedPnl += positionPnl(reduces ? { ...old, size: -f.delta } : old, f.price, funding);
    if (q === 0n) slots.delete(f.marketId);
    else slots.set(f.marketId, reduces ? { ...old, size: q } : { marketId: f.marketId, size: q, entryPrice: f.price, entryFunding: funding });
  }
  const fee = compositeFeeAtoms(fills, { settleScale: account.settleScale });
  return {
    increases, fee,
    account: { ...account, realizedPnl, settleBalance: account.settleBalance - fee, positions: [...slots.values()].sort((a, b) => a.marketId - b.marketId) },
  };
}

// The lowest and highest price a market takes while its session is closed, rounded inwards.
export function collarOf(mark, collarBps) {
  const b = BigInt(collarBps);
  return { low: maxOf(1n, ceilDiv(price(mark) * (BPS - b), BPS)), high: floorDiv(mark * (BPS + b), BPS) };
}

// ---- an order before it is sent ----
// The worst price a market order takes: `bps` past the best one, rounded towards it.
export function slippageCap(best, buy, bps) {
  return (buy ? floorDiv : ceilDiv)(price(best) * (buy ? BPS + int(bps, 'slippage') : BPS - bps), BPS);
}
// What `qty` takes from a side of a book: { filled, cost, avg }, the average rounded against
// the order.
function takeSize(levels, qty, buy) {
  let left = qty, cost = 0n;
  for (const l of levels) {
    if (!left) break;
    const q = min(left, l.size);
    cost += q * l.price; left -= q;
  }
  const filled = qty - left;
  return { filled, cost, avg: filled ? (buy ? ceilDiv : floorDiv)(cost, filled) : null };
}
// The size the book of a market against BTC holds up to a price. A level matched in pieces is
// put together again before it is divided, so no atom of it is lost.
function pairSize(id, books, buy, within) {
  const fine = E8 / scaleOf(market(id)), worths = new Map();
  for (const l of impliedBtcBook(id, books.base, books.btc, { one: RATIO_ONE })[buy ? 'asks' : 'bids']) {
    if (!within(l.price)) break;
    worths.set(l.basePrice, (worths.get(l.basePrice) || 0n) + l.depth);
  }
  return [...worths].reduce((sum, [p, worth]) => sum + worth / (p * fine), 0n);
}
// The average price of `worth` (1/10^16 USD) of BTC on a side of its book; null when the book
// does not hold that much.
function takeWorth(levels, worth) {
  const FINE = E8 * E8;
  let left = worth, sats = 0n;
  for (const l of levels) {
    const n = min(left, l.size * l.price);
    sats += n * FINE / l.price; left -= n;
    if (!left) return roundHalfAway(worth * FINE, sats);
  }
  return null;
}
// A quote for an order: { fills, basePrice, btcPrice, ratio, filled, notional, short }, or null when
// there is nothing to price it with. `limit` is null for a market order, otherwise a price in
// USD, or in BTC (`RATIO_ONE` parts) for a pair against BTC. `cap`, in the same unit, is the worst
// price a market order takes: what the book holds past it is not filled, nor counted. Nothing is priced
// from a crossed book: only a limit order in USD, which takes no price from one, goes without this check.
export function quoteOrder({ marketId, pricedIn, side, size: qty, limit = null, cap = null, books }) {
  const m = market(marketId), buy = side === 'buy', inBtc = pricedIn === 'BTC';
  if (size(qty) < 0n) throw new RangeError('size outside its domain');
  if ((limit == null || inBtc) && (isCrossed(books.base) || (inBtc && isCrossed(books.btc)))) throw new Error('the book is crossed');
  const baseLevels = buy ? books.base.asks : books.base.bids;
  const btcLevels = inBtc ? (buy ? books.btc.bids : books.btc.asks) : [];
  if (inBtc && !btcLevels.length) return null;
  let filled = qty, basePrice, btcPrice = null;
  if (limit != null) {
    if (inBtc) btcPrice = btcLevels[0].price;
    basePrice = inBtc ? roundHalfAway(int(limit, 'limit') * btcPrice, RATIO_ONE) : limit;
  } else {
    const within = (p) => cap == null || (buy ? p <= int(cap, 'price cap') : p >= int(cap, 'price cap'));
    const t = inBtc
      ? takeSize(baseLevels, cap == null ? qty : min(qty, pairSize(marketId, books, buy, within)), buy)
      : takeSize(baseLevels.filter((l) => within(l.price)), qty, buy);
    if (!t.filled) return null;
    filled = t.filled; basePrice = t.avg;
    if (inBtc) btcPrice = takeWorth(btcLevels, t.cost * (E8 / scaleOf(m)));
    if (inBtc && btcPrice == null) return null;
  }
  const signed = buy ? filled : -filled;
  const fills = [{ marketId, delta: signed, price: price(basePrice), aggressor: true }];
  if (inBtc) {
    const hedge = hedgeSatoshis(marketId, signed, basePrice, btcPrice);
    if (!hedge) throw new RangeError('the amount is too small for a pair against BTC');
    fills.push({ marketId: BTC_MARKET, delta: hedge, price: btcPrice, aggressor: true });
  }
  return {
    fills, filled, basePrice, btcPrice, short: filled < qty,
    ratio: inBtc ? btcRatio(basePrice, btcPrice, RATIO_ONE, buy ? ceilDiv : floorDiv) : null,
    notional: notionalUsd(marketId, filled, basePrice),
  };
}
// The margin an order needs, in basis points of its worth, at the leverage chosen: never less
// than the markets it opens ask for.
export function marginRateBps({ marketId, pricedIn, leverage, sessionOpen = true }) {
  const own = maxOf(ceilDiv(BPS, BigInt(leverage)), BigInt(imrBpsOf(market(marketId), sessionOpen)));
  return own + (pricedIn === 'BTC' ? BigInt(MARKETS[BTC_MARKET].imrBps) : 0n);
}
// The largest size `available` USD opens at that rate, its fee included.
export function sizeForMargin(id, available, rateBps, p) {
  if (available <= 0n) return 0n;
  return available * BPS * scaleOf(market(id)) / ((rateBps + FEE_BPS) * price(p));
}

// ---- figures in words ----
// An exact integer of `decimals` decimals, grouped, to `digits` of them, half away from zero.
export function formatFixed(v, decimals, digits = decimals) {
  const shown = digits >= decimals ? int(v, 'figure') * 10n ** BigInt(digits - decimals) : roundHalfAway(v, 10n ** BigInt(decimals - digits));
  const s = abs(shown).toString().padStart(digits + 1, '0');
  const whole = s.slice(0, s.length - digits).replace(/\B(?=(\d{3})+$)/g, ',');
  return (shown < 0n ? '-' : '') + whole + (digits ? '.' + s.slice(-digits) : '');
}
// The same, every decimal kept and no zeros at the end: what goes into an input.
export function plainFixed(v, decimals) {
  const s = formatFixed(v, decimals).replace(/,/g, '');
  return s.includes('.') ? s.replace(/\.?0+$/, '') : s;
}
// For a chart and for a price's label only: nothing is counted from it.
export const toNumber = (v, decimals) => Number(v) / 10 ** decimals;
