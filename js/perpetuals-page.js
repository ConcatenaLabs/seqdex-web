// The Perpetuals view (perpetuals.html?market=ETH-USD or ETH-BTC): the terminal of a pair's page
// over the 25 markets of shared/perp-catalog.js, each priced in US dollars or, all but BTC, in
// BTC. The relay's figures and the wallet's account are read by shared/perp-feed.js; every fee,
// hedge, quote and margin figure is counted in whole numbers by shared/perp-math.js. The wallet
// keeps the account and the keys: opening it, moving its margin, an order, a pledge and an exit
// are requests it asks its owner about.
import { $, el, openConnectModal, openDialog } from '../shared/app.js';
import { statusLine } from '../shared/status-line.js';
import { onEndpointsChange } from '../shared/endpoints.js';
import { amountAtoms, priceAtoms } from '../shared/market-book.js';
import { settlementAssets } from '../shared/meta.js';
import * as P from '../shared/provider.js';
import * as LW from '../shared/vendor/lightweight-charts/lightweight-charts.standalone.production.mjs';
import { createPriceChart, INTERVALS, intervalOf } from '../shared/chart.js';
import {
  CLASSES, MARKETS, CROSS_MARKETS, BTC_MARKET, marketById, marketsOfClass, parseSymbol, symbolOf, maxLeverageOf,
} from '../shared/perp-catalog.js';
import {
  E8, BPS, BTC_INIT_BPS, RATIO_DECIMALS, RATIO_ONE, ceilDiv, roundHalfAway,
  impliedBtcBook, portfolioHealth, positionPnl, hedgeSatoshis, applyFills, reducesPosition, reducesOnly, compositeFeeAtoms,
  isCrossed, collarOf, slippageCap, quoteOrder, marginRateBps, sizeForMargin, formatFixed, plainFixed, toNumber,
} from '../shared/perp-math.js';
import { fetchFeeds, fetchBtcFeeds, btcFeed, fetchBook, fetchCandles, fetchTrades, parseAccount } from '../shared/perp-feed.js';
import { fetchMakers, live as unexpired } from '../shared/perp-relay.js';
import { marginAction, marginAssets, walletAtoms, planMargin, vaultActions, planPledge } from '../shared/perp-account.js';
import { fmtPrice } from './tickers-panel.js';
import { subscribe, state, refresh } from './store.js';
import { go } from './nav.js';

const POLL_MS = 10_000;
const DEPTH_ROWS = 10;
const NONE = '-';                 // where there is no figure
const SLIPPAGE_BPS = 100n;        // a market order never pays more than 1% past the best price
const INT_KEY = 'seqdex.perp.interval', TYPE_KEY = 'seqdex.perp.chartType';
const NOT_SERVED = 'This wallet does not offer perpetuals yet.';
const kept = {
  get(k, d) { try { return localStorage.getItem(k) || d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* no storage */ } },
};
const abs = (v) => (v < 0n ? -v : v);

// ---- small builders ----
function button(cls, text, id, onclick) {
  const b = el('button', cls, text);
  b.type = 'button';
  if (id) b.id = id;
  if (onclick) b.onclick = onclick;
  return b;
}
const div = (cls, id, ...kids) => { const d = el('div', cls); if (id) d.id = id; d.append(...kids); return d; };
const press = (box, on) => { for (const b of box.querySelectorAll('button')) b.setAttribute('aria-pressed', String(on(b))); };
// A row of buttons of which one is pressed; `data` is the name its value is kept under.
function tabs(cls, id, data, items, onpick) {
  const box = div(cls, id);
  for (const [value, label] of items) {
    const b = button(null, label, null, () => onpick(value));
    b.dataset[data] = value;
    b.setAttribute('aria-pressed', 'false');
    box.appendChild(b);
  }
  return box;
}

function buildPage(root) {
  // The market header strip.
  const pair = button('t-pair-btn', null, 'pairSwitchBtn');
  pair.setAttribute('aria-haspopup', 'dialog');
  const av = el('span', 't-av'); av.id = 'sumAv';
  const name = el('span', 't-pair-txt'); name.id = 'pairName';
  pair.append(av, name, el('span', 't-pair-caret', '▾'), el('kbd', 't-kbd', '/'));
  const about = el('span', 't-pair-sub'); about.id = 'pairAbout';
  const metrics = div('t-mbar-metrics');
  const last = el('span', 't-last', NONE); last.id = 'lastPrice';
  const sub = el('span', 't-last-sub'); sub.id = 'lastUsd';
  metrics.append(div('t-metric price', null, last, sub));
  for (const [label, id, cls] of [['24h Change', 'lastChange', ''], ['24h High', 'statHigh', ' wide-m'], ['24h Low', 'statLow', ' wide-m'], ['24h Volume', 'statVol', ''], ['Funding / 1h', 'statFunding', '']]) {
    const v = el('span', 'num', NONE); v.id = id;
    metrics.append(div('t-metric' + cls, null, el('span', 't-k', label), v));
  }
  const session = el('span', 't-badge pp-session wait', 'Waiting for prices'); session.id = 'sessionBadge';
  const details = div('t-metric', null, about, div('t-mbar-badges', null, session));
  const mbar = div('t-card t-mbar', null, div('t-mbar-pair', null, pair, details), metrics);

  // Tickers | Chart | Order Book & Trades | Order Ticket.
  const side = el('aside', 't-card t-tickers-side'); side.id = 'tickersSide';
  const close = button('cm-close t-tk-close', '✕', 'tickersClose'); close.setAttribute('aria-label', 'Close tickers panel');
  side.append(div('t-head', null, el('h2', null, 'Tickers'), el('span', 't-sp'), close), div('t-tk-host', 'tickers'));

  const chart = el('section', 't-card t-chart'); chart.id = 'chartCard';
  const note = div('t-note', 'chartNote');
  chart.append(
    div('t-head pp-tools', null, el('span', 't-sp'), div('pp-unit', null, el('span', 't-k', 'Priced in:'), div('t-tabs sm', 'pricedIn'))),
    div('t-head', null, div('t-tabs sm', 'intervalTabs'), el('span', 't-sp'), div('t-tabs sm', 'typeTabs')),
    div('t-chartbox', null, div('t-legend', 'legend'), div('t-cv', 'priceChart'), note),
  );

  const book = el('section', 't-card t-book'); book.id = 'bookCard';
  const err = div('t-book-err', 'bookErrBar'); err.hidden = true;
  const head = (...ids) => div('hd', null, ...ids.map((id) => { const s = el('span'); s.id = id; return s; }));
  const trades = div('t-trades', 'tradesPane', head('htPrice', 'htAmount', 'htTime'), div('t-trades-list', 'trades')); trades.hidden = true;
  book.append(div('t-head', null, div('t-tabs', 'bookTabs')), err,
    div('t-book-pane', 'bookPane', head('hPrice', 'hAmount', 'hTotal'), div('t-asks', 'asks'), div('t-spread', 'spread'), div('t-bids', 'bids')), trades);

  const ticket = el('section', 't-card t-ticket-card'); ticket.id = 'ticketCard';
  const shut = button('cm-close', '✕', 'sheetClose'); shut.setAttribute('aria-label', 'Close order ticket');
  const title = el('span', 't-sheet-title'); title.id = 'sheetTitle';
  ticket.append(div('t-sheet-head', null, title, shut), div('t-ticket', 'orderForm'));

  const term = div('t-term pp-term', 'termGrid', side, chart, book, ticket); term.dataset.mobTab = 'chart';
  const blotter = div('t-card t-bottom', null, div('t-head', null, div('t-tabs', 'posTabs')), div('t-scroll', 'posBox'));
  const bar = div('t-phone-bar', null, div('t-phone-bal', 'phBal'), div('t-phone-btns', null, button('t-go buy', 'Buy / Long', 'phBuy'), button('t-go sell', 'Sell / Short', 'phSell')));
  root.replaceChildren(mbar, div('t-mob-tabs', 'mobTabs'), div('t-tk-shade', 'tkShade'), term, blotter, div('t-sheet-shade', 'shade'), bar);
}

// ---- the Tickers panel: the catalog in its classes, filtered by chip and by search ----
function mountPerpTickers(host, { current, onPick }) {
  let cls = 'All', query = '', unit = null, rows = [];
  const search = el('input');
  search.type = 'search'; search.placeholder = 'Search market…'; search.autocomplete = 'off';
  search.setAttribute('aria-label', 'Search market');
  search.oninput = () => { query = search.value.trim().toLowerCase(); filter(); };
  const chips = div('t-chips', 'classChips');
  chips.setAttribute('role', 'group'); chips.setAttribute('aria-label', 'Filter by class');
  for (const c of ['All', ...CLASSES]) {
    const b = button('t-chip', null, null, () => { cls = c; filter(); });
    b.dataset.c = c;
    b.appendChild(el('span', 't-chip-lbl', c));
    chips.appendChild(b);
  }
  const table = el('table', 't-tkr'), body = el('tbody'), hr = el('tr');
  for (const [label, c] of [['Name', 'c-nm'], ['Last', 'r c-last'], ['24h', 'r c-chg'], ['Vol', 'r c-vol']]) hr.appendChild(el('th', c, label));
  const thead = el('thead'); thead.appendChild(hr);
  table.append(thead, body);
  const none = el('p', 't-empty', 'No market matches.'); none.hidden = true;
  host.replaceChildren(div('t-ctl compact', null, div('t-ctl-top', null, div('t-search-wrap', null, search)), chips), div('t-tkbox', null, table), none);

  function build() {
    unit = current().pricedIn;
    rows = []; body.textContent = '';
    for (const c of CLASSES) {
      const group = el('tr', 'pp-grp'), cell = el('td', null, c);
      cell.colSpan = 4; group.appendChild(cell); group.dataset.group = c;
      body.appendChild(group);
      for (const m of marketsOfClass(c)) {
        if (unit === 'BTC' && m.id === BTC_MARKET) continue;
        const tr = el('tr'); tr.dataset.market = symbolOf(m, unit);
        const link = el('a', 't-row-link'); link.href = 'perpetuals.html?market=' + symbolOf(m, unit); link.title = m.name;
        const badge = el('span', 't-badge unv', 'Closed');
        const stack = el('span', 't-badge-stack'); stack.hidden = true; stack.appendChild(badge);
        link.append(div('t-pair-line', null, el('span', 't-base', m.base)), stack);
        const price = el('span', 't-last-main', NONE), chg = el('td', 'r t-chg', NONE), vol = el('td', 'r', NONE);
        const nm = el('td', 'nm'), lastTd = el('td', 'r');
        nm.appendChild(link);
        lastTd.appendChild(div('t-last-top', null, price, el('span', 'qt', unit)));
        tr.append(nm, lastTd, chg, vol);
        // The link is followed by the page; a click beside it opens the same market.
        tr.onclick = (e) => { if (!e.target.closest('a')) go(link.href); onPick(); };
        body.appendChild(tr);
        rows.push({ m, tr, group, badge, stack, price, chg, vol });
      }
    }
    filter();
  }
  function filter() {
    for (const b of chips.children) { const on = b.dataset.c === cls; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); }
    const shown = new Set();
    for (const r of rows) {
      const hit = (cls === 'All' || r.m.class === cls) && (!query || `${symbolOf(r.m, unit)} ${r.m.name}`.toLowerCase().includes(query));
      r.tr.hidden = !hit;
      if (hit) shown.add(r.group);
    }
    for (const g of body.querySelectorAll('.pp-grp')) g.hidden = !shown.has(g);
    none.hidden = shown.size > 0;
  }
  return {
    focus() { search.focus(); },
    paint(figuresOf) {
      if (unit !== current().pricedIn) build();
      for (const r of rows) {
        const f = figuresOf(r.m);
        r.tr.classList.toggle('cur', r.m === current().market);
        r.price.textContent = f.price;
        r.chg.textContent = f.change.text; r.chg.className = 'r t-chg ' + f.change.cls;
        r.vol.textContent = f.volume;
        r.badge.textContent = f.halted ? 'Halted' : 'Closed';
        r.stack.hidden = !(f.halted || f.closed);
      }
    },
  };
}

export function mountPerpetuals(root, life) {
  buildPage(root);
  let cur = null;                        // { market, pricedIn }
  let feeds = null, btcFeeds = {}, feedError = false;
  // { base, btc, shown, crossed }: `shown` is the book on the page. One put together from a bid above an
  // ask is shown, and no order is counted from it.
  let books = null, bookError = false;
  let candles = [], trades = [];
  // The wallet's account: `kind` is 'none', 'unserved', 'unread', 'unopened' or 'ready', and
  // `offer` what can be done about its margin ('open', 'adjust' or null).
  let acct = { kind: 'none', key: null, data: null, offer: null };
  let makers = null;                     // who opens accounts now, read while one can be opened
  let reads = 0, feedReads = 0, acctReads = 0;
  let intervalKey = intervalOf(kept.get(INT_KEY, '1H')).key, chartType = kept.get(TYPE_KEY, 'candles') === 'line' ? 'line' : 'candles';
  let side = 'buy', type = 'market', leverage = 5, busy = false, blotterTab = 'positions';
  const status = statusLine(() => $('fStatus'));

  const inBtc = () => cur.pricedIn === 'BTC';
  const label = (market, unit = cur.pricedIn) => `${market.base}/${unit}`;
  const accountKey = () => { const a = P.account(); return a && a.address ? P.activeConnector().id + ':' + a.address : null; };
  const ready = () => acct.kind === 'ready' && acct.key === accountKey();
  const marginOffer = () => (acct.key && acct.key === accountKey() ? acct.offer : null);
  // Why there is no account to show; null while there is one.
  const noAccount = () => {
    const key = accountKey();
    if (!key) return 'Connect a wallet to see your margin.';
    if (acct.key !== key) return 'Reading your account…';
    return { unserved: NOT_SERVED, unread: 'Your account could not be read from the wallet.', unopened: 'You have no perpetuals account yet.' }[acct.kind] || null;
  };
  const pairFeed = () => inBtc() ? btcFeeds[cur.market.id] : null;
  const sessionOpen = (f) => f.sessionOpen && (!inBtc() || (feeds[BTC_MARKET]?.sessionOpen !== false && pairFeed()?.sessionOpen !== false));
  const btcMark = () => (feeds && feeds[BTC_MARKET] ? feeds[BTC_MARKET].mark : null);

  // ---- figures ----
  const priceText = (p, decimals) => (p == null ? NONE : fmtPrice(toNumber(p, decimals)));
  const shownPrice = (p) => priceText(p, inBtc() ? RATIO_DECIMALS : 8);
  const usdPrice = (p) => priceText(p, 8);
  const money = (v) => (v < 0n ? '-$' : '$') + formatFixed(abs(v), 8, 2);
  const btcAmount = (sats) => formatFixed(sats, 8) + ' BTC';
  // A USD figure in what the market is priced in.
  const worth = (v) => (!inBtc() ? money(v) : btcMark() ? btcAmount(roundHalfAway(v * E8, btcMark())) : NONE);
  const sizeText = (v, m) => `${plainFixed(abs(v), m.decimals).replace(/^\d+/, (d) => d.replace(/\B(?=(\d{3})+$)/g, ','))} ${m.base}`;
  const percent = (v, decimals, digits = 2) => formatFixed(v, decimals, digits) + '%';
  function compactUsd(v) {
    for (const [unit, e] of [['B', 9], ['M', 6], ['K', 3]]) if (v >= E8 * 10n ** BigInt(e)) { const one = E8 * 10n ** BigInt(e); return '$' + formatFixed(v, 8 + e, v < 100n * one ? 1 : 0) + unit; }
    return '$' + formatFixed(v, 8, 0);
  }
  // What a market's figures are now, in the unit shown.
  function figuresOf(m) {
    const f = inBtc() ? btcFeed(m.id, feeds, btcFeeds) : feeds?.[m.id];
    if (!f) return { price: NONE, change: { text: NONE, cls: '' }, volume: NONE };
    const { mark, open24h: open } = f;
    let change = { text: NONE, cls: '' };
    if (open) {
      const bps = roundHalfAway((mark - open) * BPS, open);
      change = { text: (bps >= 0n ? '+' : '') + percent(bps, 2), cls: bps >= 0n ? 'up' : 'down' };
    }
    return { mark, high: f.high24h, low: f.low24h, price: shownPrice(mark), change, volume: compactUsd(f.volumeUsd), closed: !f.sessionOpen, halted: f.halted };
  }

  // ---- the Tickers panel, a drawer on narrower screens ----
  const tickers = mountPerpTickers($('tickers'), { current: () => cur, onPick: () => drawer(false) });
  const narrow = window.matchMedia('(max-width: 1396px)'), phone = window.matchMedia('(max-width: 860px)');
  function drawer(open) {
    const on = open && narrow.matches;
    for (const id of ['tickersSide', 'tkShade']) $(id).classList.toggle('open', on);
    $('pairSwitchBtn').setAttribute('aria-expanded', String(on));
    if (open) tickers.focus();
  }
  $('pairSwitchBtn').onclick = () => drawer(!$('tickersSide').classList.contains('open'));
  $('tickersClose').onclick = $('tkShade').onclick = () => drawer(false);
  life.on(narrow, 'change', () => drawer(false));
  life.on(document, 'keydown', (e) => {
    if (e.key === 'Escape') { drawer(false); return; }
    if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || document.querySelector('.cm-backdrop')) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement ? document.activeElement.tagName : '')) return;
    e.preventDefault();
    drawer(true);
  });

  // ---- the phone's tabs and its ticket, a sheet ----
  function sheet(open) {
    for (const id of ['ticketCard', 'shade']) $(id).classList.toggle('open', open);
    $('ticketCard').inert = phone.matches && !open;
  }
  life.on(phone, 'change', () => sheet(false));
  $('shade').onclick = $('sheetClose').onclick = () => sheet(false);
  $('phBuy').onclick = () => { setSide('buy'); sheet(true); };
  $('phSell').onclick = () => { setSide('sell'); sheet(true); };
  function showBookTab(tab) {
    press($('bookTabs'), (b) => b.dataset.b === tab);
    $('bookPane').hidden = tab === 'trades'; $('tradesPane').hidden = tab !== 'trades';
  }
  const bookTabs = [['book', 'Order Book'], ['trades', 'Trades']];
  $('bookTabs').replaceWith(tabs('t-tabs', 'bookTabs', 'b', bookTabs, showBookTab));
  $('mobTabs').replaceWith(tabs('t-mob-tabs', 'mobTabs', 'm', [['chart', 'Chart'], ...bookTabs], (m) => {
    press($('mobTabs'), (b) => b.dataset.m === m);
    $('termGrid').dataset.mobTab = m;
    if (m !== 'chart') showBookTab(m);
  }));
  press($('mobTabs'), (b) => b.dataset.m === 'chart');
  showBookTab('book');
  sheet(false);

  // ---- the chart ----
  const chart = createPriceChart(LW, $('priceChart'), { type: chartType });
  life.add(() => chart.remove());
  let lastBar = null;
  function showLegend(c) {
    const box = $('legend');
    box.textContent = '';
    if (!c) return;
    const row = div('t-leg-ohlc');
    for (const [k, v] of [['O', c.o], ['H', c.h], ['L', c.l], ['C', c.c]]) {
      const s = el('span', 't-leg-item'); s.append(el('i', null, k), ' ' + fmtPrice(v)); row.appendChild(s);
    }
    const ch = (c.c - c.o) / c.o * 100;
    row.appendChild(el('span', ch >= 0 ? 'up' : 'down', (ch >= 0 ? '+' : '') + ch.toFixed(2) + '%'));
    box.appendChild(row);
    const inds = div('t-leg-inds');
    for (const i of chart.indicatorReadout(c.t)) { const s = el('span', 't-leg-ind', `${i.key.toUpperCase()} ${fmtPrice(i.value)}`); s.style.color = i.color; inds.appendChild(s); }
    box.appendChild(inds);
  }
  chart.onHover((c) => showLegend(c || lastBar));
  function paintChart(missing = '') {
    const d = inBtc() ? RATIO_DECIMALS : 8;
    // The chart draws floats; nothing is counted from them.
    const bars = candles.map((c) => ({ t: c.t, o: toNumber(c.o, d), h: toNumber(c.h, d), l: toNumber(c.l, d), c: toNumber(c.c, d), v: toNumber(c.v, cur.market.decimals) }));
    chart.setCandles(bars);
    lastBar = bars[bars.length - 1] || null;
    showLegend(lastBar);
    $('chartNote').textContent = bars.length ? '' : missing;
  }
  $('intervalTabs').replaceWith(tabs('t-tabs sm', 'intervalTabs', 'r', INTERVALS.map((i) => [i.key, i.key]), (k) => {
    intervalKey = k; kept.set(INT_KEY, k); press($('intervalTabs'), (b) => b.dataset.r === k); refreshMarket();
  }));
  press($('intervalTabs'), (b) => b.dataset.r === intervalKey);
  $('typeTabs').replaceWith(tabs('t-tabs sm', 'typeTabs', 't', [['candles', 'Candles'], ['line', 'Line']], (k) => {
    chartType = k; kept.set(TYPE_KEY, k); press($('typeTabs'), (b) => b.dataset.t === k); chart.setType(k);
  }));
  press($('typeTabs'), (b) => b.dataset.t === chartType);
  // BTC has no pair against itself: from BTC/USD, BTC prices start at the first one that has.
  $('pricedIn').replaceWith(tabs('t-tabs sm', 'pricedIn', 'u', [['USD', 'USD'], ['BTC', 'BTC']], (unit) => {
    if (unit === cur.pricedIn) return;
    const market = unit === 'BTC' && cur.market.id === BTC_MARKET ? CROSS_MARKETS[0] : cur.market;
    select({ market, pricedIn: unit }, { push: true });
  }));

  // ---- the header ----
  function paintHeader() {
    const f = feeds && feeds[cur.market.id], g = figuresOf(cur.market), b = feeds && feeds[BTC_MARKET];
    $('lastPrice').textContent = g.price;
    $('lastUsd').textContent = inBtc() && f ? '≈ $' + usdPrice(f.mark) : '';
    $('lastChange').textContent = g.change.text; $('lastChange').className = 'num ' + g.change.cls;
    // Only the relay can give a day's high and low for the pair.
    for (const [id, v] of [['statHigh', g.high], ['statLow', g.low]]) {
      $(id).parentElement.hidden = inBtc() && v == null;
      $(id).textContent = shownPrice(v);
    }
    $('statVol').textContent = g.volume;
    const rate = f && (inBtc() ? b && f.fundingRateE8 - b.fundingRateE8 : f.fundingRateE8);
    $('statFunding').textContent = rate == null ? NONE : percent(rate, 6, 4);
    document.title = (g.mark ? g.price + ' ' : '') + label(cur.market) + ' perpetual · SeqDEX';
    const s = $('sessionBadge');
    const [cls, text, title] = feedError || !g.mark || !f || (inBtc() && !b) ? ['wait', feedError ? 'Prices unavailable' : 'Waiting for prices', '']
      : g.halted || f.halted || (inBtc() && b.halted) ? ['unv', 'Market halted', 'Positions can only be reduced until it trades again.']
        : sessionOpen(f) ? ['ver', 'Session open', cur.market.regime === 0 ? 'Trades around the clock.' : 'The reference market is open.']
          : ['unv', 'Market closed (collar)', `Until it opens, orders are taken within ${formatFixed(BigInt(cur.market.closedCollarBps), 2, 0)}% of the last price, at half the leverage.`];
    s.className = 't-badge pp-session ' + cls; s.textContent = text; s.title = title;
  }

  // ---- the book and the trades ----
  function paintHeads() {
    const unit = cur.pricedIn, base = cur.market.base;
    const set = (id, text, tk) => { $(id).replaceChildren(el('span', 't-hd-lbl', text), ...(tk ? [el('span', 't-hd-tk', ` (${tk})`)] : [])); };
    for (const id of ['hPrice', 'htPrice']) set(id, 'Price', unit);
    for (const id of ['hAmount', 'htAmount']) set(id, 'Amount', base);
    set('hTotal', 'Total', unit); set('htTime', 'Time');
  }
  const amountText = (v, m) => formatFixed(v, m.decimals, v >= 1000n * 10n ** BigInt(m.decimals) ? 0 : 4);
  function paintBook() {
    const bar = $('bookErrBar');
    // Live quotes stand by themselves: a book that was read is shown, prices or not.
    bar.hidden = !(bookError || (feedError && !books));
    if (!bar.hidden) bar.replaceChildren(el('span', null, 'Order book unavailable.'), button('t-btn', 'Retry', null, () => { refreshFeeds(); refreshMarket(); }));
    for (const id of ['asks', 'bids', 'spread']) $(id).textContent = '';
    if (!books) return;
    const m = cur.market, unit = 10n ** BigInt(m.decimals);
    const asks = books.shown.asks.slice(0, DEPTH_ROWS), bids = books.shown.bids.slice(0, DEPTH_ROWS);
    const running = (ls) => { let t = 0n; return ls.map((l) => (t += l.size)); };
    const [ad, bd] = [running(asks), running(bids)];
    const most = [...ad, ...bd].reduce((a, b) => (a > b ? a : b), 1n);
    const row = (l, depth, cls) => {
      const r = div('row ' + cls), total = l.size * l.price / unit, fill = el('i', 'bar');
      fill.style.width = formatFixed(depth * 1000n / most, 1) + '%';
      const p = el('span', 'p-cell'); p.appendChild(el('span', 'p-val', shownPrice(l.price)));
      r.append(p, el('span', null, amountText(l.size, m)), el('span', null, inBtc() ? formatFixed(total, RATIO_DECIMALS, 4) : formatFixed(total, 8, 0)), fill);
      r.title = 'Click to set the limit price';
      r.onclick = () => { if (!busy) { setType('limit'); $('fPrice').value = plainFixed(l.price, inBtc() ? RATIO_DECIMALS : 8); paintTicket(); } };
      return r;
    };
    asks.forEach((l, i) => $('asks').prepend(row(l, ad[i], 'ask')));
    bids.forEach((l, i) => $('bids').append(row(l, bd[i], 'bid')));
    const g = figuresOf(m), left = el('span', 't-sp-last'), right = el('span', 's');
    left.appendChild(el('span', 'l', g.price));
    if (asks.length && bids.length) {
      const gap = asks[0].price - bids[0].price;
      right.textContent = books.crossed ? 'Crossed book' : `Spread ${percent(gap * 2n * BPS * 100n / (asks[0].price + bids[0].price), 4, 2)}`;
    } else right.textContent = asks.length ? 'Asks only' : bids.length ? 'Bids only' : 'Empty book';
    $('spread').append(left, right);
  }
  function paintTrades() {
    const box = $('trades');
    box.textContent = '';
    const shown = trades.slice(0, 40);
    if (!shown.length) { box.appendChild(el('p', 't-empty', 'No trades yet')); return; }
    for (const t of shown) {
      box.appendChild(div('row', null, el('span', t.side === 'sell' ? 'down' : 'up', shownPrice(t.price)), el('span', null, amountText(t.size, cur.market)), el('span', null, new Date(t.ts * 1000).toTimeString().slice(0, 8))));
    }
  }

  // ---- reading ----
  // Another relay's figures are not this one's: nothing read from the last one stays while it is asked.
  function readAnew() {
    feeds = null; btcFeeds = {}; feedError = false; makers = null;
    clearMarket();
    paintAll();
    refreshFeeds(); refreshMarket(); refreshAccount();
  }
  function clearMarket() {
    books = null; bookError = false; candles = []; trades = [];
    paintChart(); paintTrades();
  }
  function refreshFeeds() {
    const mine = ++feedReads;
    const live = () => life.alive && mine === feedReads;
    fetchFeeds().catch(() => null).then((next) => {
      if (!live()) return;
      feeds = next;
      feedError = !next;
      paintAll();
      if (syncDialog) syncDialog();
    });
    if (inBtc()) fetchBtcFeeds().then((pairs) => {
      if (!live()) return;
      btcFeeds = pairs;
      paintAll();
    });
  }
  async function refreshMarket() {
    const mine = ++reads, { market, pricedIn } = cur, cross = pricedIn === 'BTC';
    const r = intervalOf(intervalKey), limit = r.span ? Math.min(1000, Math.ceil(r.span / r.interval) + 50) : 1000;
    const both = (read) => Promise.all([read(market.id), cross ? read(BTC_MARKET) : null]);
    const live = () => life.alive && mine === reads;
    await Promise.all([
      both(fetchBook).then(([base, btc]) => ({
        base, btc, crossed: isCrossed(base) || (cross && isCrossed(btc)),
        shown: cross ? impliedBtcBook(market.id, base, btc, { one: RATIO_ONE, allowCrossed: true }) : base,
      })).then(
        (b) => { if (live()) { books = b; bookError = false; } }, () => { if (live()) { books = null; bookError = true; } },
      ).then(() => { if (live()) { paintBook(); paintTicket(); } }),
      fetchCandles(market.id, r.interval, limit, pricedIn).then((rows) => { if (live()) { candles = rows; paintChart('No trades yet'); } },
        () => { if (live()) { candles = []; paintChart('Chart unavailable'); } }),
      fetchTrades(market.id, 60, pricedIn).then((rows) => { if (live()) { trades = rows; paintTrades(); } }, () => {}),
    ]);
  }
  async function refreshAccount() {
    const mine = ++acctReads, key = accountKey();
    let next = { kind: 'none', key, data: null, offer: null };
    if (key) {
      if (!(await P.supports('getPerpAccount'))) next.kind = 'unserved';
      else {
        try {
          // No account is an answer of its own; anything else that does not read is a failed read.
          const answer = await P.request('getPerpAccount');
          Object.assign(next, answer === null ? { kind: 'unopened' } : { kind: 'ready', data: parseAccount(answer) });
        } catch { next.kind = 'unread'; }
        const [canOpen, canSplice, canPledge, canExit, features] = await Promise.all([
          P.supports('openPerpAccount'), P.supports('splicePerpAccount'), P.supports('pledgePerpBtc'), P.supports('exitPerpAccount'), P.features(),
        ]);
        next.offer = marginAction(next, { canOpen, canSplice });
        Object.assign(next, vaultActions(next, features, { canPledge, canExit }));
      }
    }
    if (!life.alive || mine !== acctReads || key !== accountKey()) return;
    acct = next;
    paintTicket(); paintBlotter();
    if (syncDialog) syncDialog();
    if (acct.offer === 'open') {
      const found = await fetchMakers().catch(() => null);
      if (!life.alive || mine !== acctReads) return;
      makers = found;
      // One opened meanwhile lists their assets first too, and keeps what was picked in it.
      if (syncDialog) syncDialog();
    }
  }

  // ---- the order ticket ----
  const form = $('orderForm');
  const field = (id, text, unitId, hintId) => {
    const f = el('label', 't-fld'), i = el('input'), k = el('span', 'k t-k', text), u = el('small'), h = el('em');
    f.htmlFor = id; i.id = id; u.id = unitId;
    if (hintId) { h.id = hintId; k.appendChild(h); }
    i.type = 'text'; i.inputMode = 'decimal'; i.autocomplete = 'off'; i.placeholder = '0.00';
    i.oninput = () => { status.clearIfSettled(); paintTicket(); };
    const v = el('span', 'v'); v.append(i, u);
    f.append(k, v);
    return f;
  };
  const sides = div('t-sides');
  for (const [s, text] of [['buy', 'Buy / Long'], ['sell', 'Sell / Short']]) sides.appendChild(button(s, text, 'side-' + s, () => { status.clearIfSettled(); setSide(s); }));
  const types = div('t-tabs');
  for (const [t, text] of [['market', 'Market'], ['limit', 'Limit']]) types.appendChild(button(null, text, 'type-' + t, () => { status.clearIfSettled(); setType(t); paintTicket(); }));
  const pcts = div('t-pcts', 'fPcts');
  for (const n of [25, 50, 75, 100]) pcts.appendChild(button(null, n === 100 ? 'Max' : n + '%', null, () => fillSize(BigInt(n))));
  const levValue = el('span', 'num'); levValue.id = 'levValue';
  const reduce = el('label', 't-opt'), reduceBox = el('input'); reduceBox.type = 'checkbox'; reduceBox.id = 'optReduce'; reduceBox.onchange = () => paintTicket();
  reduce.append(reduceBox, el('span', null, 'Reduce only'));
  const say = div('status', 'fStatus'); say.setAttribute('role', 'status'); say.setAttribute('aria-live', 'polite');
  const limitField = field('fPrice', 'Limit price', 'fPriceUnit');
  form.append(
    div('pp-health', 'healthBox'), sides, types, limitField, field('fSize', 'Size', 'fSizeUnit', 'fSizeHint'), pcts,
    div('pp-lev-top', null, el('span', 't-k', 'Leverage'), levValue), div('t-pcts pp-lev', 'levTabs'),
    reduce, div('t-est', 'fEstimate'), button('t-go connect', 'Connect Wallet to Trade', 'fGo', () => (accountKey() ? submit() : openConnectModal())), say,
    div('pp-acct', null, button('t-btn pp-wide', 'Open account', 'marginBtn', () => openMargin()), button('t-btn', 'Pledge BTC', 'pledgeBtn', () => openPledge()), button('t-btn', 'Exit to wallet', 'exitBtn', () => exit())),
    el('p', 't-small', 'Exit closes your account without anyone else\'s approval. It completes after a waiting period, once the markets you hold positions in are open.'),
  );
  function setSide(s) { if (busy) return; side = s; paintTicket(); }
  function setType(t) {
    if (busy) return;
    type = t;
    const own = books && !books.crossed && (side === 'buy' ? books.shown.bids : books.shown.asks)[0];
    if (t === 'limit' && !$('fPrice').value && own) $('fPrice').value = plainFixed(own.price, inBtc() ? RATIO_DECIMALS : 8);
  }

  const healthOf = (account) => { try { return feeds ? portfolioHealth(account, feeds) : null; } catch { return null; } };
  const positionIn = (id) => (ready() && acct.data.positions.find((p) => p.marketId === id)) || null;

  // What the form asks for, counted: { quote, fee, needed, cap, after, params, why }. `why` says
  // what stands in the way; null for a form with no size in it.
  function plan(typed = null) {
    const m = cur.market, f = feeds && feeds[m.id];
    if (typed == null && !$('fSize').value.trim()) return null;
    if (feedError || bookError) return { why: 'Prices are unavailable right now.' };
    if (books && books.crossed) return { why: 'The order book is crossed: a bid is above an ask. Orders wait until it clears.' };
    if (!f || !books || (inBtc() && !btcMark())) return { why: 'Loading the order book…' };
    const buy = side === 'buy';
    const collar = !sessionOpen(f) && !f.halted && !pairFeed()?.halted ? collarOf(f.mark, m.closedCollarBps) : null;
    const inside = (p) => !collar || (p >= collar.low && p <= collar.high);
    const outside = collar && `Until the market opens, orders are taken between $${usdPrice(collar.low)} and $${usdPrice(collar.high)}.`;
    const nobody = buy ? 'Nobody is selling enough right now.' : 'Nobody is buying enough right now.';
    let limit = null, cap = null, quote;
    try {
      const qty = typed ?? amountAtoms($('fSize').value, m.decimals);
      if (type === 'limit') limit = priceAtoms($('fPrice').value, inBtc() ? RATIO_DECIMALS : 8);
      let from = books;
      if (type === 'market') {
        const best = (b) => (buy ? b.asks : b.bids)[0];
        if (!best(books.shown)) return { why: nobody };
        if (!inside(best(books.base).price)) return { why: outside };
        // Only what the order can take is counted: up to the price limit, and within the collar.
        cap = slippageCap(best(books.shown).price, buy, SLIPPAGE_BPS);
        if (collar) {
          if (!inBtc()) cap = cap > collar.high ? collar.high : cap < collar.low ? collar.low : cap;
          const within = (levels) => levels.filter((l) => inside(l.price));
          from = { ...books, base: { bids: within(books.base.bids), asks: within(books.base.asks) } };
        }
      }
      quote = quoteOrder({ marketId: m.id, pricedIn: cur.pricedIn, side, size: qty, limit, cap, books: from });
    } catch (e) { return { why: sentence(e.message) }; }
    if (!quote) return { why: nobody };
    const fee = compositeFeeAtoms(quote.fills, { settleScale: ready() ? acct.data.settleScale : 100n });
    const out = { quote, fee, cap, why: inside(quote.basePrice) ? null : outside };
    out.needed = ceilDiv(quote.notional * marginRateBps({ marketId: m.id, pricedIn: cur.pricedIn, leverage, sessionOpen: sessionOpen(f) }), BPS);
    // Each side of a pair against BTC answers for its own market. On a BTC sell limit,
    // a better bid ratio requires a larger BTC buy hedge than the limit-price preview.
    let [own, hedge] = quote.fills.map((x) => reducesPosition(positionIn(x.marketId), x.delta));
    let improvesHedge = false;
    let improvedQuote = null;
    if (inBtc() && type === 'limit' && !buy) {
      const bestBid = books.shown.bids[0];
      if (bestBid && bestBid.price > limit) {
        try {
          const improved = quoteOrder({ marketId: m.id, pricedIn: cur.pricedIn, side, size: qty, limit: bestBid.price, books: from });
          if (improved && !reducesPosition(positionIn(improved.fills[1].marketId), improved.fills[1].delta)) {
            hedge = false;
            improvesHedge = true;
            improvedQuote = improved;
          }
        } catch {
          hedge = false;
          improvesHedge = true;
        }
      }
    }
    if (f.halted && !own) out.why ||= 'This market is halted. Positions can only be reduced.';
    if (inBtc() && feeds[BTC_MARKET].halted && !hedge) out.why ||= 'BTC is halted, and this order would open or add to a BTC position.';
    // A halt reported only for the pair does not identify which leg stopped.
    if (pairFeed()?.halted && !f.halted && !feeds[BTC_MARKET].halted && (!own || !hedge || improvesHedge)) {
      out.why ||= 'This market is halted. Positions can only be reduced.';
    }
    if (reduceBox.checked && (improvesHedge || !reducesOnly(ready() ? acct.data.positions : [], quote.fills))) {
      out.why ||= !positionIn(m.id) ? 'There is no position to reduce.' : !own ? 'This is more than the position it reduces.'
        : `This would also open or add to a BTC position. Switch to USD to reduce ${m.base} only.`;
    }
    if (ready()) {
      const before = healthOf(acct.data);
      let step = null;
      try { step = applyFills(acct.data, quote.fills, feeds); } catch { /* a position has no price */ }
      out.after = step && healthOf(step.account);
      if (!before || !out.after) return { ...out, why: 'Your margin cannot be counted right now.' };
      if (step.account.settleBalance < 0n) out.why ||= `Not enough ${acct.data.settleTicker} for the fee.`;
      // Only an order that does nothing but reduce skips this: one that reverses a position opens another.
      if (step.increases && (out.after.available < 0n || before.available < out.needed + fee * acct.data.settleScale)) { out.why ||= `Not enough margin at ${leverage}x.`; out.short = true; }
      if (improvesHedge) {
        if (!improvedQuote) {
          out.why ||= `Not enough margin at ${leverage}x.`;
          out.short = true;
        } else {
          const impFee = compositeFeeAtoms(improvedQuote.fills, { settleScale: acct.data.settleScale });
          const impNeeded = ceilDiv(improvedQuote.notional * marginRateBps({ marketId: m.id, pricedIn: cur.pricedIn, leverage, sessionOpen: sessionOpen(f) }), BPS);
          let impStep = null;
          try { impStep = applyFills(acct.data, improvedQuote.fills, feeds); } catch { /* a position has no price */ }
          const impAfter = impStep && healthOf(impStep.account);
          if (!impAfter) return { ...out, why: 'Your margin cannot be counted right now.' };
          if (impStep.account.settleBalance < 0n) out.why ||= `Not enough ${acct.data.settleTicker} for the fee.`;
          if (impAfter.available < 0n || before.available < impNeeded + impFee * acct.data.settleScale) { out.why ||= `Not enough margin at ${leverage}x.`; out.short = true; }
        }
      }
    }
    out.params = {
      market_id: m.id, side, type, size: quote.filled.toString(), priced_in: cur.pricedIn,
      price: (limit ?? cap).toString(), price_decimals: inBtc() ? RATIO_DECIMALS : 8,
      rest: type === 'limit', reduce_only: reduceBox.checked, leverage,
    };
    return out;
  }
  const sentence = (s) => { const t = String(s || 'That does not work'); return t[0].toUpperCase() + t.slice(1) + (/[.!?…]$/.test(t) ? '' : '.'); };

  // A share of what the account can open at this leverage, or of the position being reduced.
  function fillSize(pct) {
    if (busy || !ready()) return;
    const m = cur.market, held = positionIn(m.id), f = feeds && feeds[m.id], h = healthOf(acct.data);
    let qty = 0n;
    if (reduceBox.checked) qty = held ? abs(held.size) * pct / 100n : 0n;
    else if (h && f) {
      const rate = marginRateBps({ marketId: m.id, pricedIn: cur.pricedIn, leverage, sessionOpen: sessionOpen(f) });
      qty = sizeForMargin(m.id, h.available, rate, f.mark) * pct / 100n;
      // The book's prices are not the mark: step down until what it really takes fits.
      for (let n = 0; n < 40 && qty > 0n && (plan(qty) || {}).short; n++) qty = qty * 98n / 100n;
    }
    $('fSize').value = qty > 0n ? plainFixed(qty, m.decimals) : '';
    status.clearIfSettled();
    paintTicket();
  }

  function paintHealth() {
    const box = $('healthBox'), h = ready() ? healthOf(acct.data) : null;
    box.textContent = '';
    const pct = h && formatFixed(h.healthBps, 2, 0);
    box.appendChild(div('pp-health-top', null, el('span', 't-k', 'Margin health'), el('b', null, h ? pct + '%' : NONE)));
    const bar = div('pp-bar' + (h && h.healthBps < 2000n ? ' low' : h && h.healthBps < 5000n ? ' mid' : ''), 'healthBar'), fill = el('i');
    bar.setAttribute('role', 'meter'); bar.setAttribute('aria-label', 'Margin health');
    bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100'); bar.setAttribute('aria-valuenow', pct || '0');
    fill.style.width = (pct || '0') + '%';
    bar.appendChild(fill); box.appendChild(bar);
    $('phBal').hidden = !h;
    if (!h) {
      box.appendChild(el('span', 'faint', noAccount() || 'Waiting for prices.'));
      return;
    }
    $('phBal').textContent = 'Available: ' + worth(h.available);
    const facts = div('pp-facts');
    for (const [id, k, v] of [
      ['mEquity', 'Equity', worth(h.equity)], ['mAvail', 'Available', worth(h.available)],
      ['mLev', 'Leverage', h.leverageE2 == null ? NONE : formatFixed(h.leverageE2, 2) + 'x'],
      ['mLiq', 'To liquidation', h.liquidatable ? 'Now' : h.distanceBps == null ? NONE : percent(h.distanceBps, 2, 1)],
    ]) { const s = el('span', null, k), n = el('span', 'num', v); n.id = id; s.appendChild(n); facts.appendChild(s); }
    box.appendChild(facts);
  }
  function paintLeverage() {
    const f = feeds && feeds[cur.market.id], max = maxLeverageOf(cur.market, !f || sessionOpen(f));
    if (leverage > max) leverage = max;
    const under = [2, 3, 5, 10, 20].filter((x) => x < max).slice(-3);
    const box = $('levTabs');
    box.replaceChildren(...[...new Set([1, ...under, max])].map((x) => {
      const b = button(null, x + 'x', null, () => { leverage = x; paintTicket(); });
      b.setAttribute('aria-pressed', String(x === leverage)); b.disabled = busy;
      return b;
    }));
    levValue.textContent = `${leverage}x of ${max}x`;
  }
  let painted = null;                    // the plan on the page: what is sent is what it says
  function paintTicket() {
    const m = cur.market, key = accountKey(), p = painted = plan(), q = p && p.quote, buy = side === 'buy';
    paintHealth(); paintLeverage();
    for (const s of ['buy', 'sell']) { $('side-' + s).setAttribute('aria-pressed', String(s === side)); $('side-' + s).disabled = busy; }
    for (const t of ['market', 'limit']) { $('type-' + t).setAttribute('aria-pressed', String(t === type)); $('type-' + t).disabled = busy; }
    limitField.hidden = type !== 'limit';
    for (const id of ['fSize', 'fPrice']) $(id).readOnly = busy;
    reduceBox.disabled = busy;
    for (const b of $('fPcts').children) b.disabled = busy || !ready();
    $('fPriceUnit').textContent = cur.pricedIn; $('fSizeUnit').textContent = m.base;
    const held = positionIn(m.id);
    $('fSizeHint').textContent = held ? `${held.size > 0n ? 'Long' : 'Short'} ${sizeText(held.size, m)}` : '';
    $('sheetTitle').textContent = `${buy ? 'Buy' : 'Sell'} ${label(m)}`;

    const est = $('fEstimate');
    est.textContent = '';
    const line = (k, v, id, cls) => { const s = el('span', null, v); if (id) s.id = id; est.appendChild(div(cls, null, el('span', null, k), s)); };
    if (q) {
      const btc = (usdAtoms) => btcAmount(ceilDiv(usdAtoms * E8, q.btcPrice)), show = (v) => (inBtc() ? btc(v) : money(v));
      if (type === 'market') {
        line('Est. price', shownPrice(inBtc() ? q.ratio : q.basePrice));
        line('Price limit', shownPrice(p.cap));
      }
      line('Order value', show(q.notional), 'eValue');
      if (inBtc()) line(buy ? 'Sells with it' : 'Buys with it', btcAmount(abs(q.fills[1].delta)), 'eHedge');
      line('Margin needed', show(p.needed), 'eMargin');
      const scale = ready() ? acct.data.settleScale : 100n;
      line(inBtc() ? 'Single fee (2 bps)' : type === 'limit' ? 'Fee (2 bps, at most)' : 'Fee (2 bps)', inBtc() ? btc(p.fee * scale) : '$' + formatFixed(p.fee * scale, 8, 4), 'eFee');
      const end = p.after && p.after.liquidation.find((l) => l.marketId === m.id);
      if (end) line('Liquidation price', end.price == null ? NONE : '$' + usdPrice(end.price), 'eLiq');
      if (q.short) est.appendChild(el('div', 't-est-warn', `The book can fill ${sizeText(q.filled, m)} within the price limit. The rest is not ordered.`));
    }
    const blocked = !key ? null : noAccount() || (p && p.why);
    if (p && p.why) est.appendChild(el('div', 't-est-high', p.why));
    const btn = $('fGo');
    btn.className = 't-go ' + (key ? side : 'connect');
    btn.textContent = !key ? 'Connect Wallet to Trade' : `${buy ? 'Buy' : 'Sell'} ${q ? sizeText(q.filled, m) : m.base}`;
    btn.disabled = !!key && (busy || !p || !!blocked);
    const offer = marginOffer();
    $('marginBtn').hidden = !offer;
    $('marginBtn').textContent = offer === 'adjust' ? 'Adjust margin' : 'Open account';
    $('marginBtn').disabled = busy;
    $('pledgeBtn').disabled = busy;
    $('exitBtn').disabled = busy || !ready() || !acct.exit;
    $('exitBtn').title = noAccount() || (acct.exit ? '' : 'Exit is unavailable for this account.');
    status.paint();
  }

  function checkTransaction(r) {
    if (typeof r?.txid !== 'string' || !/^[0-9a-f]{64}$/i.test(r.txid)) throw new Error('The wallet did not say whether this went through. Check your wallet before you try again');
  }
  // Asks the wallet, and says what came of it unless the account or the page is another by then.
  async function ask(method, params, done) {
    const key = accountKey();
    const mine = () => life.alive && key === accountKey();
    const vault = method === 'pledgePerpBtc' || method === 'exitPerpAccount';
    busy = true;
    status.say('status', 'Waiting for your approval in the wallet…');
    paintTicket();
    try {
      if (!(await P.supports(method))) throw new Error(NOT_SERVED);
      if (vault && !(await P.features()).has('perp-vault')) throw new Error(NOT_SERVED);
      if (!mine()) return;
      const r = await P.request(method, params);
      if (!mine()) return;
      if (vault) checkTransaction(r);
      status.say('status ok', done(r || {}));
      return r || {};
    } catch (e) {
      const m = (e && e.message) || 'The wallet did not answer.';
      const declined = vault ? m === 'the user rejected the request' : /reject|declin|denied/i.test(m);
      const preApproval = m === 'the approval window was closed' || m === 'approval timed out' || m === 'the request was cancelled'
        || String(m).startsWith('could not open the approval window:') || m === 'The wallet could not verify the request.';
      const refused = m === NOT_SERVED || m === 'the wallet is locked' || m === 'this site is not connected; call connect first'
        || /Nothing was signed\.?$/.test(m) || ['INVALID_PARAMS', 'SEQDEX_UNAVAILABLE', 'SEQDEX_MISMATCH'].includes(e?.code);
      const uncertain = vault && !preApproval && (e?.code === 'SEQDEX_FAILED' || (!declined && !refused));
      const failure = uncertain ? 'The wallet could not confirm the outcome. Check your wallet before trying again.'
        : declined ? 'You declined in the wallet. Nothing was changed.' : sentence(m);
      if (mine()) status.say('status err', failure);
      return null;
    } finally {
      busy = false;
      if (life.alive) { if (!mine()) status.clear(); paintTicket(); refreshAccount(); }
    }
  }
  async function submit() {
    const p = painted, m = cur.market, name = label(m);
    if (busy || !p || p.why || !ready()) return;
    const r = await ask('placePerpOrder', p.params, (x) => {
      const filled = typeof x.filled === 'string' && /^\d+$/.test(x.filled) ? BigInt(x.filled) : 0n;
      if (!filled && !x.order) throw new Error('Nothing was filled or placed on the book.');
      return [filled ? `Filled ${sizeText(filled, m)} in ${name}.` : '', x.order ? `Your order in ${name} is on the book.` : ''].filter(Boolean).join(' ');
    });
    if (r && life.alive && cur.market === m) { $('fSize').value = ''; reduceBox.checked = false; paintTicket(); refreshMarket(); }
  }
  // The wallet asks for approval. Keep the wait and payout terms visible while it does.
  async function exit() {
    if (busy || closeDialog || !ready() || !acct.exit) return;
    const key = accountKey();
    const dismiss = button('t-btn', 'Close', 'exitClose', () => close());
    const close = showDialog('exitModal', 'Exit to wallet', [
      el('p', 'cm-sub', 'Review the exit in your wallet. You can approve or decline it there.'),
      el('p', 't-small', 'The wait starts at 120 Sequentia blocks and can restart. It may take longer to receive your funds. The amount depends on prices when your positions close.'),
      div('cm-actions', null, dismiss),
    ], dismiss);
    syncDialog = () => { if (key !== accountKey()) close(); };
    const r = await ask(acct.exit.method, undefined, () => 'Exit started. Your wallet shows when your funds are back.');
    if (closeDialog === close) close();
    if (r && life.alive) refresh();
  }

  // ---- the dialogs, one at a time ----
  let closeDialog = null, syncDialog = null;
  life.add(() => { if (closeDialog) closeDialog(); });
  function showDialog(id, title, content, focus) {
    closeDialog = openDialog(id, title, content, focus, () => { closeDialog = syncDialog = null; });
    return closeDialog;
  }

  // ---- pledging bitcoin as collateral ----
  function openPledge() {
    if (closeDialog || busy) return;
    const key = accountKey();
    const amount = field('pledgeAmount', 'Amount', 'pledgeUnit', 'pledgeHave');
    const est = div('t-est', 'pledgeEstimate');
    const send = button('t-btn cm-primary', 'Request in wallet', 'pledgeGo');
    const cancel = button('t-btn', 'Cancel', 'pledgeCancel', () => close());
    const content = [
      el('p', 'cm-sub', 'Your bitcoin stays on Bitcoin. Losses on your positions can use up to the full amount you pledge.'),
      amount, est,
      el('p', 't-small', 'It counts as margin for about 23 days. Without an early release, the wait is 4,320 to 4,608 Bitcoin blocks. Your wallet shows the exact terms before you approve.'),
      div('cm-actions', null, send, cancel),
    ];
    const input = amount.querySelector('input');
    amount.querySelector('small').textContent = 'BTC';
    const read = () => planPledge({
      text: input.value, have: walletAtoms(state, 'BTC'), data: ready() ? acct.data : null, canPledge: ready() && acct.canPledge,
    });
    const paint = () => {
      const { sats, why, method } = read(), mark = btcMark(), have = walletAtoms(state, 'BTC');
      amount.querySelector('em').textContent = have == null ? '' : 'Your wallet: ' + btcAmount(have);
      est.textContent = '';
      const line = (k, v, id) => { const s = el('span', null, v); s.id = id; est.appendChild(div(null, null, el('span', null, k), s)); };
      if (sats && mark && !feedError) {
        const value = sats * mark / E8, counted = sats * mark * BTC_INIT_BPS / (E8 * BPS);
        line('Worth', money(value), 'pledgeWorth');
        line('Counts as margin (90%)', money(counted), 'pledgeCounts');
        const h = ready() ? healthOf(acct.data) : null;
        if (h) line('Available margin after', money(h.available + counted), 'pledgeAfter');
      }
      const stop = key ? noAccount() || (!acct.canPledge ? 'Pledging BTC is unavailable for this account.' : why) : why;
      if (stop) est.appendChild(el('div', 't-est-high', stop));
      send.textContent = key ? 'Request in wallet' : 'Connect Wallet';
      send.disabled = !!key && !method;
    };
    input.oninput = paint;
    send.onclick = () => {
      if (key !== accountKey() || busy) return;
      if (!key) { close(); openConnectModal(); return; }
      const plan = read();
      if (!plan.method) return;
      close();
      ask(plan.method, plan.params, () => `${btcAmount(plan.sats)} is being pledged. It counts as margin once Bitcoin confirms it.`)
        .then((r) => { if (r && life.alive) refresh(); });
    };
    paint();
    const close = showDialog('pledgeModal', 'Pledge BTC as collateral', content, input);
    syncDialog = () => { if (key === accountKey()) paint(); else close(); };
  }

  // ---- opening the account, and moving margin into it or out of it ----
  function openMargin() {
    const action = marginOffer(), key = accountKey();
    if (closeDialog || busy || !action) return;
    const opening = action === 'open', title = opening ? 'Open account' : 'Adjust margin';
    let direction = 'deposit';
    const assets = () => marginAssets(settlementAssets(), acct.data, makers && unexpired(makers));
    const amount = field('marginAmount', opening ? 'Initial margin' : 'Amount', 'marginUnit', 'marginHave');
    const input = amount.querySelector('input');
    const pick = el('select'), pickField = el('label', 't-fld');
    pick.id = pickField.htmlFor = 'marginAsset';
    const syncOptions = (init = false) => {
      const list = assets(), prev = pick.value;
      // Nothing is picked for anyone: an asset that went leaves the choice open until one is made.
      const lost = !init && !list.some((a) => a.id === prev);
      pick.textContent = '';
      if (lost) {
        const choose = el('option', null, 'Select asset');
        choose.value = '';
        pick.appendChild(choose);
        if (prev) input.value = '';
      }
      for (const a of list) { const o = el('option', null, a.domain ? `${a.ticker} · ${a.domain}` : a.ticker); o.value = a.id; pick.appendChild(o); }
      pick.disabled = !list.length;
      if (pick.disabled) { pick.textContent = ''; pick.appendChild(el('option', null, 'None available')); }
      else if (lost) pick.value = '';
      else if (list.some((a) => a.id === prev)) pick.value = prev;
    };
    syncOptions(true);
    pickField.append(el('span', 'k t-k', 'Asset'), pick);
    const est = div('t-est', 'marginEstimate'), note = el('p', 'cm-sub');
    const send = button('t-btn cm-primary', 'Request in wallet', 'marginGo'), cancel = button('t-btn', 'Cancel', 'marginCancel', () => close());
    const ways = tabs('t-tabs', 'marginWays', 'w', [['deposit', 'Deposit'], ['withdraw', 'Withdraw']], (w) => { direction = w; paint(); });
    // Read again each time: the registry, the account and the balances may have changed meanwhile.
    const read = () => {
      const asset = assets().find((a) => a.id === pick.value) || null;
      const have = asset && walletAtoms(state, asset.id);
      return { asset, have, plan: planMargin({ action, direction, asset, text: input.value, have, data: acct.data, feeds: feedError ? null : feeds }) };
    };
    function paint() {
      const { asset, have, plan } = read(), out = direction === 'withdraw';
      const shown = (atoms) => `${formatFixed(atoms, asset.precision)} ${asset.ticker}`;
      press(ways, (b) => b.dataset.w === direction);
      note.textContent = opening ? 'Your deposit is the margin for every position you open. Losses can use all of it.'
        : out ? 'Less margin brings your positions closer to liquidation.' : 'More margin keeps your positions further from liquidation.';
      amount.querySelector('small').textContent = asset ? asset.ticker : '';
      amount.querySelector('em').textContent = !asset ? '' : out ? 'Your account: ' + shown(acct.data.settleBalance) : have == null ? '' : 'Your wallet: ' + shown(have);
      input.disabled = !asset;
      est.textContent = '';
      const line = (k, v, id) => { const s = el('span', null, v); s.id = id; est.appendChild(div(null, null, el('span', null, k), s)); };
      const now = !opening && !feedError ? healthOf(acct.data) : null;
      if (now) line('Available margin now', money(now.available), 'marginNow');
      if (plan.after != null) line(opening ? 'Available margin' : 'Available margin after', money(plan.after), 'marginAfter');
      if (plan.why) est.appendChild(el('div', 't-est-high', plan.why));
      send.disabled = !plan.method;
    }
    input.oninput = pick.onchange = paint;
    send.onclick = () => {
      const { asset, plan } = read();
      if (!plan.method || marginOffer() !== action || key !== accountKey()) return;
      close();
      const what = `${formatFixed(plan.amount, asset.precision)} ${asset.ticker}`;
      ask(plan.method, plan.params, (r) => {
        checkTransaction(r);
        return opening ? `Your account is being opened with ${what}.` : plan.params.direction === 'withdraw' ? `${what} is on its way to your wallet.` : `${what} is being added to your margin.`;
      }).then((r) => { if (r && life.alive) refresh(); });
    };
    paint();
    const close = showDialog(opening ? 'openAccountModal' : 'adjustMarginModal', title, [
      note, ...(opening ? [] : [ways]), pickField, amount, est,
      el('p', 't-small', 'Your wallet shows the network fee and the exact terms before you approve.'),
      div('cm-actions', null, send, cancel),
    ], input.disabled ? cancel : input);
    // What it asks for is of one account in one state: once that is another, it is out of date.
    syncDialog = () => { if (marginOffer() === action && key === accountKey()) { syncOptions(); paint(); } else close(); };
  }

  // ---- positions and open orders ----
  $('posTabs').replaceWith(tabs('t-tabs', 'posTabs', 'p', [['positions', 'Positions'], ['orders', 'Open orders']], (t) => { blotterTab = t; paintBlotter(); }));
  function closePosition(p) {
    if (busy) return;
    // BTC itself trades in dollars only, and so does a close whose BTC side would open or add to a
    // BTC position instead of reducing one.
    const mark = feeds && feeds[p.marketId] && feeds[p.marketId].mark, alone = p.marketId === BTC_MARKET;
    const opens = inBtc() && !alone && mark && btcMark() && !reducesPosition(positionIn(BTC_MARKET), hedgeSatoshis(p.marketId, -p.size, mark, btcMark()));
    select({ market: marketById(p.marketId), pricedIn: alone || opens ? 'USD' : cur.pricedIn }, { push: true });
    type = 'market'; side = p.size > 0n ? 'sell' : 'buy'; reduceBox.checked = true;
    $('fSize').value = plainFixed(abs(p.size), marketById(p.marketId).decimals);
    if (opens) status.say('status', 'Priced in USD: closing against BTC would also open or add to a BTC position. Your BTC position stays as it is.', { kind: 'succeeded' });
    paintTicket();
    if (phone.matches) sheet(true);
  }
  function paintBlotter() {
    const box = $('posBox'), d = ready() ? acct.data : null;
    press($('posTabs'), (b) => b.dataset.p === blotterTab);
    for (const b of $('posTabs').children) {
      const n = d ? (b.dataset.p === 'positions' ? d.positions : d.orders).length : 0;
      b.textContent = (b.dataset.p === 'positions' ? 'Positions' : 'Open orders') + (n ? ` (${n})` : '');
    }
    box.textContent = '';
    if (!d) {
      if (accountKey()) { box.appendChild(el('p', 't-empty', noAccount())); return; }
      box.appendChild(div('t-connect-inline', null, el('span', 'faint', 'Connect a wallet to see your positions.'), button('t-btn cm-primary', 'Connect Wallet', null, () => openConnectModal())));
      return;
    }
    const rows = blotterTab === 'positions' ? d.positions : d.orders;
    if (!rows.length) { box.appendChild(el('p', 't-empty', blotterTab === 'positions' ? 'No open positions.' : 'No open orders.')); return; }
    const table = el('table', 't-ord'), head = el('tr'), body = el('tbody'), thead = el('thead');
    const cols = blotterTab === 'positions'
      ? [['Market'], ['Side'], ['Size', 'r'], ['Entry', 'r wide'], ['Price now', 'r wide'], ['Liquidation', 'r wide'], [`PnL (${cur.pricedIn})`, 'r'], ['', 'r']]
      : [['Market'], ['Side'], ['Size', 'r'], ['Filled', 'r wide'], ['Price', 'r'], ['', 'r']];
    for (const [t, c] of cols) head.appendChild(el('th', c, t));
    thead.appendChild(head); table.append(thead, body);
    const h = healthOf(d);
    for (const x of rows) {
      const m = marketById(x.marketId), tr = el('tr');
      const td = (c, ...kids) => { const t = el('td', c); t.append(...kids); tr.appendChild(t); return t; };
      const long = blotterTab === 'positions' ? x.size > 0n : x.side === 'buy';
      const dir = el('span', long ? 'up' : 'down', blotterTab === 'positions' ? (long ? 'Long' : 'Short') : (long ? 'Buy' : 'Sell'));
      if (blotterTab === 'positions') {
        tr.dataset.position = m.symbol;
        const f = feeds && feeds[m.id], pnl = f ? positionPnl(x, f.mark, f.funding) : null, end = h && h.liquidation.find((l) => l.marketId === m.id);
        td('', label(m, 'USD')); td('', dir); td('r num', sizeText(x.size, m));
        td('r num wide', '$' + usdPrice(x.entryPrice)); td('r num wide', f ? '$' + usdPrice(f.mark) : NONE);
        td('r num wide', end && end.price != null ? '$' + usdPrice(end.price) : NONE);
        td('r num ' + (pnl == null ? '' : pnl < 0n ? 'down' : 'up'), pnl == null ? NONE : worth(pnl));
        td('r', button('t-btn', 'Close', null, () => closePosition(x)));
      } else {
        tr.dataset.order = x.order;
        td('', label(m, x.pricedIn)); td('', dir); td('r num', sizeText(x.size, m)); td('r num wide', sizeText(x.filled, m));
        td('r num', `${priceText(x.price, x.pricedIn === 'BTC' ? RATIO_DECIMALS : 8)} ${x.pricedIn}`);
        const b = button('t-btn', 'Cancel', null, () => { if (!busy) ask('cancelPerpOrder', { order: x.order }, () => 'Your order was cancelled.'); });
        b.disabled = busy;
        td('r', b);
      }
      body.appendChild(tr);
    }
    box.appendChild(table);
  }

  // ---- which market is on the page ----
  function paintAll() { tickers.paint(figuresOf); paintHeader(); paintBook(); paintTicket(); paintBlotter(); }
  function select(next, { push = false } = {}) {
    const unitChanged = cur?.pricedIn !== next.pricedIn;
    cur = next;
    if (unitChanged) { btcFeeds = {}; refreshFeeds(); }
    const u = new URL(location.href);
    u.searchParams.set('market', symbolOf(cur.market, cur.pricedIn));
    if (u.href !== location.href) history[push ? 'pushState' : 'replaceState'](null, '', u);
    $('sumAv').textContent = cur.market.base.slice(0, 2);
    $('pairName').replaceChildren(el('span', 't-base', cur.market.base), el('span', 't-slash', '/'), el('span', 'q', cur.pricedIn));
    $('pairAbout').textContent = `${cur.market.name} · ${cur.market.class}`;
    press($('pricedIn'), (b) => b.dataset.u === cur.pricedIn);
    for (const id of ['fSize', 'fPrice']) $(id).value = '';
    reduceBox.checked = false;
    status.clearIfSettled();
    paintHeads(); clearMarket(); paintAll();
    refreshMarket();
  }
  const fromUrl = () => parseSymbol(new URLSearchParams(location.search).get('market')) || { market: MARKETS[BTC_MARKET], pricedIn: 'USD' };

  select(fromUrl());
  life.add(subscribe(() => refreshAccount()));
  life.add(onEndpointsChange(readAnew));
  life.every(() => { refreshFeeds(); refreshMarket(); }, POLL_MS);
  return {
    onUrl() {
      const next = fromUrl();
      if (next.market !== cur.market || next.pricedIn !== cur.pricedIn) select(next);
    },
  };
}
