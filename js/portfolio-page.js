// Portfolio view:
// - Disconnected: single centered Connect Portfolio Hero Card (zero empty skeleton/CSV).
// - Connected: 4 KPI cards (Total Value, Available, In Open Orders, Arriving),
//   Top-5 + Other allocation rollup, Available/In-Orders/Arriving table with
//   "Hide small balances (< $1)" toggle, deepest-liquid-market Trade routing,
//   and Orders/Trades/History blotter with Export CSV. In the developer view, a wallet that
//   keeps prepaid fee credit adds one card of it.
import { $, el, developerView, openConnectModal } from '../shared/app.js';
import { assetMeta, assetByTicker, isAssetVerified, policyHex, usdFor, priceUsd, currentNetwork } from '../shared/meta.js';
import { onEndpointsChange } from '../shared/endpoints.js';
import * as P from '../shared/provider.js';
import { deepestMarketFor } from '../shared/tickers.js';
import { fetchTickers, fmtPrice, fmtUsd, fmtMagnitude, tk, pairParam, buildAssetBadges } from './tickers-panel.js';
import { drawOrders, units, lockedInOpenOrders, openOrderCount } from './orders-view.js';
import { state, subscribe, refresh } from './store.js';

const ALLOC_COLORS = ['#f7931a', '#8fb8ff', '#3ddc84', '#a78bfa', '#2dd4bf', '#7a8290'];
const pressOne = (box, btn) => { for (const b of box.querySelectorAll('button')) b.setAttribute('aria-pressed', b === btn ? 'true' : 'false'); };
const prec = (h) => (h === 'BTC' ? 8 : (assetMeta(h).precision ?? 8));

// Pure Top-5 + Other allocation rollup helper (exported for unit tests).
export function allocationSlices(rows, total) {
  if (!(total > 0)) return [];
  const valued = rows.filter((r) => r.value > 0).sort((a, b) => b.value - a.value);
  if (valued.length <= 5) {
    return valued.map((r, i) => ({
      label: r.label,
      value: r.value,
      pct: (r.value / total) * 100,
      color: ALLOC_COLORS[i % ALLOC_COLORS.length],
    }));
  }
  const top5 = valued.slice(0, 5).map((r, i) => ({
    label: r.label,
    value: r.value,
    pct: (r.value / total) * 100,
    color: ALLOC_COLORS[i],
  }));
  const otherVal = valued.slice(5).reduce((s, r) => s + r.value, 0);
  if (otherVal > 0) {
    top5.push({
      label: `Other (${valued.length - 5})`,
      value: otherVal,
      pct: (otherVal / total) * 100,
      color: ALLOC_COLORS[5],
    });
  }
  return top5;
}

// The wallet's answer to `getFeeCreditStatus({ asset })`, read whole or not at all (exported for
// unit tests): the credit that pays fees on trades in `asset`, free and held by swaps under way.
export function parseFeeCredit(j, asset) {
  const atoms = (v) => { if (typeof v !== 'string' || !/^\d{1,32}$/.test(v)) throw new Error('not an amount'); return BigInt(v); };
  if (!j || typeof j.asset !== 'string' || j.asset.toLowerCase() !== asset.toLowerCase()) throw new Error('not the credit asked for');
  if (typeof j.creditAsset !== 'string' || !/^[0-9a-f]{64}$/i.test(j.creditAsset)) throw new Error('not a credit asset');
  return { available: atoms(j.availableAtoms), locked: atoms(j.lockedAtoms) };
}

export function mountPortfolio(root, life) {
  document.title = 'Portfolio · SeqDEX';
  let tab = 'open';
  let hideSmall = false;
  let liveTickers = [];
  let renderedConnected = null;

  fetchTickers().then((list) => {
    if (!life.alive) return;
    liveTickers = list;
    if (P.account()) drawConnected();
  }).catch(() => {});

  function renderDisconnected() {
    root.textContent = '';
    const card = el('section', 't-card t-pf-hero');
    const mark = el('div', 't-pf-hero-mark');
    const img = document.createElement('img');
    img.src = 'shared/sequentia-mark.svg';
    img.alt = '';
    mark.appendChild(img);
    card.appendChild(mark);
    card.appendChild(el('h1', null, 'Your Sequentia Portfolio'));
    card.appendChild(el('p', null, 'Connect your wallet to track balances across available funds, open orders, and incoming settlements.'));

    const ctas = el('div', 't-pf-hero-cta');
    const connectBtn = el('button', 't-btn cm-primary', 'Connect Wallet');
    connectBtn.type = 'button';
    connectBtn.id = 'pfConnectBtn';
    connectBtn.onclick = () => openConnectModal();
    ctas.appendChild(connectBtn);

    const browse = el('a', 't-btn', 'Browse Markets');
    browse.href = 'index.html';
    ctas.appendChild(browse);

    const net = currentNetwork();
    if (net.faucetUrl) {
      const faucet = el('a', 't-btn', 'Faucet ↗');
      faucet.href = net.faucetUrl;
      faucet.target = '_blank';
      faucet.rel = 'noopener';
      ctas.appendChild(faucet);
    }
    card.appendChild(ctas);
    root.appendChild(card);
  }

  function buildConnectedShell() {
    root.textContent = '';

    // 4 KPI Cards
    const kpis = el('div', 't-pf-kpis');
    const mkKpi = (label, id, primary = false) => {
      const c = el('div', 't-card t-kpi' + (primary ? ' primary' : ''));
      c.appendChild(el('span', 't-k', label));
      const v = el('div', 'v', '$0.00'); v.id = id;
      c.appendChild(v);
      kpis.appendChild(c);
    };
    mkKpi('Total Value', 'pfTotal', true);
    mkKpi('Available', 'pfAvail');
    mkKpi('In Open Orders', 'pfLocked');
    mkKpi('Arriving', 'pfArriving');
    root.appendChild(kpis);

    // Allocation rollup card
    const allocCard = el('div', 't-card t-pf-alloc-card'); allocCard.id = 'pfAllocCard';
    allocCard.appendChild(el('span', 't-k', 'Allocation'));
    const allocBar = el('div', 't-alloc'); allocBar.id = 'pfAlloc';
    const allocLeg = el('div', 't-alleg'); allocLeg.id = 'pfLegend';
    allocCard.appendChild(allocBar);
    allocCard.appendChild(allocLeg);
    root.appendChild(allocCard);

    // Assets table card
    const assetsCard = el('div', 't-card'); assetsCard.id = 'pfAssetsCard';
    const aHead = el('div', 't-pf-assets-head');
    aHead.appendChild(el('h2', null, 'Assets'));
    const hideLbl = el('label', 't-opt t-mkt-only');
    const hideChk = el('input'); hideChk.type = 'checkbox'; hideChk.id = 'pfHideSmall'; hideChk.checked = hideSmall;
    hideChk.onchange = () => { hideSmall = hideChk.checked; drawConnected(); };
    hideLbl.appendChild(hideChk);
    hideLbl.appendChild(document.createTextNode('Hide small balances (< $1)'));
    aHead.appendChild(hideLbl);
    assetsCard.appendChild(aHead);

    const aErr = el('p', 't-empty'); aErr.id = 'pfErr'; aErr.hidden = true;
    assetsCard.appendChild(aErr);

    const aScroll = el('div', 't-scroll');
    const table = el('table', 't-ord'); table.id = 'pfAssets';
    const thead = el('thead');
    const hr = el('tr');
    for (const [label, cls] of [
      ['Asset', ''],
      ['Available', 'r'],
      ['In Orders', 'r wide'],
      ['Arriving', 'r wide'],
      ['Price', 'r wide'],
      ['Value', 'r'],
      ['Share', 'r wide'],
      ['', 'r'],
    ]) hr.appendChild(el('th', cls || null, label));
    thead.appendChild(hr);
    table.appendChild(thead);
    table.appendChild(el('tbody'));
    aScroll.appendChild(table);
    assetsCard.appendChild(aScroll);
    root.appendChild(assetsCard);

    // Orders / Trades / Order history blotter + Export CSV
    const bottom = el('div', 't-card t-bottom');
    const oHead = el('div', 't-head');
    const ordTabs = el('div', 't-tabs'); ordTabs.id = 'ordTabs';
    for (const [k, label, id, on] of [
      ['open', 'Open orders', 'pfTabOpen', true],
      ['trades', 'Trades', 'pfTabTrades', false],
      ['history', 'Order history', 'pfTabHistory', false],
    ]) {
      const b = el('button', null, label); b.type = 'button'; b.dataset.o = k; b.id = id;
      b.setAttribute('aria-pressed', String(on));
      b.onclick = () => { tab = k; pressOne(ordTabs, b); drawTab(); };
      ordTabs.appendChild(b);
    }
    const expBtn = el('button', 't-btn', 'Export CSV'); expBtn.type = 'button'; expBtn.id = 'exportCsv';
    expBtn.onclick = exportTradesCsv;
    oHead.appendChild(ordTabs); oHead.appendChild(el('span', 't-sp')); oHead.appendChild(expBtn);
    bottom.appendChild(oHead);
    const oNote = el('p', 't-empty'); oNote.id = 'ordersNote'; oNote.hidden = true;
    const oBox = el('div', 't-scroll'); oBox.id = 'ordersBox';
    bottom.appendChild(oNote); bottom.appendChild(oBox);
    root.appendChild(bottom);
  }

  function exportTradesCsv() {
    const trades = (state.orders && state.orders.trades) || [];
    if (!trades.length) return;
    const rows = [['time', 'market', 'side', 'base', 'base_amount', 'quote', 'quote_amount', 'status']];
    for (const t of trades) {
      const fills = t.fills && t.fills.length ? t.fills : [{ base: t.base || '0', quote: t.quote || '0', state: t.state }];
      for (const f of fills) {
        rows.push([
          new Date(t.at).toISOString(),
          tk(t.market.base) + '/' + tk(t.market.quote),
          t.side,
          tk(t.market.base),
          units(f.base, t.market.base).replace(/,/g, ''),
          tk(t.market.quote),
          units(f.quote, t.market.quote).replace(/,/g, ''),
          f.state || t.state,
        ]);
      }
    }
    const csv = rows.map((r) => r.map((x) => (/[",\n]/.test(String(x)) ? '"' + String(x).replace(/"/g, '""') + '"' : x)).join(',')).join('\n');
    const a = el('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'seqdex-trades.csv';
    document.body.appendChild(a); a.click(); a.remove();
  }

  function drawTab() {
    if (!$('ordersBox')) return;
    const count = openOrderCount(state.orders, null);
    if ($('pfTabOpen')) $('pfTabOpen').textContent = count > 0 ? `Open orders (${count})` : 'Open orders';
    if ($('exportCsv')) {
      const hasTrades = !!((state.orders && state.orders.trades && state.orders.trades.length));
      $('exportCsv').disabled = !hasTrades;
    }
    drawOrders($('ordersBox'), $('ordersNote'), { tab, market: null, onChange: refresh });
  }

  function drawConnected() {
    if (!$('pfAssets')) return;
    const body = $('pfAssets').querySelector('tbody'); body.textContent = '';
    $('pfAlloc').textContent = ''; $('pfLegend').textContent = '';
    const errEl = $('pfErr');

    if (state.balancesError) {
      errEl.hidden = false;
      errEl.textContent = state.balancesError;
      return;
    }
    errEl.hidden = true;

    const held = state.held || {};
    const arriving = state.arriving || {};
    const locked = lockedInOpenOrders(state.orders);
    const keys = new Set(['BTC', ...Object.keys(held), ...Object.keys(arriving), ...Object.keys(locked)]);

    let availUsd = 0, lockedUsd = 0, arrivingUsd = 0;
    const allRows = [];
    for (const h of keys) {
      const aAtoms = BigInt(held[h] || 0);
      const lAtoms = BigInt(locked[h] || 0);
      const rAtoms = BigInt(arriving[h] || 0);
      const totAtoms = aAtoms + lAtoms + rAtoms;
      if (h !== 'BTC' && totAtoms <= 0n) continue;

      const av = usdFor(h, aAtoms.toString()) || 0;
      const lv = usdFor(h, lAtoms.toString()) || 0;
      const rv = usdFor(h, rAtoms.toString()) || 0;
      availUsd += av;
      lockedUsd += lv;
      arrivingUsd += rv;
      const value = av + lv + rv;
      allRows.push({
        h,
        label: tk(h),
        avail: aAtoms.toString(),
        locked: lAtoms.toString(),
        arriving: rAtoms.toString(),
        value,
        hasPrice: priceUsd(h) != null,
      });
    }

    const totalUsd = availUsd + lockedUsd + arrivingUsd;
    $('pfTotal').textContent = '$' + fmtUsd(totalUsd, 2);
    $('pfAvail').textContent = '$' + fmtUsd(availUsd, 2);
    $('pfLocked').textContent = '$' + fmtUsd(lockedUsd, 2);
    $('pfArriving').textContent = '$' + fmtUsd(arrivingUsd, 2);

    // Top-5 + Other allocation rollup
    const slices = allocationSlices(allRows, totalUsd);
    $('pfAllocCard').hidden = slices.length === 0;
    for (const sl of slices) {
      const seg = el('div');
      seg.style.width = sl.pct + '%';
      seg.style.background = sl.color;
      seg.title = `${sl.label} (${sl.pct.toFixed(1)}%)`;
      $('pfAlloc').appendChild(seg);
      const lg = el('span');
      const sw = el('i'); sw.style.background = sl.color;
      lg.appendChild(sw);
      lg.appendChild(document.createTextNode(`${sl.label} ${sl.pct.toFixed(1)}%`));
      $('pfLegend').appendChild(lg);
    }

    allRows.sort((a, b) => (b.value - a.value) || (a.h === 'BTC' ? -1 : b.h === 'BTC' ? 1 : a.label.localeCompare(b.label)));
    const visibleRows = hideSmall ? allRows.filter((r) => r.value >= 1 || !r.hasPrice) : allRows;

    const usdxFallback = assetByTicker('USDX') || 'BTC';
    for (const r of visibleRows) {
      const tr = el('tr');
      const nameTd = el('td');
      const nameLine = el('div', 't-pair-line');
      nameLine.appendChild(el('span', null, r.label));
      nameLine.appendChild(buildAssetBadges(r.h, null, { compact: true }));
      nameTd.appendChild(nameLine);
      const am = assetMeta(r.h);
      if (am.name) nameTd.appendChild(el('div', 't-pair-sub', am.name));
      tr.appendChild(nameTd);

      tr.appendChild(el('td', 'r num', fmtMagnitude(r.avail, prec(r.h)) + ' ' + r.label));
      tr.appendChild(el('td', 'r num faint wide', BigInt(r.locked) > 0n ? fmtMagnitude(r.locked, prec(r.h)) + ' ' + r.label : '—'));
      tr.appendChild(el('td', 'r num faint wide', BigInt(r.arriving) > 0n ? fmtMagnitude(r.arriving, prec(r.h)) + ' ' + r.label : '—'));

      const p = priceUsd(r.h);
      tr.appendChild(el('td', 'r num faint wide', p > 0 ? '$' + fmtPrice(p) : '—'));
      tr.appendChild(el('td', 'r num', r.hasPrice ? '$' + fmtUsd(r.value, 2) : '—'));
      tr.appendChild(el('td', 'r num faint wide', totalUsd > 0 && r.value > 0 ? (r.value / totalUsd * 100).toFixed(1) + '%' : '—'));

      const act = el('td', 'r');
      const bestMkt = deepestMarketFor(r.h, liveTickers, {
        meta: assetMeta,
        refPrice: priceUsd,
        tickerOf: tk,
        fallbackQuote: r.h === usdxFallback ? 'BTC' : usdxFallback,
      });
      if (bestMkt) {
        const link = el('a', 't-btn', 'Trade');
        link.href = 'market.html?pair=' + encodeURIComponent(pairParam(bestMkt.base, bestMkt.quote));
        act.appendChild(link);
      }
      tr.appendChild(act);
      body.appendChild(tr);
    }

    drawTab();
  }

  // ---- the fee credit, in the developer view of a wallet that keeps it; else not on the page ----
  const credit = { asset: 'BTC', reads: 0, key: null };
  const creditKey = () => { const a = P.account(); return a && a.address ? P.activeConnector().id + ':' + a.address + ':' + credit.asset : null; };
  function buildCreditCard() {
    const card = el('div', 't-card t-pf-credit-card'); card.id = 'pfCredit';
    const head = el('div', 't-pf-assets-head');
    head.appendChild(el('h2', null, 'Fee credit'));
    const lbl = el('label', 't-opt', 'For trades in');
    const pick = el('select'); pick.id = 'pfCreditAsset';
    pick.onchange = () => { credit.asset = pick.value; drawCredit(); };
    lbl.appendChild(pick);
    head.appendChild(lbl);
    card.appendChild(head);
    const figures = el('div', 't-pf-credit'); figures.id = 'pfCreditFigures';
    for (const [label, id] of [['Available', 'pfCreditAvail'], ['Locked', 'pfCreditLocked']]) {
      const row = el('div');
      row.appendChild(el('span', 't-k', label));
      const v = el('span', 'num'); v.id = id;
      row.appendChild(v);
      figures.appendChild(row);
    }
    card.appendChild(figures);
    const note = el('p', 't-empty'); note.id = 'pfCreditNote';
    card.appendChild(note);
    $('pfAssetsCard').after(card);
  }
  // Bitcoin, the Sequence token and every verified asset held; drawn again only when they change.
  function fillCreditAssets() {
    const pick = $('pfCreditAsset');
    const held = [...Object.keys(state.held || {}), ...Object.keys(state.arriving || {})].filter((h) => h !== 'BTC' && isAssetVerified(h));
    const ids = [...new Set(['BTC', policyHex(), credit.asset, ...held.sort((a, b) => tk(a).localeCompare(tk(b)))].filter(Boolean))];
    if (ids.join() !== [...pick.options].map((o) => o.value).join()) {
      pick.textContent = '';
      for (const h of ids) { const o = el('option', null, tk(h)); o.value = h; pick.appendChild(o); }
    }
    pick.value = credit.asset;
  }
  async function drawCredit() {
    const mine = ++credit.reads, asset = credit.asset;
    const wanted = () => life.alive && mine === credit.reads && !!creditKey() && developerView(state.mode);
    const drop = () => { if ($('pfCredit')) $('pfCredit').remove(); credit.key = null; };
    if (!wanted()) { drop(); return; }
    const served = await P.supports('getFeeCreditStatus');
    if (!life.alive || mine !== credit.reads) return;
    if (!served || !wanted()) { drop(); return; }
    if (!$('pfCredit')) buildCreditCard();
    fillCreditAssets();
    const show = (note, c = null) => {
      $('pfCreditNote').hidden = !note; $('pfCreditNote').textContent = note;
      $('pfCreditFigures').hidden = !!note;
      for (const [id, v] of [['pfCreditAvail', c && c.available], ['pfCreditLocked', c && c.locked]]) $(id).textContent = c ? units(v.toString(), asset) + ' ' + tk(asset) : '';
    };
    // Figures on the page stay there while the same account's are read again.
    const key = creditKey();
    if (credit.key !== key) { credit.key = key; show('Reading your fee credit…'); }
    let read = null;
    try { read = parseFeeCredit(await P.request('getFeeCreditStatus', { asset }), asset); } catch { /* said on the card */ }
    if (!life.alive || mine !== credit.reads) return;
    if (!wanted() || key !== creditKey()) { drop(); return; }
    if (read) show('', read); else show('Your fee credit could not be read from the wallet.');
  }

  function render() {
    const connected = !!P.account();
    if (connected !== renderedConnected) {
      renderedConnected = connected;
      if (connected) buildConnectedShell();
      else renderDisconnected();
    }
    if (connected) drawConnected();
    drawCredit();
  }

  life.add(subscribe(render));
  life.add(onEndpointsChange(() => {
    if (!P.account()) renderDisconnected();
    else drawConnected();
  }));
  return {};
}
