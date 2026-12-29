// Bitfinex-style grouped Tickers panel (full Markets table & compact terminal sidebar).
// Zero innerHTML; keyed in-place DOM updates on 15s polls; debounced search (120ms);
// quick-filter anchor chips + full `Priced in` asset chooser (`openPicker`).
import { el } from '../shared/app.js';
import {
  assetMeta, priceUsd, fmtAtoms, assetSupervised, supervisionNote,
  formatPairParam, isAssetVerified,
} from '../shared/meta.js';
import { relayGetJSON } from '../shared/book.js';
import { onEndpointsChange } from '../shared/endpoints.js';
import {
  ANY, tickerGroups, anchorsOf, anchorChipsOf, assetPairCounts,
  hiddenInactiveCount, TICKER_WORDS as W,
} from '../shared/tickers.js';
import { sparkSvgElement } from '../shared/chart.js';
import { openPicker, closePicker, pickerOpen, PICKER_WORDS } from '../shared/asset-picker.js';
import { state as wallet } from './store.js';
import { go } from './nav.js';

const POLL_MS = 15_000;
const DEBOUNCE_MS = 120;
const MAX_RENDER_ROWS = 200;
const FAV_KEY = 'seqdex.favourites';

export const tk = (h) => (h === 'BTC' ? 'BTC' : assetMeta(h).ticker);
const refPrice = (h) => priceUsd(h);

// Price formatting: magnitude-appropriate precision, grouped, never scientific notation or false zero.
export function fmtPrice(v) {
  if (v == null || !(v > 0) || !Number.isFinite(v)) return '—';
  if (v >= 1e-4) {
    const d = v >= 1000 ? 2 : v >= 1 ? 4 : Math.min(8, Math.max(2, 5 - Math.floor(Math.log10(v))));
    return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  const d = Math.min(20, Math.max(8, 5 - Math.floor(Math.log10(v))));
  const s = v.toFixed(d).replace(/0+$/, '').replace(/\.$/, '');
  return Number(s) > 0 ? s : '<0.00000001';
}

// Compact sidebar price formatting: fits cleanly alongside quote ticker inside 276px sidebar.
export function fmtCompactPrice(v) {
  if (v == null || !(v > 0) || !Number.isFinite(v)) return '—';
  if (v >= 10000) return v.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (v >= 1000) return v.toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  if (v >= 1) return v.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 3 });
  if (v >= 1e-4) {
    const d = Math.min(7, Math.max(3, 4 - Math.floor(Math.log10(v))));
    return v.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  const d = Math.min(20, Math.max(8, 2 - Math.floor(Math.log10(v))));
  const s = v.toFixed(d).replace(/0+$/, '').replace(/\.$/, '');
  return Number(s) > 0 ? s : '<0.00000001';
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

const fmtChangeText = (c, compact = false) => {
  if (c == null) return '—';
  const d = compact && Math.abs(c) >= 10 ? 1 : (compact ? 1 : 2);
  return (c >= 0 ? '+' : '') + c.toFixed(d) + '%';
};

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
    const u = el('span', 't-badge unv', compact ? 'Unv' : 'Unverified');
    u.title = 'Unverified registry asset: confirm the asset ID before trading';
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

// Badges for one asset inside a grouped Tickers row or asset picker.
function buildSingleAssetBadges(hex, { compact = false, showVerified = false } = {}) {
  const wrap = el('span', 't-badges');
  const m = assetMeta(hex);
  const ver = isAssetVerified(hex);

  if (ver && showVerified && !compact && m.domain) {
    const v = el('span', 't-badge ver', '✓');
    v.title = 'Verified asset · ' + m.domain;
    wrap.appendChild(v);
  } else if (!ver) {
    const u = el('span', 't-badge unv', compact ? 'Unv' : 'Unverified');
    u.title = 'Unverified registry asset: confirm the asset ID before trading';
    wrap.appendChild(u);
  }

  if (assetSupervised(hex)) {
    const s = el('span', 't-badge sup', compact ? 'Sup' : 'Supervised');
    s.title = supervisionNote(hex);
    wrap.appendChild(s);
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
  return favs.has(base + '/' + quote);
}
export function toggleFavouritePair(base, quote) {
  const favs = loadFavourites();
  const key = base + '/' + quote;
  if (favs.has(key)) favs.delete(key);
  else favs.add(key);
  saveFavourites(favs);
  return favs.has(key);
}

let cachedTickers = null;
let cachedAt = 0;
onEndpointsChange(() => { cachedTickers = null; cachedAt = 0; });
export async function fetchTickers({ fresh = false } = {}) {
  if (!fresh && cachedTickers && Date.now() - cachedAt < 5000) return cachedTickers;
  const list = ((await relayGetJSON('chain', '/v1/tickers')) || {}).tickers || [];
  cachedTickers = list;
  cachedAt = Date.now();
  return list;
}

// Group-aware page slicing: keeps normal asset groups intact while guaranteeing
// no page ever exceeds `maxRows` (even if a single asset has >maxRows counterparties).
export function paginateGroups(groups, maxRows = MAX_RENDER_ROWS) {
  const pages = [];
  let cur = [];
  let curRows = 0;
  for (const g of groups) {
    if (g.rows.length > maxRows) {
      let off = 0;
      while (off < g.rows.length) {
        if (curRows >= maxRows) {
          pages.push(cur);
          cur = [];
          curRows = 0;
        }
        const take = Math.min(maxRows - curRows, g.rows.length - off);
        cur.push({ ...g, rows: g.rows.slice(off, off + take) });
        curRows += take;
        off += take;
      }
      continue;
    }
    if (cur.length && curRows + g.rows.length > maxRows) {
      pages.push(cur);
      cur = [];
      curRows = 0;
    }
    cur.push(g);
    curRows += g.rows.length;
  }
  if (cur.length) pages.push(cur);
  return pages;
}

export function mountTickers(host, opts = {}) {
  const compact = !!opts.compact;
  const fetchFn = opts.fetchTickers || fetchTickers;
  let tickers = [];
  let anchor = ANY;
  let search = '';
  let only = null;
  let showInactive = false;
  let sortBy = 'volume';
  let sortDir = 'desc';
  let page = 1;
  let favs = loadFavourites();
  let debounceTimer = null;

  host.textContent = '';

  // Controls toolbar: quick-filter anchor chips + `Priced in` asset picker + search + filters
  const ctl = el('div', 't-ctl' + (compact ? ' compact' : ''));

  const chipRow = el('div', 't-chips');
  chipRow.setAttribute('role', 'tablist');
  chipRow.setAttribute('aria-label', 'Filter by asset');

  const anchorWrap = el('div', 't-anchor-wrap');
  const anchorId = 'tkAnchor' + (compact ? 'S' : 'M');
  if (!compact) {
    const lab = el('label', 't-k', W.anchor);
    lab.htmlFor = anchorId;
    anchorWrap.appendChild(lab);
  }
  const sel = el('button', 't-anchor');
  sel.type = 'button';
  sel.id = anchorId;
  sel.dataset.value = ANY;
  sel.title = W.anchor;
  sel.setAttribute('aria-haspopup', 'listbox');
  sel.setAttribute('aria-expanded', 'false');
  const selName = el('span', null, W.any);
  sel.appendChild(selName);
  sel.appendChild(el('span', 'caret', '▾'));
  anchorWrap.appendChild(sel);

  const qWrap = el('div', 't-search-wrap');
  const q = el('input');
  q.type = 'search';
  q.placeholder = compact ? 'Search pair or asset…' : W.search;
  q.setAttribute('aria-label', W.search);
  q.autocomplete = 'off';
  qWrap.appendChild(q);

  const filterBar = el('div', 't-tabs sm');
  const favBtn = el('button', null, compact ? '★' : '★ Favourites');
  favBtn.type = 'button'; favBtn.dataset.k = 'fav'; favBtn.title = 'Favourites';
  favBtn.setAttribute('aria-pressed', 'false');
  filterBar.appendChild(favBtn);

  if (!compact) {
    const heldBtn = el('button', null, 'You hold');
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

  const inactiveToggle = el('button', 't-inact-toggle' + (compact ? ' compact' : ''), '');
  inactiveToggle.type = 'button';
  inactiveToggle.setAttribute('aria-pressed', 'false');
  inactiveToggle.hidden = true;
  inactiveToggle.onclick = () => {
    showInactive = !showInactive;
    page = 1;
    inactiveToggle.setAttribute('aria-pressed', String(showInactive));
    syncAnchorValidity();
    renderChips();
    draw();
  };

  if (compact) {
    const topRow = el('div', 't-ctl-top');
    topRow.appendChild(qWrap);
    topRow.appendChild(anchorWrap);
    ctl.appendChild(topRow);
    const subRow = el('div', 't-ctl-sub');
    subRow.appendChild(chipRow);
    subRow.appendChild(filterBar);
    subRow.appendChild(inactiveToggle);
    ctl.appendChild(subRow);
  } else {
    const leftCtl = el('div', 't-ctl-l');
    leftCtl.appendChild(chipRow);
    leftCtl.appendChild(anchorWrap);
    ctl.appendChild(leftCtl);

    const rightCtl = el('div', 't-ctl-r');
    rightCtl.appendChild(qWrap);
    rightCtl.appendChild(filterBar);
    rightCtl.appendChild(inactiveToggle);
    ctl.appendChild(rightCtl);
  }

  host.appendChild(ctl);

  // Table with sortable columns (Bitfinex layout: NAME | LAST | 24H | VOL USD)
  const box = el('div', 't-tkbox');
  const table = el('table', 't-tkr');
  const thead = el('thead');
  const headRow = el('tr');

  const columns = compact
    ? [
        { key: 'pair', label: 'Name', cls: 'c-nm' },
        { key: 'last', label: W.last, cls: 'r c-last' },
        { key: 'change', label: W.change, cls: 'r c-chg' },
        { key: 'volume', label: 'Vol', cls: 'r c-vol' },
      ]
    : [
        { key: null, label: '', cls: 'star-col' },
        { key: 'pair', label: 'Name', cls: '' },
        { key: 'last', label: W.last, cls: 'r' },
        { key: 'change', label: '24h %', cls: 'r' },
        { key: 'spread', label: W.spread, cls: 'r wide' },
        { key: null, label: '24h High / Low', cls: 'r wide' },
        { key: 'volume', label: W.volume, cls: 'r' },
        { key: null, label: '7d', cls: 'r wide spark-col' },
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

  // Group-aware pagination / truncation footer (only shown if >200 rows)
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
  if (!compact) pager.appendChild(pagerBtns);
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

  function setAnchor(h) {
    anchor = h || ANY;
    page = 1;
    sel.dataset.value = anchor;
    selName.textContent = anchor === ANY ? W.any : tk(anchor);
    renderChips();
  }

  sel.addEventListener('click', () => {
    const prec = (h) => (h === 'BTC' ? 8 : (assetMeta(h).precision ?? 8));
    const counts = assetPairCounts(tickers, assetMeta, refPrice, tk);
    const items = anchorsOf(tickers, tk, { onlyActive: !showInactive, meta: assetMeta, refPrice }).map((h) => {
      if (h === ANY) {
        return { hex: ANY, ticker: W.any, name: 'All markets grouped by asset', pin: true, cur: anchor === ANY };
      }
      let atoms = 0n;
      try { atoms = BigInt((wallet.held && wallet.held[h]) || 0); } catch {}
      const v = priceUsd(h) > 0 && atoms > 0n
        ? '$' + fmtUsd(Number(atoms) / 10 ** prec(h) * priceUsd(h), 2)
        : '';
      const cnt = counts.get(h);
      const pairCount = cnt ? (showInactive ? cnt.count : cnt.activeCount) : 0;
      const m = assetMeta(h);
      return {
        hex: h,
        ticker: tk(h),
        name: h === 'BTC' ? 'Bitcoin' : (m.name || ''),
        split: pairCount ? `${pairCount} ${pairCount === 1 ? 'market' : 'markets'}` : '',
        held: atoms > 0n,
        tradable: true,
        cur: anchor === h,
        bal: atoms > 0n ? { b: fmtAtoms(atoms, prec(h)), r: v } : null,
      };
    });
    openPicker(sel, items, (h) => { setAnchor(h); draw(); }, {
      hint: PICKER_WORDS.hintSearch,
      badge: (hex) => {
        if (hex === ANY) return null;
        const b = buildSingleAssetBadges(hex, { compact: true });
        return b.childNodes.length ? b : null;
      },
    });
  });

  const onPickerKeyDown = (e) => {
    if (e.key === 'Escape' && pickerOpen() && sel.getAttribute('aria-expanded') === 'true') {
      e.preventDefault();
      e.stopPropagation();
      closePicker();
      sel.focus();
    }
  };
  document.addEventListener('keydown', onPickerKeyDown);

  q.addEventListener('input', () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      search = q.value;
      page = 1;
      draw();
    }, DEBOUNCE_MS);
  });

  // Keyed in-place chip reconciliation so keyboard focus survives 15s polls and clicks.
  const chipPool = new Map();

  function renderChips() {
    const chips = anchorChipsOf(tickers, tk, assetMeta, refPrice, { onlyActive: !showInactive });
    const chipIds = new Set(chips.map((c) => c.id));
    sel.classList.toggle('on', anchor !== ANY && !chipIds.has(anchor));
    const focused = typeof document !== 'undefined' && chipRow.contains(document.activeElement) ? document.activeElement : null;

    let prevChip = null;
    for (const ch of chips) {
      let entry = chipPool.get(ch.id);
      if (!entry) {
        const b = el('button', 't-chip');
        b.type = 'button';
        b.setAttribute('role', 'tab');
        const lbl = el('span', 't-chip-lbl', ch.label);
        const cnt = el('span', 't-chip-n', '');
        b.appendChild(lbl);
        if (!compact) b.appendChild(cnt);
        b.onclick = () => {
          setAnchor(ch.id);
          draw();
        };
        entry = { btn: b, lbl, cnt };
        chipPool.set(ch.id, entry);
      }
      const active = anchor === ch.id;
      entry.btn.setAttribute('aria-selected', String(active));
      entry.btn.classList.toggle('on', active);
      if (entry.lbl.textContent !== ch.label) entry.lbl.textContent = ch.label;
      if (!compact) {
        const shownCount = showInactive ? ch.count : ch.activeCount;
        entry.cnt.hidden = !(shownCount > 0);
        entry.cnt.textContent = shownCount > 0 ? String(shownCount) : '';
      }
      const expectedNext = prevChip ? prevChip.nextSibling : chipRow.firstChild;
      if (entry.btn !== expectedNext) {
        chipRow.insertBefore(entry.btn, expectedNext);
      }
      prevChip = entry.btn;
    }

    for (const [id, entry] of chipPool.entries()) {
      if (!chipIds.has(id)) {
        entry.btn.remove();
        chipPool.delete(id);
      }
    }
    if (focused && focused.isConnected && document.activeElement !== focused) {
      focused.focus({ preventScroll: true });
    }
  }

  // Keep chosen anchor valid against the currently visible anchor set.
  function syncAnchorValidity() {
    const valid = anchorsOf(tickers, tk, { onlyActive: !showInactive, meta: assetMeta, refPrice });
    if (anchor !== ANY && !valid.includes(anchor)) {
      anchor = ANY;
      sel.dataset.value = ANY;
      selName.textContent = W.any;
    }
  }

  // Keyed row pool (directional `base/quote`) for in-place DOM updates on 15s polls.
  const rowPool = new Map();

  function createRowEntry(r) {
    const tr = el('tr');
    const key = r.base + '/' + r.quote;
    const refs = { tr, row: r, key };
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
        else favs.add(key);
        saveFavourites(favs);
        s.setAttribute('aria-pressed', String(favs.has(key)));
        if (only === 'fav') draw();
      };
      tdStar.appendChild(s);
      tr.appendChild(tdStar);
      refs.star = s;
    }

    // Name cell (populated on first row of each asset group; blank on continuation rows)
    const tdName = el('td', 'nm');
    const nameLink = el('a', 't-row-link');
    nameLink.onclick = (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      if (opts.onPick) { e.preventDefault(); pick(refs.row); }
    };
    const nameLine = el('div', 't-pair-line');
    const baseSpan = el('span', 't-base');
    const baseBadgeSlot = el('span', 't-badge-slot');
    nameLine.appendChild(baseSpan);
    if (!compact) nameLine.appendChild(baseBadgeSlot);
    nameLink.appendChild(nameLine);
    if (compact) {
      baseBadgeSlot.className = 't-badge-slot t-badge-stack';
      nameLink.appendChild(baseBadgeSlot);
    }

    let subLine = null, subName = null, subDom = null;
    if (!compact) {
      subLine = el('div', 't-pair-sub');
      subName = el('span', 't-sub-name');
      subDom = el('span', 't-sub-dom');
      subLine.appendChild(subName);
      subLine.appendChild(subDom);
      nameLink.appendChild(subLine);
    }
    tdName.appendChild(nameLink);
    tr.appendChild(tdName);
    refs.tdName = tdName;
    refs.nameLink = nameLink;
    refs.baseSpan = baseSpan;
    refs.baseBadgeSlot = baseBadgeSlot;
    refs.subLine = subLine;
    refs.subName = subName;
    refs.subDom = subDom;

    // Last cell: `<price> <QUOTE>` (wrapped in semantic <a> link so every row is a real link)
    const tdLast = el('td', 'r');
    const lastLink = el('a', 't-row-link t-last-link');
    lastLink.onclick = (e) => {
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
      if (opts.onPick) { e.preventDefault(); pick(refs.row); }
    };
    const lastTop = el('div', 't-last-top');
    const lastMain = el('span', 't-last-main');
    const quoteSpan = el('span', 'qt');
    const quoteBadgeSlot = el('span', 't-qt-badges');
    lastTop.appendChild(lastMain);
    lastTop.appendChild(quoteSpan);
    lastTop.appendChild(quoteBadgeSlot);
    lastLink.appendChild(lastTop);

    const lastUsd = el('div', 't-last-usd');
    if (!compact) lastLink.appendChild(lastUsd);
    tdLast.appendChild(lastLink);
    tr.appendChild(tdLast);
    refs.tdLast = tdLast;
    refs.lastLink = lastLink;
    refs.lastMain = lastMain;
    refs.quoteSpan = quoteSpan;
    refs.quoteBadgeSlot = quoteBadgeSlot;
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

    // Volume USD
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

  function updateRowEntry(refs, r, cur, isFirst) {
    refs.row = r;
    const isCurrent = cur && cur.base === r.base && cur.quote === r.quote;
    refs.tr.classList.toggle('first', isFirst);
    refs.tr.classList.toggle('cont', !isFirst);
    refs.tr.classList.toggle('cur', !!isCurrent);
    refs.tr.classList.toggle('dim-row', !r.active);
    refs.tr.dataset.pair = pairParam(r.base, r.quote);

    if (refs.star) {
      refs.star.setAttribute('aria-pressed', String(favs.has(refs.key)));
    }

    const baseTk = tk(r.base);
    const quoteTk = tk(r.quote);
    const href = 'market.html?pair=' + encodeURIComponent(pairParam(r.base, r.quote));
    const ariaPair = `${baseTk} / ${quoteTk}`;
    if (refs.nameLink.getAttribute('href') !== href) refs.nameLink.href = href;
    if (refs.lastLink.getAttribute('href') !== href) refs.lastLink.href = href;
    refs.nameLink.setAttribute('aria-label', ariaPair);
    refs.lastLink.setAttribute('aria-label', ariaPair);

    // Name column: shown on first row of asset group, blank on continuation rows
    refs.nameLink.hidden = !isFirst;
    if (isFirst) {
      refs.baseSpan.textContent = baseTk;
      const baseBadgeKey = (r.baseVerified ? '1' : '0') + (r.baseSupervised ? '1' : '0') + (r.baseDomain || '');
      if (refs.baseBadgeKey !== baseBadgeKey) {
        refs.baseBadgeKey = baseBadgeKey;
        refs.baseBadgeSlot.textContent = '';
        const bWrap = buildSingleAssetBadges(r.base, { compact, showVerified: !compact });
        if (bWrap.childNodes.length) refs.baseBadgeSlot.appendChild(bWrap);
        refs.baseBadgeSlot.hidden = !bWrap.childNodes.length;
      }
      if (refs.subLine) {
        refs.subName.textContent = r.baseName || '';
        refs.subDom.textContent = (r.baseDomain && r.baseVerified) ? (r.baseName ? ' · ' + r.baseDomain : r.baseDomain) : '';
      }
    }

    // Last price + Quote ticker (+ quote badge if quote is unverified or supervised)
    if (r.last != null) {
      refs.lastMain.textContent = compact ? fmtCompactPrice(r.last) : fmtPrice(r.last);
      refs.lastMain.className = 't-last-main';
      refs.tdLast.title = compact ? `${fmtPrice(r.last)} ${quoteTk}` : '';
    } else {
      refs.lastMain.textContent = '—';
      refs.lastMain.className = 't-last-main faint';
      refs.tdLast.title = W.noTrades;
    }
    refs.quoteSpan.textContent = quoteTk;

    const qtBadgeKey = (r.quoteVerified ? '1' : '0') + (r.quoteSupervised ? '1' : '0') + (compact ? 'c' : 'f');
    if (refs.qtBadgeKey !== qtBadgeKey) {
      refs.qtBadgeKey = qtBadgeKey;
      refs.quoteBadgeSlot.textContent = '';
      if (!r.quoteVerified || r.quoteSupervised) {
        if (compact) {
          const wrap = el('span', 't-badges');
          const b = el('span', 't-badge ' + (!r.quoteVerified ? 'unv' : 'sup'), !r.quoteVerified ? '!' : 'S');
          const parts = [];
          if (!r.quoteVerified) parts.push('Unverified registry asset: confirm the asset ID before trading');
          if (r.quoteSupervised) parts.push(supervisionNote(r.quote));
          b.title = parts.join(' · ');
          wrap.appendChild(b);
          refs.quoteBadgeSlot.appendChild(wrap);
        } else {
          refs.quoteBadgeSlot.appendChild(buildSingleAssetBadges(r.quote, { compact: true, showVerified: false }));
        }
      }
    }

    if (!compact) {
      const qtUp = quoteTk.toUpperCase();
      const isUsdQuote = qtUp === 'USDX' || qtUp === 'USDC' || qtUp === 'USDC.E' || qtUp === 'USDT' || qtUp === 'USD';
      if (r.last != null && !isUsdQuote && r.lastUsd != null && anchor !== ANY) {
        refs.lastUsd.textContent = fmtUsdCompact(r.lastUsd);
        refs.lastUsd.hidden = false;
      } else {
        refs.lastUsd.textContent = '';
        refs.lastUsd.hidden = true;
      }
    }

    // 24h %
    refs.chSpan.textContent = fmtChangeText(r.change, compact);
    refs.chSpan.className = r.change == null ? 'faint' : (r.change >= 0 ? 't-chg up' : 't-chg down');

    if (!compact) {
      refs.tdSpread.textContent = r.spreadPct != null ? r.spreadPct.toFixed(2) + '%' : '—';
      refs.tdHL.textContent = r.high && r.low ? fmtPrice(r.high) + ' / ' + fmtPrice(r.low) : '—';
    }

    // 24h Volume USD
    const v = r.volume;
    if (v == null || v <= 0) {
      refs.tdVol.textContent = '—';
      refs.tdVol.classList.add('faint');
    } else {
      refs.tdVol.classList.remove('faint');
      if (compact) {
        refs.tdVol.textContent = v >= 1_000_000
          ? '$' + (v / 1_000_000).toFixed(1) + 'M'
          : v >= 1000 ? '$' + (v / 1000).toFixed(v >= 10000 ? 0 : 1) + 'k' : '$' + fmtUsd(v, 0);
      } else {
        refs.tdVol.textContent = '$' + fmtUsd(v, v < 100 ? 2 : 0);
      }
    }

    // 7d sparkline (zero innerHTML via sparkSvgElement)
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
    const groups = tickerGroups(tickers, {
      anchor,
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

    const hiddenCount = showInactive
      ? 0
      : hiddenInactiveCount(tickers, { anchor, search, only, held: heldSet, meta: assetMeta, refPrice, tickerOf: tk });

    if (hiddenCount > 0 || showInactive) {
      inactiveToggle.hidden = false;
      inactiveToggle.textContent = showInactive
        ? (compact ? 'Hide' : 'Hide inactive')
        : (compact ? `+${hiddenCount}` : `Show inactive (${hiddenCount})`);
      inactiveToggle.title = showInactive ? 'Hide zero-activity markets' : `Show ${hiddenCount} inactive market${hiddenCount === 1 ? '' : 's'}`;
    } else {
      inactiveToggle.hidden = true;
    }

    const totalRows = groups.reduce((s, g) => s + g.rows.length, 0);
    const pages = paginateGroups(groups, MAX_RENDER_ROWS);
    const totalPages = Math.max(1, pages.length);
    if (page > totalPages) page = totalPages;
    const visibleGroups = compact ? (pages[0] || []) : (pages[page - 1] || []);

    const cur = opts.current && opts.current();
    const keepKeys = new Set();
    const focused = typeof document !== 'undefined' && body.contains(document.activeElement) ? document.activeElement : null;
    let focusedEntry = null;
    if (focused) {
      for (const entry of rowPool.values()) {
        if (entry.nameLink === focused) { focusedEntry = entry; break; }
      }
    }

    // Keyed in-place reconciliation preserving hover, focus, and scroll position
    let prevNode = null;
    for (const g of visibleGroups) {
      for (let i = 0; i < g.rows.length; i++) {
        const r = g.rows[i];
        const key = r.base + '/' + r.quote;
        keepKeys.add(key);
        let entry = rowPool.get(key);
        if (!entry) {
          entry = createRowEntry(r);
          rowPool.set(key, entry);
        }
        updateRowEntry(entry, r, cur, i === 0);
        const expectedNext = prevNode ? prevNode.nextSibling : body.firstChild;
        if (entry.tr !== expectedNext) {
          body.insertBefore(entry.tr, expectedNext);
        }
        prevNode = entry.tr;
      }
    }

    for (const [k, entry] of rowPool.entries()) {
      if (!keepKeys.has(k)) {
        entry.tr.remove();
        rowPool.delete(k);
      }
    }
    if (focused && focused.isConnected) {
      if (focused.hidden && focusedEntry && focusedEntry.lastLink && focusedEntry.lastLink.isConnected) {
        focusedEntry.lastLink.focus({ preventScroll: true });
      } else if (document.activeElement !== focused) {
        focused.focus({ preventScroll: true });
      }
    }

    if (totalPages > 1) {
      pager.hidden = false;
      if (compact) {
        pagerInfo.textContent = `Showing top ${keepKeys.size} of ${totalRows} rows · search to narrow`;
      } else {
        pagerInfo.textContent = `Page ${page} of ${totalPages} (${totalRows} rows)`;
        pageLabel.textContent = `${page} / ${totalPages}`;
        prevBtn.disabled = page <= 1;
        nextBtn.disabled = page >= totalPages;
      }
    } else {
      pager.hidden = true;
    }

    status.hidden = keepKeys.size > 0;
    if (!tickers.length) status.textContent = 'Loading markets…';
    else if (hiddenCount > 0 && !search.trim() && only !== 'fav') status.textContent = 'All markets are currently inactive.';
    else status.textContent = W.none;
  }

  let stopped = false;
  async function load(fresh = false) {
    try { tickers = await fetchFn({ fresh }); }
    catch {
      if (!tickers.length) {
        status.hidden = false;
        status.textContent = 'Markets are unreachable right now.';
      }
      return;
    }
    if (stopped) return;
    syncAnchorValidity();
    renderChips();
    draw();
    if (opts.onData) opts.onData(tickers);
  }
  load(false);
  const timer = opts.pollMs === 0 ? null : setInterval(() => load(true), opts.pollMs || POLL_MS);
  const unsubEndpoints = onEndpointsChange(() => load(true));

  return {
    redraw: draw,
    reload: () => load(true),
    focusSearch: () => { q.focus(); q.select(); },
    tickers: () => tickers,
    stop: () => {
      stopped = true;
      if (timer) clearInterval(timer);
      unsubEndpoints();
      clearTimeout(debounceTimer);
      document.removeEventListener('keydown', onPickerKeyDown);
      closePicker();
    },
  };
}
