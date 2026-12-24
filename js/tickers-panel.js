// Canonical single-row Markets table & compact Pair-Switcher popover panel.
// Zero innerHTML; keyed in-place DOM updates on 15s polls; 50/page pagination;
// debounced search (120ms); horizontal quote chips defaulting to USDX.
import { el } from '../shared/app.js';
import { assetMeta, priceUsd, assetSupervised, supervisionNote, formatPairParam, isAssetVerified } from '../shared/meta.js';
import { MOUNTS } from '../shared/book.js';
import { ANY, canonicalMarkets, quoteChipsOf, defaultQuoteOf, canonicalPairKey, TICKER_WORDS as W } from '../shared/tickers.js';
import { sparkSvgElement } from '../shared/chart.js';
import { go } from './nav.js';

const POLL_MS = 15_000;
const PAGE_SIZE = 50;
const DEBOUNCE_MS = 120;
const FAV_KEY = 'seqdex.favourites';

export const tk = (h) => (h === 'BTC' ? 'BTC' : assetMeta(h).ticker);
const refPrice = (h) => priceUsd(h);

// Price formatting: magnitude-appropriate precision, grouped, never scientific notation.
export function fmtPrice(v) {
  if (v == null || !(v > 0) || !Number.isFinite(v)) return '—';
  const d = v >= 1000 ? 2 : v >= 1 ? 4 : Math.min(8, Math.max(2, 5 - Math.floor(Math.log10(v))));
  return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
}

// Precision step formatting: never renders 1e-10 scientific notation.
export function fmtStep(s) {
  if (!(s > 0) || !Number.isFinite(s)) return '';
  if (s >= 1) return String(s);
  const d = Math.min(12, Math.max(0, -Math.floor(Math.log10(s))));
  return s.toFixed(d).replace(/0+$/, '').replace(/\.$/, '');
}

// Magnitude-formatted tabular book/balance amount (e.g. 179,619.40 instead of 179,619.39980501).
export function fmtMagnitude(atoms, prec = 8) {
  let n;
  try { n = Number(BigInt(atoms)) / Math.pow(10, prec); } catch { return '0'; }
  if (!Number.isFinite(n)) return '0';
  const abs = Math.abs(n);
  if (abs === 0) return '0';
  const d = abs >= 1000 ? 2 : abs >= 1 ? 4 : abs >= 0.001 ? 6 : Math.min(prec, 8);
  return n.toLocaleString('en-US', { minimumFractionDigits: abs >= 1 ? Math.min(d, 2) : 0, maximumFractionDigits: d });
}

export const fmtUsd = (v, digits = 0) => (v == null || !Number.isFinite(v)
  ? '—'
  : v.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits }));

export function fmtUsdCompact(v) {
  if (v == null || !Number.isFinite(v)) return '';
  if (v >= 100) return '$' + fmtUsd(v, 0);
  if (v >= 1) return '$' + fmtUsd(v, 2);
  if (v >= 0.01) return '$' + v.toFixed(4);
  return '$' + v.toFixed(6).replace(/0+$/, '');
}

const fmtChangeText = (c) => (c == null ? '—' : (c >= 0 ? '+' : '') + c.toFixed(2) + '%');

export const pairParam = (base, quote) => formatPairParam(base, quote);

// Builds trust / issuer / supervision badges for a pair or single asset.
export function buildAssetBadges(baseHex, quoteHex = null, { compact = false } = {}) {
  const wrap = el('span', 't-badges');
  const assets = quoteHex ? [baseHex, quoteHex] : [baseHex];
  const bm = assetMeta(baseHex);
  const allVerified = assets.every((h) => isAssetVerified(h));

  if (allVerified && !compact && bm.domain) {
    const v = el('span', 't-badge ver', '✓');
    v.title = 'Verified asset · ' + bm.domain;
    wrap.appendChild(v);
  } else if (!allVerified) {
    const u = el('span', 't-badge unv', 'Unverified');
    u.title = 'Unverified registry asset — verify the asset ID before trading';
    wrap.appendChild(u);
  }

  for (const h of assets) {
    if (assetSupervised(h)) {
      const s = el('span', 't-badge sup', compact ? 'Sup' : 'Supervised');
      s.title = supervisionNote(h);
      wrap.appendChild(s);
      break;
    }
  }
  return wrap;
}

export function loadFavourites() {
  try { return new Set(JSON.parse(localStorage.getItem(FAV_KEY) || '[]')); } catch { return new Set(); }
}
export function saveFavourites(s) {
  try { localStorage.setItem(FAV_KEY, JSON.stringify([...s])); } catch { /* ignore */ }
}
export function isFavouritePair(base, quote, favs = loadFavourites()) {
  const key = canonicalPairKey(base, quote, tk, isAssetVerified);
  return favs.has(key) || favs.has(base + '/' + quote) || favs.has(quote + '/' + base);
}
export function toggleFavouritePair(base, quote) {
  const favs = loadFavourites();
  const key = canonicalPairKey(base, quote, tk, isAssetVerified);
  if (isFavouritePair(base, quote, favs)) {
    favs.delete(key);
    favs.delete(base + '/' + quote);
    favs.delete(quote + '/' + base);
  } else {
    favs.add(key);
  }
  saveFavourites(favs);
  return favs.has(key);
}

let cachedTickers = null;
let cachedAt = 0;
export async function fetchTickers({ fresh = false } = {}) {
  if (!fresh && cachedTickers && Date.now() - cachedAt < 5000) return cachedTickers;
  const r = await fetch(MOUNTS.chain + '/v1/tickers', { cache: 'no-store' });
  if (!r.ok) throw new Error('HTTP ' + r.status);
  const list = (await r.json()).tickers || [];
  cachedTickers = list;
  cachedAt = Date.now();
  return list;
}

export function mountTickers(host, opts = {}) {
  const compact = !!opts.compact;
  let tickers = [];
  let quoteFilter = null; // initialized to defaultQuoteOf (USDX) on first load
  let userPickedQuote = false;
  let search = '';
  let only = null;
  let showInactive = false;
  let sortBy = 'volume';
  let sortDir = 'desc';
  let page = 1;
  let favs = loadFavourites();
  let debounceTimer = null;

  host.textContent = '';

  // Controls toolbar: Quote chips + filters + search + inactive toggle
  const ctl = el('div', 't-ctl' + (compact ? ' compact' : ''));

  const chipRow = el('div', 't-chips');
  chipRow.setAttribute('role', 'tablist');
  chipRow.setAttribute('aria-label', 'Filter by quote asset');
  ctl.appendChild(chipRow);

  const rightCtl = el('div', 't-ctl-r');
  const qWrap = el('div', 't-search-wrap');
  const q = el('input');
  q.type = 'search';
  q.placeholder = compact ? 'Search pair or asset…' : W.search;
  q.setAttribute('aria-label', W.search);
  q.autocomplete = 'off';
  qWrap.appendChild(q);
  rightCtl.appendChild(qWrap);

  const filterBar = el('div', 't-tabs sm');
  const favBtn = el('button', null, '★');
  favBtn.type = 'button'; favBtn.dataset.k = 'fav'; favBtn.title = 'Favourites';
  favBtn.setAttribute('aria-pressed', 'false');
  if (!compact) favBtn.textContent = '★ Favourites';
  filterBar.appendChild(favBtn);

  let heldBtn = null;
  if (!compact) {
    heldBtn = el('button', null, 'You hold');
    heldBtn.type = 'button'; heldBtn.dataset.k = 'held';
    heldBtn.setAttribute('aria-pressed', 'false');
    filterBar.appendChild(heldBtn);
  }
  for (const b of filterBar.children) {
    b.onclick = () => {
      only = only === b.dataset.k ? null : b.dataset.k;
      page = 1;
      for (const x of filterBar.children) x.setAttribute('aria-pressed', x.dataset.k === only ? 'true' : 'false');
      draw();
    };
  }
  rightCtl.appendChild(filterBar);

  let inactiveToggle = null;
  if (!compact) {
    inactiveToggle = el('button', 't-inact-toggle', '');
    inactiveToggle.type = 'button';
    inactiveToggle.setAttribute('aria-pressed', 'false');
    inactiveToggle.hidden = true;
    inactiveToggle.onclick = () => {
      showInactive = !showInactive;
      page = 1;
      inactiveToggle.setAttribute('aria-pressed', String(showInactive));
      draw();
    };
    rightCtl.appendChild(inactiveToggle);
  }

  ctl.appendChild(rightCtl);
  host.appendChild(ctl);

  // Table with sortable columns
  const box = el('div', 't-tkbox');
  const table = el('table', 't-tkr');
  const thead = el('thead');
  const headRow = el('tr');

  const columns = compact
    ? [
        { key: 'pair', label: 'Market', cls: '' },
        { key: 'last', label: 'Last', cls: 'r' },
        { key: 'change', label: '24h %', cls: 'r' },
        { key: 'volume', label: 'Vol', cls: 'r' },
      ]
    : [
        { key: null, label: '', cls: 'star-col' },
        { key: 'pair', label: 'Market', cls: '' },
        { key: 'last', label: W.last, cls: 'r' },
        { key: 'change', label: W.change, cls: 'r' },
        { key: 'spread', label: W.spread, cls: 'r wide' },
        { key: null, label: '24h High / Low', cls: 'r wide' },
        { key: 'volume', label: W.volume, cls: 'r' },
        { key: null, label: '7d', cls: 'r wide' },
      ];

  const sortHeaders = new Map();
  for (const col of columns) {
    const th = el('th', col.cls);
    if (col.key) {
      const btn = el('button', 't-sort', col.label);
      btn.type = 'button';
      const ind = el('span', 't-sort-ind', '');
      btn.appendChild(ind);
      btn.onclick = () => {
        if (sortBy === col.key) sortDir = sortDir === 'desc' ? 'asc' : 'desc';
        else { sortBy = col.key; sortDir = col.key === 'pair' ? 'asc' : 'desc'; }
        page = 1;
        updateSortHeaders();
        draw();
      };
      sortHeaders.set(col.key, { btn, ind, th });
      th.appendChild(btn);
    } else {
      th.textContent = col.label;
    }
    headRow.appendChild(th);
  }
  thead.appendChild(headRow);
  table.appendChild(thead);

  const body = el('tbody');
  table.appendChild(body);
  box.appendChild(table);
  host.appendChild(box);

  const status = el('p', 't-empty', 'Loading markets…');
  host.appendChild(status);

  // Pagination footer (for >50 rows)
  const pager = el('div', 't-pager');
  pager.hidden = true;
  const pagerInfo = el('span', 't-pager-info');
  const pagerBtns = el('div', 't-pager-btns');
  const prevBtn = el('button', 't-btn', '← Prev'); prevBtn.type = 'button';
  const pageLabel = el('span', 't-pager-num');
  const nextBtn = el('button', 't-btn', 'Next →'); nextBtn.type = 'button';
  prevBtn.onclick = () => { if (page > 1) { page -= 1; draw(); } };
  nextBtn.onclick = () => { page += 1; draw(); };
  pagerBtns.appendChild(prevBtn);
  pagerBtns.appendChild(pageLabel);
  pagerBtns.appendChild(nextBtn);
  pager.appendChild(pagerInfo);
  pager.appendChild(pagerBtns);
  host.appendChild(pager);

  function updateSortHeaders() {
    for (const [k, { ind, th }] of sortHeaders.entries()) {
      const active = sortBy === k;
      th.setAttribute('aria-sort', active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none');
      ind.textContent = active ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '';
    }
  }
  updateSortHeaders();

  const pick = opts.onPick || ((r) => go('market.html?pair=' + encodeURIComponent(pairParam(r.base, r.quote))));

  q.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      search = q.value;
      page = 1;
      draw();
    }, DEBOUNCE_MS);
  });

  function renderChips() {
    const chips = quoteChipsOf(tickers, tk, assetMeta, refPrice);
    if (!userPickedQuote) {
      quoteFilter = compact ? ANY : defaultQuoteOf(tickers, tk, assetMeta, refPrice);
    }
    chipRow.textContent = '';
    for (const ch of chips) {
      const b = el('button', 't-chip');
      b.type = 'button';
      b.setAttribute('role', 'tab');
      const active = quoteFilter === ch.id;
      b.setAttribute('aria-selected', String(active));
      b.classList.toggle('on', active);
      b.appendChild(document.createTextNode(ch.label));
      if (!compact && ch.activeCount > 0 && ch.id !== ANY) {
        b.appendChild(el('span', 't-chip-n', String(ch.activeCount)));
      }
      b.onclick = () => {
        quoteFilter = ch.id;
        userPickedQuote = true;
        page = 1;
        renderChips();
        draw();
      };
      chipRow.appendChild(b);
    }
  }

  // Keyed row pool for in-place DOM updates on 15s polls (preserves hover, focus, scroll).
  const rowPool = new Map();

  function createRowEntry(r) {
    const tr = el('tr');
    const refs = { tr, row: r };
    const key = canonicalPairKey(r.base, r.quote, tk);
    tr.dataset.market = key;

    if (!compact) {
      const tdStar = el('td', 'star-col');
      const s = el('button', 'star', '★');
      s.type = 'button';
      s.title = 'Favourite';
      s.setAttribute('aria-label', 'Toggle favourite ' + tk(r.base) + '/' + tk(r.quote));
      s.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (favs.has(key)) favs.delete(key);
        else { favs.delete(r.quote + '/' + r.base); favs.add(key); }
        saveFavourites(favs);
        s.setAttribute('aria-pressed', String(favs.has(key)));
        if (only === 'fav') draw();
      };
      tdStar.appendChild(s);
      tr.appendChild(tdStar);
      refs.star = s;
    }

    // Market cell with semantic <a href> link
    const tdName = el('td', 'nm');
    const href = 'market.html?pair=' + encodeURIComponent(pairParam(r.base, r.quote));
    const link = el('a', 't-row-link');
    link.href = href;
    link.onclick = (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      if (opts.onPick) { e.preventDefault(); pick(refs.row); }
    };
    const pairLine = el('div', 't-pair-line');
    const baseSpan = el('span', 't-base');
    const slashSpan = el('span', 't-slash', '/');
    const quoteSpan = el('span', 't-quote');
    const badgeSlot = el('span', 't-badge-slot');
    pairLine.appendChild(baseSpan);
    pairLine.appendChild(slashSpan);
    pairLine.appendChild(quoteSpan);
    pairLine.appendChild(badgeSlot);
    link.appendChild(pairLine);
    let subLine = null, subName = null, subDom = null;
    if (!compact) {
      subLine = el('div', 't-pair-sub');
      subName = el('span', 't-sub-name');
      subDom = el('span', 't-sub-dom');
      subLine.appendChild(subName);
      subLine.appendChild(subDom);
      link.appendChild(subLine);
    }
    tdName.appendChild(link);
    tr.appendChild(tdName);
    refs.link = link;
    refs.baseSpan = baseSpan;
    refs.quoteSpan = quoteSpan;
    refs.badgeSlot = badgeSlot;
    refs.subLine = subLine;
    refs.subName = subName;
    refs.subDom = subDom;

    // Last Price + $USD sub-value
    const tdLast = el('td', 'r');
    const lastMain = el('div', 't-last-main');
    const lastUsd = el('div', 't-last-usd');
    tdLast.appendChild(lastMain);
    if (!compact) tdLast.appendChild(lastUsd);
    tr.appendChild(tdLast);
    refs.tdLast = tdLast;
    refs.lastMain = lastMain;
    refs.lastUsd = lastUsd;

    // 24h %
    const tdCh = el('td', 'r');
    const chSpan = el('span');
    tdCh.appendChild(chSpan);
    tr.appendChild(tdCh);
    refs.chSpan = chSpan;

    if (!compact) {
      const tdSpread = el('td', 'r wide faint');
      tr.appendChild(tdSpread);
      refs.tdSpread = tdSpread;

      const tdHL = el('td', 'r wide faint');
      tr.appendChild(tdHL);
      refs.tdHL = tdHL;
    }

    // Volume
    const tdVol = el('td', 'r');
    tr.appendChild(tdVol);
    refs.tdVol = tdVol;

    if (!compact) {
      const tdSpark = el('td', 'r wide spark-col');
      tr.appendChild(tdSpark);
      refs.tdSpark = tdSpark;
    }

    tr.onclick = (e) => {
      if (e.target.closest('button, a')) return;
      pick(refs.row);
    };

    return refs;
  }

  function updateRowEntry(refs, r, cur) {
    refs.row = r;
    const key = canonicalPairKey(r.base, r.quote, tk);
    const isCurrent = cur && ((cur.base === r.base && cur.quote === r.quote) || (cur.base === r.quote && cur.quote === r.base));
    refs.tr.classList.toggle('cur', !!isCurrent);
    refs.tr.classList.toggle('dim-row', !r.active || !r.verified);
    refs.tr.dataset.pair = pairParam(r.base, r.quote);

    if (refs.star) {
      const isFav = favs.has(key) || favs.has(r.quote + '/' + r.base);
      refs.star.setAttribute('aria-pressed', String(isFav));
    }

    const href = 'market.html?pair=' + encodeURIComponent(pairParam(r.base, r.quote));
    if (refs.link.getAttribute('href') !== href) refs.link.href = href;

    refs.baseSpan.textContent = tk(r.base);
    refs.quoteSpan.textContent = tk(r.quote);

    const badgeKey = (r.verified ? '1' : '0') + (r.supervised ? '1' : '0') + (r.baseDomain || '');
    if (refs.badgeKey !== badgeKey) {
      refs.badgeKey = badgeKey;
      refs.badgeSlot.textContent = '';
      refs.badgeSlot.appendChild(buildAssetBadges(r.base, r.quote, { compact }));
    }
    if (refs.subLine) {
      refs.subName.textContent = r.baseName || '';
      refs.subDom.textContent = (r.baseDomain && r.verified) ? (r.baseName ? ' · ' + r.baseDomain : r.baseDomain) : '';
    }

    // Last price
    if (r.last != null) {
      refs.lastMain.textContent = fmtPrice(r.last);
      refs.lastMain.className = 't-last-main';
      refs.tdLast.title = '';
    } else {
      refs.lastMain.textContent = '—';
      refs.lastMain.className = 't-last-main faint';
      refs.tdLast.title = W.noTrades;
    }
    if (!compact) {
      const qtUp = tk(r.quote).toUpperCase();
      const isUsdQuote = qtUp === 'USDX' || qtUp === 'USDC' || qtUp === 'USDC.E' || qtUp === 'USDT' || qtUp === 'USD';
      if (r.last != null && !isUsdQuote && r.lastUsd != null) {
        refs.lastUsd.textContent = fmtUsdCompact(r.lastUsd);
        refs.lastUsd.hidden = false;
      } else {
        refs.lastUsd.textContent = '';
        refs.lastUsd.hidden = true;
      }
    }

    // 24h %
    refs.chSpan.textContent = fmtChangeText(r.change);
    refs.chSpan.className = r.change == null ? 'faint' : (r.change >= 0 ? 't-chg up' : 't-chg down');

    if (!compact) {
      refs.tdSpread.textContent = r.spreadPct != null ? r.spreadPct.toFixed(2) + '%' : '—';
      refs.tdHL.textContent = r.high && r.low ? fmtPrice(r.high) + ' / ' + fmtPrice(r.low) : '—';
    }

    // 24h Volume (drop cents on >= $100)
    const v = r.volume;
    if (v == null || v <= 0) {
      refs.tdVol.textContent = '—';
      refs.tdVol.classList.add('faint');
    } else {
      refs.tdVol.classList.remove('faint');
      if (compact) refs.tdVol.textContent = v >= 1000 ? '$' + (v / 1000).toFixed(1) + 'k' : '$' + fmtUsd(v, 0);
      else refs.tdVol.textContent = '$' + fmtUsd(v, v < 100 ? 2 : 0);
    }

    // 7d sparkline (suppressed on 0-volume / <2 points)
    if (!compact && refs.tdSpark) {
      const sparkKey = r.spark.length >= 2 ? r.spark.map((x) => x.toPrecision(4)).join(',') : '';
      if (refs.sparkKey !== sparkKey) {
        refs.sparkKey = sparkKey;
        refs.tdSpark.textContent = '';
        if (r.spark.length >= 2) refs.tdSpark.appendChild(sparkSvgElement(r.spark, { w: 88, h: 22 }));
        else refs.tdSpark.appendChild(el('span', 'faint', '—'));
      }
    }
  }

  function draw() {
    favs = loadFavourites();
    const heldSet = opts.held ? opts.held() : null;
    const { rows, hiddenCount } = canonicalMarkets(tickers, {
      quote: quoteFilter || ANY,
      search,
      only,
      favs,
      held: heldSet,
      showInactive,
      sortBy,
      sortDir,
      meta: assetMeta,
      refPrice,
      tickerOf: tk,
    });

    if (inactiveToggle) {
      if (hiddenCount > 0 || showInactive) {
        inactiveToggle.hidden = false;
        inactiveToggle.textContent = showInactive
          ? 'Hide inactive & unverified'
          : `Show inactive & unverified (${hiddenCount})`;
      } else {
        inactiveToggle.hidden = true;
      }
    }

    const totalPages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
    if (page > totalPages) page = totalPages;
    const startIdx = compact ? 0 : (page - 1) * PAGE_SIZE;
    const visible = compact ? rows.slice(0, 80) : rows.slice(startIdx, startIdx + PAGE_SIZE);

    const cur = opts.current && opts.current();
    const keepKeys = new Set();

    // Keyed in-place reconciliation
    let prevNode = null;
    for (const r of visible) {
      const key = canonicalPairKey(r.base, r.quote, tk);
      keepKeys.add(key);
      let entry = rowPool.get(key);
      if (!entry) {
        entry = createRowEntry(r);
        rowPool.set(key, entry);
      }
      updateRowEntry(entry, r, cur);
      const expectedNext = prevNode ? prevNode.nextSibling : body.firstChild;
      if (entry.tr !== expectedNext) {
        body.insertBefore(entry.tr, expectedNext);
      }
      prevNode = entry.tr;
    }

    // Remove rows no longer visible in current page/filter
    for (const [k, entry] of rowPool.entries()) {
      if (!keepKeys.has(k)) {
        entry.tr.remove();
        rowPool.delete(k);
      }
    }

    if (!compact && rows.length > PAGE_SIZE) {
      pager.hidden = false;
      const endIdx = Math.min(rows.length, startIdx + PAGE_SIZE);
      pagerInfo.textContent = `Showing ${startIdx + 1}–${endIdx} of ${rows.length} markets`;
      pageLabel.textContent = `${page} / ${totalPages}`;
      prevBtn.disabled = page <= 1;
      nextBtn.disabled = page >= totalPages;
    } else {
      pager.hidden = true;
    }

    status.hidden = visible.length > 0;
    status.textContent = tickers.length ? W.none : 'Loading markets…';
  }

  let stopped = false;
  async function load(fresh = false) {
    try { tickers = await fetchTickers({ fresh }); }
    catch {
      if (!tickers.length) {
        status.hidden = false;
        status.textContent = 'Markets are unreachable right now.';
      }
      return;
    }
    if (stopped) return;
    renderChips();
    draw();
    if (opts.onData) opts.onData(tickers);
  }
  load(false);
  const timer = setInterval(() => load(true), POLL_MS);

  return {
    redraw: draw,
    focusSearch: () => { q.focus(); q.select(); },
    tickers: () => tickers,
    stop: () => { stopped = true; clearInterval(timer); clearTimeout(debounceTimer); },
  };
}
