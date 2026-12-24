// Pro 3-column Trading Terminal + Mobile 390px segmented workspace.
// Zero innerHTML; fail-closed relay/book safety; exact BigInt favorable rounding
// on inverted pairs (BTC/USDX); explicit 1% default slippage cap; hardened
// high-impact confirmation guard; unknown `?pair=` not-found state.
import { $, el, developerView, openConnectModal } from '../shared/app.js';
import { statusLine } from '../shared/status-line.js';
import { assetMeta, usdFor, priceUsd, parsePairParam, assetSupervised, supervisionNote, isAssetVerified, sanitizeText } from '../shared/meta.js';
import { MOUNTS } from '../shared/book.js';
import {
  orient, orientDisplay, mergeBook, invertBook, remaindersOf,
  priceAtoms, amountAtoms, minFillAtoms, estimate, estimateQuote,
  estimateLimitOrder, estimateMarketImpact, buildCanonicalOrder,
} from '../shared/market-book.js';
import * as P from '../shared/provider.js';
import * as LW from '../shared/vendor/lightweight-charts/lightweight-charts.standalone.production.mjs';
import { createPriceChart, createDepthChart, INTERVALS, intervalOf } from '../shared/chart.js';
import { INDICATORS } from '../shared/indicators.js';
import { volumeOf } from '../shared/tickers.js';
import {
  mountTickers, fetchTickers, fmtPrice, fmtStep, fmtMagnitude, fmtUsd, fmtUsdCompact,
  tk, pairParam, buildAssetBadges, isFavouritePair, toggleFavouritePair,
} from './tickers-panel.js';
import { drawOrders, units, openOrderCount } from './orders-view.js';
import { placedText } from '../shared/order-words.js';
import { state, subscribe, refresh } from './store.js';

const RAIL_NAMES = {
  'onchain-fill': 'on-chain covenant', 'covenant-round': 'covenant in a round', 'clearing-round': 'clearing round',
  'leaf-resting': 'resting leaf', interactive: 'interactive', cross: 'cross-chain', lightning: 'Lightning',
  'leaf-maker': 'in-tree maker', 'btc-gateway': 'BTC desk',
};
const routeOf = (o) => (o.resting_leaf ? 'leaf' : o.pool ? 'pool' : o.covenant ? 'covenant' : o.lightning ? 'ln' : 'other');
const BOOK_POLL_MS = 10_000;
const DATA_POLL_MS = 10_000;
const DEPTH_ROWS = 10;
const IND_KEY = 'seqdex.indicators', INT_KEY = 'seqdex.interval', TYPE_KEY = 'seqdex.chartType', SATS_KEY = 'seqdex.sats';
const prec = (h) => (h === 'BTC' ? 8 : (assetMeta(h).precision ?? 8));
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};
const pressOne = (box, btn) => { for (const b of box.querySelectorAll('button')) b.setAttribute('aria-pressed', b === btn ? 'true' : 'false'); };

// Pure URL pair resolver: distinguishes absent `?pair=` from invalid/unknown `?pair=...`.
export function resolveInitialPair(searchStr, parseFn = parsePairParam) {
  const raw = new URLSearchParams(searchStr || '').get('pair');
  if (raw == null || !raw.trim()) return { kind: 'default' };
  const pair = parseFn(raw);
  if (pair) return { kind: 'pair', pair };
  return { kind: 'not-found', raw: raw.trim() };
}

async function getJSON(url) {
  const r = await fetch(url, { cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
// Fails closed on relay HTTP / network errors (never silently collapses 502s into []).
async function bookOffers(mount, base, quote) {
  const j = await getJSON(`${MOUNTS[mount]}/v1/market/${base}/${quote}/orderbook`);
  return (j.offers || []).map((o, i) => {
    const st = (j.statuses || [])[i];
    return st && st.active_amount != null ? { ...o, _active: String(st.active_amount) } : o;
  });
}
async function relayList(mount, base, quote, what, q = 'limit=500') {
  const j = await getJSON(`${MOUNTS[mount]}/v1/market/${base}/${quote}/${what}?${q}`);
  return j[what] || [];
}

function formatExpiry(secFromNow) {
  const ms = Date.now() + secFromNow * 1000;
  return new Date(ms).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function setHeaderWithUnit(elNode, label, unitText) {
  elNode.textContent = '';
  elNode.appendChild(el('span', 't-hd-lbl', label));
  if (unitText) elNode.appendChild(el('span', 't-hd-tk', ' (' + unitText + ')'));
}

function renderNotFound(root, rawPair) {
  root.textContent = '';
  document.title = 'Market not found · SeqDEX';
  const safePair = sanitizeText(rawPair, 64) || '?';
  const card = el('section', 't-card t-pf-hero');
  card.id = 'notFoundCard';
  card.appendChild(el('h1', null, 'Market not found'));
  card.appendChild(el('p', null, `The pair "${safePair}" does not match any verified market or valid asset ID.`));
  const ctas = el('div', 't-pf-hero-cta');
  const browse = el('a', 't-btn cm-primary', 'Browse Markets');
  browse.href = 'index.html';
  ctas.appendChild(browse);
  card.appendChild(ctas);
  root.appendChild(card);
}

function buildTerminalDom(root) {
  root.textContent = '';

  // ---- Horizontal Market Header Strip ----
  const mbar = el('div', 't-card t-mbar');
  const pairWrap = el('div', 't-mbar-pair');

  const switchBtn = el('button', 't-pair-btn');
  switchBtn.type = 'button'; switchBtn.id = 'pairSwitchBtn';
  switchBtn.setAttribute('aria-haspopup', 'dialog');
  switchBtn.setAttribute('aria-expanded', 'false');
  const av = el('span', 't-av'); av.id = 'sumAv';
  const nameEl = el('span', 't-pair-txt'); nameEl.id = 'pairName';
  const caret = el('span', 't-pair-caret', '▾');
  const kbd = el('kbd', 't-kbd', '/'); kbd.title = 'Press / to switch market';
  switchBtn.appendChild(av);
  switchBtn.appendChild(nameEl);
  switchBtn.appendChild(caret);
  switchBtn.appendChild(kbd);
  pairWrap.appendChild(switchBtn);

  const flipBtn = el('button', 't-flip', '⇄');
  flipBtn.type = 'button'; flipBtn.id = 'flip';
  flipBtn.title = 'Reverse base and quote orientation';
  pairWrap.appendChild(flipBtn);

  const favBtn = el('button', 't-flip t-mbar-fav', '★');
  favBtn.type = 'button'; favBtn.id = 'pairFavBtn';
  favBtn.title = 'Toggle favourite';
  favBtn.setAttribute('aria-pressed', 'false');
  favBtn.setAttribute('aria-label', 'Toggle favourite market');
  pairWrap.appendChild(favBtn);

  const badges = el('div', 't-mbar-badges'); badges.id = 'pairBadges';
  pairWrap.appendChild(badges);
  mbar.appendChild(pairWrap);

  // Metrics strip
  const metrics = el('div', 't-mbar-metrics');
  const priceBox = el('div', 't-metric price');
  const lastPrice = el('span', 't-last', '—'); lastPrice.id = 'lastPrice';
  const lastUsd = el('span', 't-last-sub', ''); lastUsd.id = 'lastUsd';
  priceBox.appendChild(lastPrice);
  priceBox.appendChild(lastUsd);
  metrics.appendChild(priceBox);

  const mkMetric = (label, id, cls = '') => {
    const m = el('div', 't-metric ' + cls);
    m.appendChild(el('span', 't-k', label));
    const v = el('span', 'num', '—'); v.id = id;
    m.appendChild(v);
    metrics.appendChild(m);
    return v;
  };
  mkMetric('24h Change', 'lastChange');
  mkMetric('24h High', 'statHigh', 'wide-m');
  mkMetric('24h Low', 'statLow', 'wide-m');
  mkMetric('24h Volume', 'statVol');

  const satsBtn = el('button', 't-btn t-sats-btn', 'sats');
  satsBtn.type = 'button'; satsBtn.id = 'satsBtn'; satsBtn.hidden = true;
  satsBtn.setAttribute('aria-pressed', 'false');
  satsBtn.title = 'Toggle BTC / sats display';
  metrics.appendChild(satsBtn);

  mbar.appendChild(metrics);

  // Pair-switcher popover anchored under the market header
  const popover = el('div', 't-card t-pair-pop');
  popover.id = 'pairPopover';
  popover.hidden = true;
  const popHead = el('div', 't-head');
  popHead.appendChild(el('h2', null, 'Switch Market'));
  popHead.appendChild(el('span', 't-sp'));
  const popClose = el('button', 'cm-close', '✕'); popClose.type = 'button'; popClose.id = 'pairPopClose'; popClose.setAttribute('aria-label', 'Close market switcher');
  popHead.appendChild(popClose);
  popover.appendChild(popHead);
  const popBody = el('div'); popBody.id = 'tickers';
  popover.appendChild(popBody);
  mbar.appendChild(popover);

  root.appendChild(mbar);

  const supBanner = el('div', 't-sup-bar'); supBanner.id = 'supBanner'; supBanner.hidden = true;
  root.appendChild(supBanner);

  // ---- Mobile segmented tabs (Chart | Order Book | Trades) ----
  const mobTabs = el('div', 't-mob-tabs'); mobTabs.id = 'mobTabs';
  for (const [k, label, active] of [['chart', 'Chart', true], ['book', 'Order Book', false], ['trades', 'Trades', false]]) {
    const b = el('button', null, label);
    b.type = 'button'; b.dataset.m = k;
    b.setAttribute('aria-pressed', String(active));
    mobTabs.appendChild(b);
  }
  root.appendChild(mobTabs);

  // ---- 3-Column Pro Desktop Grid ----
  const term = el('div', 't-term'); term.id = 'termGrid'; term.dataset.mobTab = 'chart';

  // Col 1: Chart Card
  const chartCard = el('section', 't-card t-chart'); chartCard.id = 'chartCard';
  const cHead = el('div', 't-head');
  const viewTabs = el('div', 't-tabs'); viewTabs.id = 'viewTabs';
  for (const [k, label, on] of [['price', 'Price', true], ['depth', 'Depth', false]]) {
    const b = el('button', null, label); b.type = 'button'; b.dataset.v = k; b.setAttribute('aria-pressed', String(on));
    viewTabs.appendChild(b);
  }
  const intTabs = el('div', 't-tabs sm'); intTabs.id = 'intervalTabs';
  const typeTabs = el('div', 't-tabs sm'); typeTabs.id = 'typeTabs';
  for (const [k, label, on] of [['candles', 'Candles', true], ['line', 'Line', false]]) {
    const b = el('button', null, label); b.type = 'button'; b.dataset.t = k; b.setAttribute('aria-pressed', String(on));
    typeTabs.appendChild(b);
  }
  const indBtn = el('button', 't-btn t-ind-btn', 'ƒx ▾');
  indBtn.type = 'button'; indBtn.id = 'indBtn'; indBtn.title = 'Indicators'; indBtn.setAttribute('aria-expanded', 'false');
  cHead.appendChild(viewTabs);
  cHead.appendChild(intTabs);
  cHead.appendChild(el('span', 't-sp'));
  cHead.appendChild(typeTabs);
  cHead.appendChild(indBtn);
  chartCard.appendChild(cHead);

  const cBox = el('div', 't-chartbox');
  const legend = el('div', 't-legend'); legend.id = 'legend';
  const pCv = el('div', 't-cv'); pCv.id = 'priceChart';
  const dCv = el('div', 't-cv'); dCv.id = 'depthChart'; dCv.style.visibility = 'hidden';
  const cNote = el('div', 't-note'); cNote.id = 'chartNote';
  const indMenu = el('div', 't-card t-indmenu'); indMenu.id = 'indMenu'; indMenu.hidden = true;
  cBox.appendChild(legend);
  cBox.appendChild(pCv);
  cBox.appendChild(dCv);
  cBox.appendChild(cNote);
  cBox.appendChild(indMenu);
  chartCard.appendChild(cBox);
  term.appendChild(chartCard);

  // Col 2: Order Book & Recent Trades Card
  const bookCard = el('section', 't-card t-book'); bookCard.id = 'bookCard';
  const bHead = el('div', 't-head');
  const bookTabs = el('div', 't-tabs'); bookTabs.id = 'bookTabs';
  for (const [k, label, on] of [['book', 'Order Book', true], ['trades', 'Trades', false]]) {
    const b = el('button', null, label); b.type = 'button'; b.dataset.b = k; b.setAttribute('aria-pressed', String(on));
    bookTabs.appendChild(b);
  }
  const groupSel = el('select', 't-step-sel'); groupSel.id = 'groupStep'; groupSel.title = 'Price precision';
  bHead.appendChild(bookTabs);
  bHead.appendChild(el('span', 't-sp'));
  bHead.appendChild(groupSel);
  bookCard.appendChild(bHead);

  const routeChips = el('div', 't-routes'); routeChips.id = 'routeChips'; routeChips.hidden = true;
  bookCard.appendChild(routeChips);

  const bookErrBar = el('div', 't-book-err'); bookErrBar.id = 'bookErrBar'; bookErrBar.hidden = true;
  bookCard.appendChild(bookErrBar);

  const bookPane = el('div', 't-book-pane'); bookPane.id = 'bookPane';
  const bHd = el('div', 'hd');
  const hPrice = el('span'); hPrice.id = 'hPrice';
  const hAmount = el('span'); hAmount.id = 'hAmount';
  const hTotal = el('span'); hTotal.id = 'hTotal';
  bHd.appendChild(hPrice); bHd.appendChild(hAmount); bHd.appendChild(hTotal);
  const asks = el('div', 't-asks'); asks.id = 'asks';
  const spread = el('div', 't-spread'); spread.id = 'spread';
  const bids = el('div', 't-bids'); bids.id = 'bids';
  bookPane.appendChild(bHd); bookPane.appendChild(asks); bookPane.appendChild(spread); bookPane.appendChild(bids);
  bookCard.appendChild(bookPane);

  const tradesPane = el('div', 't-trades'); tradesPane.id = 'tradesPane'; tradesPane.hidden = true;
  const tHd = el('div', 'hd');
  const htPrice = el('span'); htPrice.id = 'htPrice';
  const htAmount = el('span'); htAmount.id = 'htAmount';
  const htRoute = el('span', 't-hd-lbl', 'Route'); htRoute.id = 'htRoute'; htRoute.hidden = true;
  tHd.appendChild(htPrice); tHd.appendChild(htAmount); tHd.appendChild(htRoute); tHd.appendChild(el('span', 't-hd-lbl', 'Time'));
  const tradesList = el('div', 't-trades-list'); tradesList.id = 'trades';
  tradesPane.appendChild(tHd); tradesPane.appendChild(tradesList);
  bookCard.appendChild(tradesPane);
  term.appendChild(bookCard);

  // Col 3: Order Ticket Card (also Mobile Bottom Sheet)
  const ticketCard = el('section', 't-card t-ticket-card'); ticketCard.id = 'ticketCard';
  const sheetHead = el('div', 't-sheet-head'); sheetHead.id = 'sheetHead';
  const sheetTitle = el('span', 't-sheet-title'); sheetTitle.id = 'sheetTitle';
  const sheetClose = el('button', 'cm-close', '✕'); sheetClose.type = 'button'; sheetClose.id = 'sheetClose'; sheetClose.setAttribute('aria-label', 'Close order ticket');
  sheetHead.appendChild(sheetTitle); sheetHead.appendChild(sheetClose);
  ticketCard.appendChild(sheetHead);
  const orderForm = el('div', 't-ticket'); orderForm.id = 'orderForm';
  ticketCard.appendChild(orderForm);
  term.appendChild(ticketCard);

  root.appendChild(term);

  // ---- Bottom Blotter ----
  const bottom = el('div', 't-card t-bottom');
  const oHead = el('div', 't-head');
  const ordTabs = el('div', 't-tabs'); ordTabs.id = 'ordTabs';
  for (const [k, label, id, on] of [
    ['open', 'Open orders', 'tabOpenOrders', true],
    ['balances', 'Balances', 'tabBalances', false],
    ['trades', 'Trades', 'tabTrades', false],
    ['history', 'Order history', 'tabHistory', false],
  ]) {
    const b = el('button', null, label); b.type = 'button'; b.dataset.o = k; b.id = id;
    b.setAttribute('aria-pressed', String(on));
    ordTabs.appendChild(b);
  }
  const thisMktLbl = el('label', 't-opt t-mkt-only');
  const thisMktChk = el('input'); thisMktChk.type = 'checkbox'; thisMktChk.id = 'thisMarket'; thisMktChk.checked = true;
  thisMktLbl.appendChild(thisMktChk);
  thisMktLbl.appendChild(document.createTextNode('This market only'));
  oHead.appendChild(ordTabs); oHead.appendChild(el('span', 't-sp')); oHead.appendChild(thisMktLbl);
  bottom.appendChild(oHead);
  const ordNote = el('p', 't-empty'); ordNote.id = 'ordersNote'; ordNote.hidden = true;
  const ordBox = el('div', 't-scroll'); ordBox.id = 'ordersBox';
  bottom.appendChild(ordNote); bottom.appendChild(ordBox);
  root.appendChild(bottom);

  // ---- Mobile sticky Buy / Sell bar + shade ----
  const shade = el('div', 't-sheet-shade'); shade.id = 'shade';
  const phoneBar = el('div', 't-phone-bar');
  const phoneBal = el('div', 't-phone-bal'); phoneBal.id = 'phBal'; phoneBal.hidden = true;
  const phoneBtns = el('div', 't-phone-btns');
  const phBuy = el('button', 't-go buy', 'Buy'); phBuy.type = 'button'; phBuy.id = 'phBuy';
  const phSell = el('button', 't-go sell', 'Sell'); phSell.type = 'button'; phSell.id = 'phSell';
  phoneBtns.appendChild(phBuy); phoneBtns.appendChild(phSell);
  phoneBar.appendChild(phoneBal);
  phoneBar.appendChild(phoneBtns);
  root.appendChild(shade);
  root.appendChild(phoneBar);
}

export function mountPair(root, life) {
  const initial = resolveInitialPair(location.search);
  if (initial.kind === 'not-found') {
    renderNotFound(root, initial.raw);
    return {
      onUrl() {
        const next = resolveInitialPair(location.search);
        if (next.kind !== 'not-found') mountPair(root, life);
      },
    };
  }

  buildTerminalDom(root);

  let view = null;
  let canon = null;
  let inv = false;
  let canonBook = null, book = null, ticker = null;
  let bookLoaded = false, bookError = null, bookReqId = 0;
  let side = 'buy', type = 'market', busy = false, features = new Set();
  // Explicit 1% default slippage cap (never silently uncapped when cap selected!).
  let slippageCap = 1;
  let highImpactConfirmed = false;
  let confirmedImpactPct = null;
  let latestImpactDelta = 0;
  let useSats = !!store.get(SATS_KEY, false);
  const status = statusLine(() => $('fStatus'));
  let intervalKey = store.get(INT_KEY, '1H'), chartType = store.get(TYPE_KEY, 'candles');
  const shown = new Set(store.get(IND_KEY, INDICATORS.filter((i) => i.on).map((i) => i.key)));
  let groupStep = null, balances = {}, ordTab = 'open', lastCandle = null, lastTradeDir = 0;
  let dev = false, route = 'one', offersAll = [], lastTrades = [];

  const fmtDisplayPrice = (p) => {
    if (p == null || !(p > 0) || !Number.isFinite(p)) return '—';
    if (view && view.quote === 'BTC' && useSats && p < 0.001) {
      return Math.round(p * 1e8).toLocaleString('en-US') + ' sats';
    }
    return fmtPrice(p);
  };

  function resetHighImpactGuard() {
    highImpactConfirmed = false;
    confirmedImpactPct = null;
    const chk = $('fGuardChk');
    if (chk) chk.checked = false;
  }

  // ---- Pair-switcher popover + `/` keyboard shortcut ----
  const pop = $('pairPopover');
  const switchBtn = $('pairSwitchBtn');
  let popOpen = false;
  function setPopOpen(next) {
    popOpen = !!next;
    pop.hidden = !popOpen;
    switchBtn.setAttribute('aria-expanded', String(popOpen));
    if (popOpen) setTimeout(() => tickers.focusSearch(), 0);
  }
  switchBtn.onclick = (e) => { e.stopPropagation(); setPopOpen(!popOpen); };
  $('pairPopClose').onclick = () => setPopOpen(false);
  const onDocClick = (e) => { if (popOpen && !pop.contains(e.target) && !switchBtn.contains(e.target)) setPopOpen(false); };
  const onKeyDown = (e) => {
    if (e.key === 'Escape' && popOpen) { setPopOpen(false); switchBtn.focus(); return; }
    if (e.key === '/' && !popOpen && !e.metaKey && !e.ctrlKey && !e.altKey) {
      const tag = (document.activeElement && document.activeElement.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      e.preventDefault();
      setPopOpen(true);
    }
  };
  document.addEventListener('click', onDocClick);
  document.addEventListener('keydown', onKeyDown);
  life.add(() => {
    document.removeEventListener('click', onDocClick);
    document.removeEventListener('keydown', onKeyDown);
  });

  // ---- Mobile bottom-sheet inert management ----
  const syncSheetInert = () => {
    const tc = $('ticketCard');
    if (!tc) return;
    const isMob = window.matchMedia && window.matchMedia('(max-width: 860px)').matches;
    tc.inert = !!(isMob && !tc.classList.contains('open'));
  };
  syncSheetInert();
  window.addEventListener('resize', syncSheetInert);
  life.add(() => window.removeEventListener('resize', syncSheetInert));

  // ---- Mobile segmented tabs ----
  for (const b of $('mobTabs').querySelectorAll('button')) {
    b.onclick = () => {
      pressOne($('mobTabs'), b);
      const m = b.dataset.m;
      $('termGrid').dataset.mobTab = m;
      if (m === 'book' || m === 'trades') {
        const isTrades = m === 'trades';
        const targetTab = $('bookTabs').querySelector(`button[data-b="${m}"]`);
        if (targetTab) pressOne($('bookTabs'), targetTab);
        $('bookPane').hidden = isTrades;
        $('tradesPane').hidden = !isTrades;
        $('groupStep').style.visibility = isTrades ? 'hidden' : 'visible';
      }
    };
  }

  // ---- Chart ----
  const priceChart = createPriceChart(LW, $('priceChart'), { type: chartType, indicators: shown });
  const depthChart = createDepthChart(LW, $('depthChart'));
  let viewMode = 'price';
  const legend = $('legend');

  const showLegend = (c) => {
    legend.textContent = '';
    if (!c) return;
    const ohlc = el('div', 't-leg-ohlc');
    for (const [k, v] of [['O', c.o], ['H', c.h], ['L', c.l], ['C', c.c]]) {
      const sp = el('span', 't-leg-item');
      sp.appendChild(el('i', null, k));
      sp.appendChild(document.createTextNode(' ' + fmtPrice(v)));
      ohlc.appendChild(sp);
    }
    const ch = c.o > 0 ? (c.c - c.o) / c.o * 100 : 0;
    ohlc.appendChild(el('span', ch >= 0 ? 'up' : 'down', (ch >= 0 ? '+' : '') + ch.toFixed(2) + '%'));
    legend.appendChild(ohlc);

    const inds = priceChart.indicatorReadout(c.t);
    if (inds.length) {
      const indRow = el('div', 't-leg-inds');
      for (const item of inds) {
        const chip = el('span', 't-leg-ind');
        chip.style.color = item.color;
        chip.textContent = item.key.toUpperCase() + ' ' + fmtPrice(item.value);
        indRow.appendChild(chip);
      }
      legend.appendChild(indRow);
    }
  };
  priceChart.onHover((c) => showLegend(c || lastCandle));

  for (const r of INTERVALS) {
    const b = el('button', null, r.key); b.type = 'button'; b.dataset.r = r.key;
    b.setAttribute('aria-pressed', r.key === intervalKey ? 'true' : 'false');
    b.onclick = () => { intervalKey = r.key; store.set(INT_KEY, intervalKey); pressOne($('intervalTabs'), b); refreshData(); };
    $('intervalTabs').appendChild(b);
  }
  for (const b of $('typeTabs').querySelectorAll('button')) {
    b.setAttribute('aria-pressed', b.dataset.t === chartType ? 'true' : 'false');
    b.onclick = () => { chartType = b.dataset.t; store.set(TYPE_KEY, chartType); pressOne($('typeTabs'), b); priceChart.setType(chartType); };
  }
  for (const b of $('viewTabs').querySelectorAll('button')) {
    b.onclick = () => {
      viewMode = b.dataset.v; pressOne($('viewTabs'), b);
      const d = viewMode === 'depth';
      $('priceChart').style.visibility = d ? 'hidden' : 'visible';
      $('depthChart').style.visibility = d ? 'visible' : 'hidden';
      for (const id of ['intervalTabs', 'typeTabs', 'indBtn']) $(id).style.visibility = d ? 'hidden' : 'visible';
      legend.hidden = d; $('chartNote').hidden = d;
      if (d) drawDepth();
    };
  }
  const indMenu = $('indMenu');
  for (const ind of INDICATORS) {
    const l = el('label');
    const c = el('input'); c.type = 'checkbox'; c.checked = shown.has(ind.key);
    c.onchange = () => {
      if (c.checked) shown.add(ind.key); else shown.delete(ind.key);
      store.set(IND_KEY, [...shown]);
      priceChart.setIndicators(shown);
      showLegend(lastCandle);
    };
    const sw = el('span', 'sw'); sw.style.background = ind.color;
    l.appendChild(c); l.appendChild(sw); l.appendChild(document.createTextNode(ind.label));
    indMenu.appendChild(l);
  }
  $('indBtn').onclick = (e) => {
    e.stopPropagation();
    indMenu.hidden = !indMenu.hidden;
    $('indBtn').setAttribute('aria-expanded', String(!indMenu.hidden));
  };
  const onCloseInd = (e) => { if (!indMenu.hidden && !indMenu.contains(e.target) && e.target !== $('indBtn')) { indMenu.hidden = true; $('indBtn').setAttribute('aria-expanded', 'false'); } };
  document.addEventListener('click', onCloseInd);
  life.add(() => document.removeEventListener('click', onCloseInd));
  life.add(() => { priceChart.remove(); depthChart.remove(); });

  $('satsBtn').onclick = () => {
    useSats = !useSats;
    store.set(SATS_KEY, useSats);
    $('satsBtn').setAttribute('aria-pressed', String(useSats));
    paintSummary();
    if (book) paintBook();
    paintTrades(lastTrades);
  };

  // ---- Pair selection & header painting ----
  function renderFavState() {
    const fb = $('pairFavBtn');
    if (!fb || !view) return;
    fb.setAttribute('aria-pressed', String(isFavouritePair(view.base, view.quote)));
  }
  $('pairFavBtn').onclick = () => {
    if (!view) return;
    toggleFavouritePair(view.base, view.quote);
    renderFavState();
    tickers.redraw();
  };

  function renderHeaderBadges() {
    const b = $('pairBadges'); b.textContent = '';
    b.appendChild(buildAssetBadges(view.base, view.quote));

    const supBar = $('supBanner'); supBar.textContent = '';
    const notes = [];
    if (assetSupervised(view.base)) notes.push({ kind: 'sup', text: `${tk(view.base)}: ${supervisionNote(view.base)}` });
    if (assetSupervised(view.quote)) notes.push({ kind: 'sup', text: `${tk(view.quote)}: ${supervisionNote(view.quote)}` });
    if (!isAssetVerified(view.base)) notes.push({ kind: 'unv', text: `Unverified asset ${tk(view.base)} (${view.base.slice(0, 12)}…): confirm the asset ID before trading.` });
    if (!isAssetVerified(view.quote)) notes.push({ kind: 'unv', text: `Unverified asset ${tk(view.quote)} (${view.quote.slice(0, 12)}…): confirm the asset ID before trading.` });

    if (notes.length) {
      supBar.hidden = false;
      for (const n of notes) supBar.appendChild(el('div', 't-sup-item ' + n.kind, n.text));
    } else {
      supBar.hidden = true;
    }
  }

  function setPair(p, { push = false } = {}) {
    view = { base: p.base, quote: p.quote };
    canon = orient(p.base, p.quote, tk, isAssetVerified);
    inv = canon.base !== view.base;
    canonBook = book = ticker = null; groupStep = null; lastCandle = null; lastTradeDir = 0;
    bookLoaded = false; bookError = null;
    resetHighImpactGuard();
    const u = new URL(location.href); u.searchParams.set('pair', pairParam(view.base, view.quote));
    if (push) history.pushState(null, '', u); else history.replaceState(null, '', u);
    document.title = tk(view.base) + '/' + tk(view.quote) + ' · SeqDEX';
    const n = $('pairName'); n.textContent = '';
    n.appendChild(el('span', 't-base', tk(view.base)));
    n.appendChild(el('span', 't-slash', '/'));
    n.appendChild(el('span', 'q', tk(view.quote)));
    $('sumAv').textContent = tk(view.base).slice(0, 2).toUpperCase();
    $('lastPrice').textContent = '—'; $('lastUsd').textContent = '';
    $('lastChange').textContent = '—'; $('lastChange').className = 'num';
    $('statHigh').textContent = '—'; $('statLow').textContent = '—'; $('statVol').textContent = '—';
    $('phBuy').textContent = 'Buy ' + tk(view.base);
    $('phSell').textContent = 'Sell ' + tk(view.base);
    for (const id of ['hPrice', 'htPrice']) setHeaderWithUnit($(id), 'Price', tk(view.quote));
    for (const id of ['hAmount', 'htAmount']) setHeaderWithUnit($(id), 'Amount', tk(view.base));
    setHeaderWithUnit($('hTotal'), 'Total', priceUsd(view.quote) > 0 ? 'USD' : tk(view.quote));
    for (const id of ['asks', 'bids', 'spread', 'trades']) $(id).textContent = '';
    $('bookErrBar').hidden = true;
    renderFavState();
    renderHeaderBadges();
    tickers.redraw();
    if (!busy) status.say('status', '');
    renderForm();
    refreshBook(); refreshData(); refreshOrders(); readBalances();
    window.scrollTo(0, 0);
  }
  $('flip').onclick = () => setPair({ base: view.quote, quote: view.base }, { push: true });

  const tickers = mountTickers($('tickers'), {
    compact: true,
    current: () => view,
    onPick: (r) => { setPopOpen(false); setPair({ base: r.base, quote: r.quote }, { push: true }); },
    onData: (list) => { if (!view && list.length) setPair(defaultPair(list)); },
  });
  life.add(tickers.stop);

  function defaultPair(list) {
    let best = list[0];
    let bestScore = -1;
    for (const t of list) {
      const vol = volumeOf(t, assetMeta, priceUsd, tk) || 0;
      const score = vol + Number(t.trades_24h || 0);
      if (score > bestScore) { bestScore = score; best = t; }
    }
    return orientDisplay(best.base, best.quote, tk, isAssetVerified);
  }

  // ---- Market data: ticker, candles, trades ----
  const unit = (p) => (p > 0 ? p * Math.pow(10, prec(view.base) - prec(view.quote)) : null);
  async function refreshData() {
    if (!view) return;
    const v = view, r = intervalOf(intervalKey);
    const path = `${MOUNTS.chain}/v1/market/${v.base}/${v.quote}`;
    const limit = r.span ? Math.min(1000, Math.ceil(r.span / r.interval) + 50) : 1000;
    const [tkr, cd, tr] = await Promise.all([
      getJSON(path + '/ticker').catch(() => null),
      getJSON(path + `/candles?interval=${r.interval}&limit=${limit}`).catch(() => null),
      getJSON(path + '/trades?limit=60').catch(() => null),
    ]);
    if (view !== v || !life.alive) return;
    ticker = tkr;
    const candles = ((cd && cd.candles) || []).map((c) => ({
      t: c.t, o: unit(c.o), h: unit(c.h), l: unit(c.l), c: unit(c.c),
      v: Number(c.v) / Math.pow(10, prec(v.base)),
    }));
    priceChart.setCandles(candles, Math.floor(Date.now() / 1000), r);
    lastCandle = candles[candles.length - 1] || null;
    showLegend(lastCandle);
    $('chartNote').textContent = candles.length ? '' : 'No trades yet';
    const tradeArr = (tr && tr.trades) || [];
    if (tradeArr.length >= 2) {
      const a = Number(tradeArr[tradeArr.length - 1].price);
      const b = Number(tradeArr[tradeArr.length - 2].price);
      lastTradeDir = a > b ? 1 : a < b ? -1 : 0;
    }
    paintSummary();
    paintTrades(tradeArr);
    if (book) paintBook();
  }

  function paintSummary() {
    const t = ticker || {};
    const last = unit(Number(t.last));
    const showSatsToggle = view.quote === 'BTC' && last != null && last < 0.001;
    $('satsBtn').hidden = !showSatsToggle;
    $('satsBtn').setAttribute('aria-pressed', String(useSats));

    $('lastPrice').textContent = last ? fmtDisplayPrice(last) : '—';
    const q = priceUsd(view.quote);
    const qtUp = tk(view.quote).toUpperCase();
    const isUsdQuote = qtUp === 'USDX' || qtUp === 'USDC' || qtUp === 'USDC.E' || qtUp === 'USDT' || qtUp === 'USD';
    $('lastUsd').textContent = last && q > 0 && !isUsdQuote ? '≈ ' + fmtUsdCompact(last * q) : '';
    if (last) document.title = fmtPrice(last) + ' ' + tk(view.base) + '/' + tk(view.quote) + ' · SeqDEX';

    const lc = $('lastChange'); lc.textContent = '—'; lc.className = 'num';
    if (t.change_pct_24h != null && Number.isFinite(Number(t.change_pct_24h))) {
      const v = Number(t.change_pct_24h);
      lc.classList.add(v >= 0 ? 'up' : 'down');
      lc.textContent = (v >= 0 ? '+' : '') + v.toFixed(2) + '%';
    }
    if (t.trades_24h) {
      $('statHigh').textContent = fmtDisplayPrice(unit(Number(t.high_24h)));
      $('statLow').textContent = fmtDisplayPrice(unit(Number(t.low_24h)));
      const vu = volumeOf(t, assetMeta, priceUsd, tk);
      $('statVol').textContent = vu != null
        ? '$' + fmtUsd(vu, vu < 100 ? 2 : 0)
        : fmtUsd(Number(t.quote_volume_24h || 0) / Math.pow(10, prec(view.quote)), 2) + ' ' + tk(view.quote);
    } else {
      $('statHigh').textContent = '—';
      $('statLow').textContent = '—';
      $('statVol').textContent = '—';
    }
  }

  function paintTrades(trades) {
    lastTrades = trades;
    const box = $('trades'); box.textContent = '';
    $('tradesPane').classList.toggle('dev', dev); $('htRoute').hidden = !dev;
    if (!trades.length) { box.appendChild(el('p', 't-empty', 'No trades yet')); return; }
    for (const t of trades.slice().reverse().slice(0, 40)) {
      const row = el('div', 'row');
      row.appendChild(el('span', t.side === 'sell' ? 'down' : 'up', fmtDisplayPrice(unit(t.price))));
      row.appendChild(el('span', null, fmtMagnitude(String(t.size), prec(view.base))));
      if (dev) row.appendChild(el('span', 'route', RAIL_NAMES[t.rail] || t.rail || '—'));
      row.appendChild(el('span', null, new Date(t.ts * 1000).toTimeString().slice(0, 8)));
      box.appendChild(row);
    }
  }

  // ---- Order Book (fail-closed on relay errors!) ----
  function paintBookError() {
    const bar = $('bookErrBar');
    if (!bar) return;
    if (!bookError) { bar.hidden = true; bar.textContent = ''; return; }
    bar.hidden = false;
    bar.textContent = '';
    bar.appendChild(el('span', null, 'Order book unavailable.'));
    const retry = el('button', 't-btn', 'Retry');
    retry.type = 'button';
    retry.onclick = () => refreshBook();
    bar.appendChild(retry);
  }

  async function refreshBook() {
    if (!view) return;
    const reqId = ++bookReqId;
    const v = view, c = canon;
    const opts = {
      base: c.base, quote: c.quote, basePrec: prec(c.base), quotePrec: prec(c.quote),
      pools: await P.supports('dexFillPool').catch(() => false),
    };
    let offers = [];
    try {
      if (c.quote === 'BTC') {
        offers = await bookOffers('ln', c.base, c.quote);
      } else {
        const [ab, ba, fab, fba] = await Promise.all([
          bookOffers('chain', c.base, c.quote),
          bookOffers('chain', c.quote, c.base),
          relayList('chain', c.base, c.quote, 'fills'),
          relayList('chain', c.quote, c.base, 'fills'),
        ]);
        offers = [...ab, ...ba];
        opts.remainders = remaindersOf([...fab, ...fba]);
      }
      if (reqId !== bookReqId || view !== v || !life.alive) return;
      bookError = null;
      bookLoaded = true;
      paintBookError();
      offersAll = offers;
      drawRoutes();
      canonBook = mergeBook(route === 'one' ? offers : offers.filter((o) => routeOf(o) === route), opts);
      book = inv ? invertBook(canonBook) : canonBook;
      paintBook();
      updateSheetTitle();
      if (viewMode === 'depth') drawDepth();
      tether();
    } catch (e) {
      if (reqId !== bookReqId || view !== v || !life.alive) return;
      bookError = (e && e.message) || 'relay unreachable';
      bookLoaded = false;
      paintBookError();
      tether();
    }
  }

  function stepsFor(p) {
    if (!(p > 0)) return [];
    const s = Math.pow(10, Math.floor(Math.log10(p)) - 4);
    return [s, s * 10, s * 100, s * 1000].map((x) => Number(x.toPrecision(1)));
  }

  function grouped(levels, step, up) {
    if (!step) return levels;
    const m = new Map();
    for (const l of levels) {
      const p = Number(((up ? Math.ceil(l.price / step - 1e-9) : Math.floor(l.price / step + 1e-9)) * step).toPrecision(12));
      const g = m.get(p) || { price: p, size: 0n, total: 0n, orders: 0 };
      g.size += l.size; g.total += l.total; g.orders += l.orders; m.set(p, g);
    }
    return [...m.values()].sort((a, b) => (up ? a.price - b.price : b.price - a.price));
  }

  function paintBook() {
    const best = book.best.ask ?? book.best.bid;
    const sel = $('groupStep');
    if (groupStep == null && best) {
      const steps = stepsFor(best);
      sel.textContent = '';
      for (const s of steps) {
        const o = el('option', null, fmtStep(s));
        o.value = String(s);
        sel.appendChild(o);
      }
      groupStep = steps[0] || 0;
      sel.onchange = () => { groupStep = Number(sel.value); paintBook(); };
    }

    const asks = grouped(book.asks, groupStep, true).slice(0, DEPTH_ROWS);
    const bids = grouped(book.bids, groupStep, false).slice(0, DEPTH_ROWS);
    let run = 0n; const ad = asks.map((l) => (run += l.size));
    run = 0n; const bd = bids.map((l) => (run += l.size));
    const max = Number([...ad, ...bd].reduce((a, b) => (b > a ? b : a), 0n)) || 1;
    const hasQuoteUsd = priceUsd(view.quote) > 0;
    setHeaderWithUnit($('hTotal'), 'Total', hasQuoteUsd ? 'USD' : tk(view.quote));

    const row = (l, depth, cls) => {
      const r = el('div', 'row ' + cls);
      r.appendChild(el('span', null, fmtDisplayPrice(l.price)));
      r.appendChild(el('span', null, fmtMagnitude(l.size, prec(view.base))));
      const u = hasQuoteUsd ? usdFor(view.quote, l.total) : null;
      r.appendChild(el('span', null, u != null ? '$' + fmtUsd(u, u < 10 ? 2 : 0) : fmtMagnitude(l.total, prec(view.quote))));
      const bar = el('i', 'bar'); bar.style.width = (Number(depth) / max * 100).toFixed(1) + '%'; r.appendChild(bar);
      r.title = l.orders + (l.orders === 1 ? ' order' : ' orders') + ' · Click to set Limit price';
      r.onclick = () => {
        const pStr = l.price.toFixed(Math.min(prec(view.quote), 10)).replace(/0+$/, '').replace(/\.$/, '');
        if (type !== 'limit') {
          type = 'limit';
          renderForm();
        }
        if ($('fPrice')) {
          $('fPrice').value = pStr;
          tether();
        }
      };
      return r;
    };

    $('asks').textContent = ''; $('bids').textContent = '';
    asks.forEach((l, i) => $('asks').prepend(row(l, ad[i], 'ask')));
    bids.forEach((l, i) => $('bids').appendChild(row(l, bd[i], 'bid')));

    const sp = $('spread'); sp.textContent = '';
    const last = ticker ? unit(Number(ticker.last)) : null;
    const qtUp = tk(view.quote).toUpperCase();
    const isUsdQuote = qtUp === 'USDX' || qtUp === 'USDC' || qtUp === 'USDC.E' || qtUp === 'USDT' || qtUp === 'USD';
    const leftSp = el('span', 't-sp-last');
    const arrow = lastTradeDir > 0 ? ' ↑' : lastTradeDir < 0 ? ' ↓' : '';
    const lNum = el('span', 'l ' + (lastTradeDir > 0 ? 'up' : lastTradeDir < 0 ? 'down' : ''), last ? fmtDisplayPrice(last) + arrow : '—');
    leftSp.appendChild(lNum);
    const qUsd = priceUsd(view.quote);
    if (last && qUsd > 0 && !isUsdQuote) {
      leftSp.appendChild(el('span', 't-sp-usd', ' ≈ ' + fmtUsdCompact(last * qUsd)));
    }
    sp.appendChild(leftSp);

    const a = book.best.ask, b = book.best.bid;
    const rightSp = el('span', 's');
    if (a != null && b != null) {
      const diff = Math.abs(a - b);
      const pct = ((a - b) / ((a + b) / 2) * 100).toFixed(2);
      const diffStr = diff >= 1 ? diff.toFixed(2) : Number(diff.toPrecision(3)).toFixed(Math.min(8, Math.max(2, 2 - Math.floor(Math.log10(diff || 1))))).replace(/0+$/, '').replace(/\.$/, '');
      rightSp.textContent = 'Spread ' + (a < b ? '-' : '') + diffStr + ' (' + pct + '%)';
    } else {
      rightSp.textContent = a == null && b == null ? 'Empty book' : a == null ? 'Bids only' : 'Asks only';
    }
    sp.appendChild(rightSp);
  }

  function drawDepth() {
    if (!book) return;
    const u = (l) => ({ price: l.price, size: Number(l.size) / Math.pow(10, prec(view.base)) });
    depthChart.setBook(book.bids.map(u), book.asks.map(u));
  }

  for (const b of $('bookTabs').querySelectorAll('button')) {
    b.onclick = () => {
      pressOne($('bookTabs'), b);
      const t = b.dataset.b === 'trades';
      $('bookPane').hidden = t;
      $('tradesPane').hidden = !t;
      $('groupStep').style.visibility = t ? 'hidden' : 'visible';
    };
  }

  // ---- Developer detail: book by route ----
  function drawRoutes() {
    const box = $('routeChips');
    box.hidden = !dev;
    if (!dev) { route = 'one'; return; }
    const n = { covenant: 0, leaf: 0, pool: 0, ln: 0 };
    for (const o of offersAll) { const r = routeOf(o); if (r in n) n[r]++; }
    box.textContent = '';
    for (const [k, label] of [['one', 'Settles in one step'], ['covenant', 'On-chain covenant'], ['leaf', 'Resting leaf'], ['pool', 'Pools'], ['ln', 'Lightning']]) {
      if (k === 'ln' ? canon.quote !== 'BTC' : k !== 'one' && canon.quote === 'BTC') continue;
      const b = el('button', 'r-' + k, k === 'one' ? label : label + ' ' + n[k]); b.type = 'button';
      b.setAttribute('aria-pressed', route === k ? 'true' : 'false');
      b.disabled = k !== 'one' && !n[k];
      b.onclick = () => { route = k; groupStep = null; refreshBook(); };
      box.appendChild(b);
    }
  }
  function readMode() {
    const was = dev;
    dev = developerView(state.mode);
    if (dev !== was && view) { drawRoutes(); paintTrades(lastTrades); if (!dev) refreshBook(); }
  }

  // ---- Order ticket ----
  let fixed = 'pay';
  const payAsset = () => (side === 'buy' ? view.quote : view.base);
  const recvAsset = () => (side === 'buy' ? view.base : view.quote);

  function updateSheetTitle() {
    const st = $('sheetTitle');
    if (!st || !view) return;
    const best = side === 'buy' ? (book && book.best.ask) : (book && book.best.bid);
    const bestLbl = side === 'buy' ? 'Best Ask' : 'Best Bid';
    st.textContent = (side === 'buy' ? 'Buy ' : 'Sell ') + tk(view.base) + (best != null ? ` · ${bestLbl} ${fmtDisplayPrice(best)}` : '');
  }

  function renderForm() {
    const box = $('orderForm'); box.textContent = '';
    resetHighImpactGuard();
    updateSheetTitle();

    const sides = el('div', 't-sides');
    for (const s of ['buy', 'sell']) {
      const b = el('button', s, (s === 'buy' ? 'Buy ' : 'Sell ') + tk(view.base)); b.type = 'button'; b.id = 'side-' + s;
      b.setAttribute('aria-pressed', side === s ? 'true' : 'false');
      b.onclick = () => { side = s; renderForm(); };
      sides.appendChild(b);
    }
    box.appendChild(sides);

    const types = el('div', 't-tabs');
    const kinds = [['market', 'Market'], ['limit', 'Limit']];
    if (features.has('order-auction')) kinds.push(['auction', 'Auction']);
    if (!kinds.some(([k]) => k === type)) type = 'market';
    for (const [k, label] of kinds) {
      const b = el('button', null, label); b.type = 'button'; b.id = 'type-' + k;
      b.setAttribute('aria-pressed', type === k ? 'true' : 'false');
      b.onclick = () => { type = k; renderForm(); };
      types.appendChild(b);
    }
    box.appendChild(types);

    if (type === 'auction') box.appendChild(el('p', 't-small', 'Trades at the next auction\'s one price, at your limit or better.'));

    const bal = el('div', 't-bal-dual'); bal.id = 'fBal'; box.appendChild(bal);

    const field = (id, label, hint, unitText, onInput = tether) => {
      const f = el('label', 't-fld'); f.htmlFor = id;
      const k = el('span', 'k t-k', label); if (hint) k.appendChild(el('em', null, hint)); f.appendChild(k);
      const v = el('span', 'v');
      const i = el('input'); i.id = id; i.type = 'text'; i.inputMode = 'decimal'; i.autocomplete = 'off'; i.spellcheck = false;
      i.placeholder = '0.00';
      i.addEventListener('input', onInput);
      v.appendChild(i); v.appendChild(el('small', null, unitText)); f.appendChild(v);
      box.appendChild(f);
      return i;
    };

    if (type !== 'market') {
      const p = field('fPrice', 'Limit Price', tk(view.quote) + ' per ' + tk(view.base), tk(view.quote));
      const best = side === 'buy' ? (book && book.best.bid) : (book && book.best.ask);
      if (best != null) p.value = best.toFixed(Math.min(prec(view.quote), 8)).replace(/0+$/, '').replace(/\.$/, '');
    }

    field('fPay', 'You pay', '', tk(payAsset()), () => { fixed = 'pay'; resetHighImpactGuard(); tether(); });

    const connected = !!P.account();
    const pcts = el('div', 't-pcts');
    for (const f of [0.25, 0.5, 0.75, 1]) {
      const b = el('button', null, f === 1 ? 'Max' : f * 100 + '%'); b.type = 'button';
      b.disabled = !connected;
      b.onclick = () => {
        const v = maxPay();
        if (v > 0) {
          $('fPay').value = String(+(v * f).toFixed(prec(payAsset())));
          fixed = 'pay';
          resetHighImpactGuard();
          tether();
        }
      };
      pcts.appendChild(b);
    }
    box.appendChild(pcts);

    field('fReceive', 'You receive', '', tk(recvAsset()), () => { fixed = 'receive'; resetHighImpactGuard(); tether(); });

    // Explicit max-slippage cap for Market orders (1% default; never silently uncapped)
    if (type === 'market' && connected) {
      const slipRow = el('div', 't-slip-row');
      slipRow.appendChild(el('span', 't-k', 'Max Slippage'));
      const slipBtns = el('div', 't-tabs sm');
      for (const [val, lbl] of [[0.5, '0.5%'], [1, '1%'], [2, '2%'], [5, '5%'], [null, 'No cap']]) {
        const b = el('button', null, lbl); b.type = 'button';
        b.setAttribute('aria-pressed', String(slippageCap === val));
        b.onclick = () => { slippageCap = val; pressOne(slipBtns, b); tether(); };
        slipBtns.appendChild(b);
      }
      slipRow.appendChild(slipBtns);
      box.appendChild(slipRow);
    }

    if (type === 'limit') {
      const lockLine = el('div', 't-lock-note'); lockLine.id = 'fLockNote';
      box.appendChild(lockLine);
      renderOptions(box);
      updateLockNote();
    }

    const est = el('div', 't-est'); est.id = 'fEstimate'; box.appendChild(est);

    const guard = el('label', 't-guard'); guard.id = 'fGuard'; guard.hidden = true;
    const guardChk = el('input'); guardChk.type = 'checkbox'; guardChk.id = 'fGuardChk';
    guardChk.onchange = () => {
      highImpactConfirmed = guardChk.checked;
      confirmedImpactPct = guardChk.checked ? latestImpactDelta : null;
      updateGoDisabled();
    };
    guard.appendChild(guardChk);
    guard.appendChild(el('span', null, 'I understand this market order has high price impact (>5%).'));
    box.appendChild(guard);

    const go = el('button', 't-go ' + (connected ? side : 'connect')); go.type = 'button'; go.id = 'fGo';
    box.appendChild(go);
    box.appendChild(el('p', 't-small', 'Your wallet shows exact amounts and fees before signing.'));
    const st = el('div', 'status'); st.id = 'fStatus'; st.setAttribute('role', 'status'); st.setAttribute('aria-live', 'polite');
    box.appendChild(st);
    status.paint();
    go.disabled = busy;
    go.onclick = () => {
      if (!P.account()) { openConnectModal(); return; }
      submit();
    };
    paintBalance(); tether();
  }
  // The limit options the wallet offers (getCapabilities' features); none is drawn otherwise.
  function renderOptions(box) {
    const opts = [];
    if (features.has('order-post-only')) opts.push(['optPostOnly', 'Post only', 'Rest on the book without taking any order.']);
    if (features.has('order-no-rest')) opts.push(['optNoRest', 'Immediate or cancel', 'Fill what is available at your price now; do not rest the remainder.']);
    if (!opts.length && !features.has('order-min-fill') && !features.has('order-take-back-after')) return;
    const d = el('details', 't-opts');
    d.appendChild(el('summary', null, 'Order options'));
    for (const [id, label, hint] of opts) {
      const l = el('label', 't-opt'); const c = el('input'); c.type = 'checkbox'; c.id = id;
      c.onchange = () => {
        if (c.checked) for (const o of ['optPostOnly', 'optNoRest']) if (o !== id && $(o)) $(o).checked = false;
        updateLockNote();
        tether();
      };
      const t = el('span', null, label); t.appendChild(el('small', null, hint));
      l.appendChild(c); l.appendChild(t); d.appendChild(l);
    }
    if (features.has('order-min-fill')) {
      const l = el('label', 't-opt'); l.appendChild(el('span', null, 'Smallest fill'));
      const i = el('input'); i.type = 'text'; i.id = 'optMinFill'; i.inputMode = 'decimal'; i.placeholder = '0'; i.style.width = '90px';
      l.appendChild(i); l.appendChild(el('span', 'faint', tk(view.base))); d.appendChild(l);
    }
    if (features.has('order-take-back-after')) {
      const l = el('label', 't-opt'); const t = el('span', null, 'Cancellable after');
      const s = el('select'); s.id = 'optTakeBack';
      for (const [v, w] of [['', 'Wallet default (~24h)'], ['3600', '1 hour'], ['86400', '1 day'], ['604800', '1 week']]) {
        const o = el('option', null, w); o.value = v; s.appendChild(o);
      }
      s.onchange = updateLockNote;
      t.appendChild(s); t.appendChild(el('small', null, 'Until then the resting order can be filled at your price.'));
      l.appendChild(t); d.appendChild(l);
    }
    box.appendChild(d);
  }

  function updateLockNote() {
    const ln = $('fLockNote');
    if (!ln) return;
    const noRest = $('optNoRest') && $('optNoRest').checked;
    if (noRest) {
      ln.textContent = 'Unfilled remainder returns immediately (nothing rests on the book).';
      return;
    }
    const selVal = $('optTakeBack') && $('optTakeBack').value ? Number($('optTakeBack').value) : 86400;
    ln.textContent = 'Resting limit locked until ~' + formatExpiry(selVal) + ', cancellable after.';
  }

  function maxPay() {
    const pool = state.spendable || balances;
    return Number(pool[payAsset()] || 0) / Math.pow(10, prec(payAsset()));
  }

  function amounts() {
    const typedAsset = fixed === 'pay' ? payAsset() : recvAsset();
    const typed = amountAtoms($(fixed === 'pay' ? 'fPay' : 'fReceive').value, prec(typedAsset));
    const isBase = typedAsset === view.base;
    if (type !== 'market') {
      const pA = priceAtoms($('fPrice').value.trim(), prec(view.quote));
      const one = 10n ** BigInt(prec(view.base));
      return isBase ? { base: typed, quote: (typed * pA) / one, short: null } : { base: (typed * one) / pA, quote: typed, short: null };
    }
    if (!book || bookError || !bookLoaded) return isBase ? { base: typed, quote: null, short: null } : { base: null, quote: typed, short: null };
    if (isBase) { const r = estimate(book, side, typed); return { base: typed, quote: r.quote, short: r.short ? r : null }; }
    const r = estimateQuote(book, side, typed);
    return { base: r.base, quote: typed, short: r.short ? r : null };
  }

  function tether() {
    if (!$('fPay')) return;
    let a = null;
    try { a = amounts(); } catch { /* incomplete number */ }
    const otherId = fixed === 'pay' ? 'fReceive' : 'fPay';
    const otherAsset = fixed === 'pay' ? recvAsset() : payAsset();
    const v = a ? (otherAsset === view.base ? a.base : a.quote) : null;
    const o = $(otherId);
    if (o && document.activeElement !== o) o.value = v != null && v > 0n ? units(v, otherAsset).replace(/,/g, '') : '';
    paintEstimate(a);
  }

  function paintBalance() {
    const b = $('fBal');
    const phBal = $('phBal');
    if (phBal && view) {
      if (P.account()) {
        phBal.hidden = false;
        phBal.textContent = `Avail: ${fmtMagnitude(balances[view.base] || '0', prec(view.base))} ${tk(view.base)} · ${fmtMagnitude(balances[view.quote] || '0', prec(view.quote))} ${tk(view.quote)}`;
      } else {
        phBal.hidden = true;
      }
    }
    if (!b || !view) return;
    b.textContent = '';
    if (!P.account()) {
      b.hidden = true;
      return;
    }
    b.hidden = false;
    const mk = (h) => {
      const item = el('span', 't-bal-item');
      item.appendChild(el('span', 'faint', 'Avail ' + tk(h)));
      item.appendChild(el('span', 'num', fmtMagnitude(balances[h] || '0', prec(h))));
      return item;
    };
    b.appendChild(mk(view.base));
    b.appendChild(mk(view.quote));
  }

  let needsHighImpactGuard = false;
  let blockSubmitReason = null;
  function updateGoDisabled() {
    const go = $('fGo');
    if (!go) return;
    if (!P.account()) { go.disabled = false; return; }
    go.disabled = busy || !!blockSubmitReason || (needsHighImpactGuard && !highImpactConfirmed);
  }

  function paintEstimate(a) {
    const box = $('fEstimate'), go = $('fGo'), guard = $('fGuard');
    if (!box || !view || !go) return;
    box.textContent = '';
    needsHighImpactGuard = false;
    blockSubmitReason = null;
    if (guard) guard.hidden = true;

    const connected = !!P.account();
    const amt = (atoms, h) => fmtMagnitude(atoms, prec(h)) + ' ' + tk(h);
    if (!connected) {
      go.textContent = 'Connect Wallet to Trade';
      go.className = 't-go connect';
    } else {
      go.className = 't-go ' + side;
      go.textContent = (a && a.base > 0n)
        ? (side === 'buy' ? 'Buy ' : 'Sell ') + amt(a.base, view.base)
        : (side === 'buy' ? 'Buy ' : 'Sell ') + tk(view.base);
    }

    const line = (k, v, cls = '') => {
      const d = el('div', cls);
      d.appendChild(el('span', null, k));
      d.appendChild(el('span', null, v));
      box.appendChild(d);
    };

    if (type === 'market') {
      if (bookError) {
        blockSubmitReason = 'Order book unavailable — retry before submitting';
        box.appendChild(el('div', 't-est-high', blockSubmitReason));
        resetHighImpactGuard();
        updateGoDisabled();
        return;
      }
      if (!bookLoaded || !book) {
        blockSubmitReason = 'Loading order book…';
        line('Order book', 'Loading…');
        resetHighImpactGuard();
        updateGoDisabled();
        return;
      }
      if (!(side === 'buy' ? book.asks : book.bids).length) {
        blockSubmitReason = 'No liquidity on the other side right now';
        line('Order book', 'No ' + (side === 'buy' ? 'sellers' : 'buyers') + ' right now');
        resetHighImpactGuard();
        updateGoDisabled();
        return;
      }
      if (a && a.short) {
        box.appendChild(el('div', 't-est-warn', 'Partial depth: book can fill up to ' + amt(a.short.base, view.base) + ' now.'));
      }
      if (!a || !(a.base > 0n)) {
        resetHighImpactGuard();
        updateGoDisabled();
        return;
      }
      const bUsd = priceUsd(view.base), qUsd = priceUsd(view.quote);
      const refInQuote = (bUsd > 0 && qUsd > 0) ? (bUsd / qUsd) : null;
      const imp = estimateMarketImpact(book, side, a.base, prec(view.base), prec(view.quote), refInQuote);
      latestImpactDelta = imp.worstDelta || 0;

      if (imp.avgPrice != null) line('Est. Avg Price', fmtDisplayPrice(imp.avgPrice) + ' ' + tk(view.quote));
      if (imp.impactPct != null) {
        const cls = imp.impactPct >= 5 ? 'est-high' : imp.impactPct >= 1 ? 'est-warn' : '';
        line('Price Impact', imp.impactPct.toFixed(2) + '%', cls);
      }
      if (imp.worstPrice != null) line('Worst Price', fmtDisplayPrice(imp.worstPrice) + ' ' + tk(view.quote));
      if (imp.refDeviationPct != null && imp.refDeviationPct >= 1) {
        const cls = imp.refDeviationPct >= 5 ? 't-est-high' : 't-est-warn';
        box.appendChild(el('div', cls, `Execution price is ${imp.refDeviationPct.toFixed(1)}% worse than reference market price.`));
      }
      if (imp.severity === 'high' && connected) {
        // If impact worsened by >1% since user checked the box, force fresh confirmation.
        if (highImpactConfirmed && confirmedImpactPct != null && latestImpactDelta > confirmedImpactPct + 1.0) {
          resetHighImpactGuard();
        }
        needsHighImpactGuard = true;
        if (guard) guard.hidden = false;
      } else {
        resetHighImpactGuard();
      }
      updateGoDisabled();
      return;
    }

    // ---- Limit / Auction order: computed from ACTUAL rounded canonical signed price ----
    resetHighImpactGuard();
    if (!book || !a || !(a.base > 0n)) { updateGoDisabled(); return; }
    let viewPriceAtoms;
    try { viewPriceAtoms = priceAtoms($('fPrice').value.trim(), prec(view.quote)); } catch { updateGoDisabled(); return; }
    let lim;
    try {
      lim = estimateLimitOrder(book, side, a.base, viewPriceAtoms, prec(view.base), prec(view.quote), {
        inv,
        canonQuotePrec: prec(canon.quote),
        quoteAtoms: a.quote,
      });
    } catch (e) {
      blockSubmitReason = (e && e.message) || 'Invalid limit price';
      box.appendChild(el('div', 't-est-high', blockSubmitReason));
      updateGoDisabled();
      return;
    }
    if (lim.fillsNowBase > 0n) line('Fills now', amt(lim.fillsNowBase, view.base));
    if (lim.restsBase > 0n && !($('optNoRest') && $('optNoRest').checked)) line('Rests on the book', amt(lim.restsBase, view.base));
    line(side === 'buy' ? 'You pay at most' : 'You receive at least', amt(lim.totalQuote, view.quote));
    updateGoDisabled();
  }

  async function submit() {
    if (busy) return;
    status.say('status', '');
    if (!P.hasWallet()) { openConnectModal(); return; }
    let params;
    try {
      const a = amounts();
      const viewPriceAtoms = type !== 'market' ? priceAtoms($('fPrice').value.trim(), prec(view.quote)) : null;
      const bUsd = priceUsd(view.base), qUsd = priceUsd(view.quote);
      const refInQuote = (bUsd > 0 && qUsd > 0) ? (bUsd / qUsd) : null;
      // Refresh live wallet features right before building capped market orders so a
      // submit immediately after connect never misses `order-no-rest`.
      const liveFeatures = (type === 'market' && slippageCap != null && P.account())
        ? await P.features()
        : features;
      params = buildCanonicalOrder({
        type, side, inv, canon,
        baseAtoms: a.base,
        quoteAtoms: a.quote,
        viewPriceAtoms,
        viewBasePrec: prec(view.base),
        viewQuotePrec: prec(view.quote),
        canonBasePrec: prec(canon.base),
        canonQuotePrec: prec(canon.quote),
        book, bookLoaded, bookError,
        slippageCap,
        supportsNoRest: liveFeatures.has('order-no-rest'),
        highImpactConfirmed,
        confirmedImpactPct,
        refPriceInQuote: refInQuote,
      });
      if (type === 'limit') {
        if ($('optPostOnly') && $('optPostOnly').checked) params.post_only = true;
        if ($('optNoRest') && $('optNoRest').checked) params.rest = false;
        if ($('optMinFill') && $('optMinFill').value) params.min_fill = minFillAtoms(amountAtoms($('optMinFill').value, prec(view.base)), inv, BigInt(params.price), prec(canon.base)).toString();
        if ($('optTakeBack') && $('optTakeBack').value) params.take_back_after = Number($('optTakeBack').value);
      }
    } catch (e) { status.say('status err', e.message); return; }
    busy = true; $('fGo').disabled = true;
    try {
      if (!P.account()) await P.connect();
      if (!(await P.supports('placeOrder'))) throw new Error('this version of the wallet cannot trade here; update it from the downloads page');
      status.say('status', 'Waiting for your approval in the wallet…');
      const r = await P.request('placeOrder', params);
      status.say('status ok', placedText(r));
      $('fPay').value = ''; $('fReceive').value = '';
      resetHighImpactGuard();
      closeSheet();
      refresh(); refreshBook();
    } catch (e) {
      const m = (e && e.message) || String(e);
      status.say('status err', /reject|declin|denied/i.test(m) ? 'You declined in the wallet. Nothing was traded.' : m);
    } finally { busy = false; if ($('fGo')) $('fGo').disabled = false; tether(); }
  }

  // ---- the phone: the ticket opens as a sheet from Buy or Sell ----
  const openSheet = (s) => { side = s; renderForm(); $('ticketCard').classList.add('open'); $('shade').classList.add('open'); syncSheetInert(); };
  function closeSheet() { $('ticketCard').classList.remove('open'); $('shade').classList.remove('open'); syncSheetInert(); }
  $('phBuy').onclick = () => openSheet('buy');
  $('phSell').onclick = () => openSheet('sell');
  $('shade').onclick = closeSheet;
  $('sheetClose').onclick = closeSheet;

  // ---- Wallet state subscription ----
  let wasConnected = !!P.account();
  function readBalances() {
    balances = state.held;
    const nowConnected = !!P.account();
    if (nowConnected !== wasConnected) {
      wasConnected = nowConnected;
      if (view) renderForm();
      return;
    }
    paintBalance();
  }
  function readFeatures() {
    const f = state.features;
    const changed = [...f].sort().join() !== [...features].sort().join();
    features = f;
    if (changed && view) renderForm();
  }
  function refreshOrders() {
    if (!view) return;
    const mkt = $('thisMarket').checked ? view : null;
    const count = P.account() ? openOrderCount(state.orders, mkt) : 0;
    $('tabOpenOrders').textContent = count > 0 ? `Open orders (${count})` : 'Open orders';
    drawOrders($('ordersBox'), $('ordersNote'), { tab: ordTab, market: mkt, onChange: refresh });
  }
  for (const b of $('ordTabs').querySelectorAll('button')) {
    b.onclick = () => { ordTab = b.dataset.o; pressOne($('ordTabs'), b); refreshOrders(); };
  }
  $('thisMarket').onchange = refreshOrders;

  if (initial.kind === 'pair') setPair(initial.pair);
  else {
    fetchTickers().then((list) => { if (life.alive && !view && list.length) setPair(defaultPair(list)); }).catch(() => {});
  }
  life.add(subscribe(() => { readBalances(); readFeatures(); refreshOrders(); readMode(); }));
  life.every(refreshBook, BOOK_POLL_MS);
  life.every(refreshData, DATA_POLL_MS);

  return {
    onUrl() {
      const next = resolveInitialPair(location.search);
      if (next.kind === 'not-found') {
        renderNotFound(root, next.raw);
        return;
      }
      if (next.kind === 'pair' && (!view || next.pair.base !== view.base || next.pair.quote !== view.quote)) setPair(next.pair);
    },
  };
}
