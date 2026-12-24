// Orders, trades, order history, and balances blotter for the Terminal and Portfolio.
// Zero innerHTML; clean 1-click Connect Wallet CTA when disconnected.
import { el, openConnectModal } from '../shared/app.js';
import { assetMeta, fmtAtoms, usdFor, priceUsd } from '../shared/meta.js';
import * as P from '../shared/provider.js';
import { state } from './store.js';
import { fmtPrice, fmtUsd, fmtMagnitude, buildAssetBadges } from './tickers-panel.js';
import { STATE_WORDS } from '../shared/order-words.js';

const tk = (h) => (h === 'BTC' ? 'BTC' : assetMeta(h).ticker);
const prec = (h) => (h === 'BTC' ? 8 : (assetMeta(h).precision ?? 8));

export function units(atoms, h) {
  const s = fmtAtoms(atoms, prec(h));
  const [i, f] = s.split('.');
  return Number(i).toLocaleString('en-US') + (f ? '.' + f : '');
}

const when = (ms) => new Date(ms).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// Computes atoms locked in live open orders per asset hex (sell locks base, buy locks quote).
export function lockedInOpenOrders(ordersResp) {
  const locked = {};
  const list = (ordersResp && Array.isArray(ordersResp.orders)) ? ordersResp.orders : [];
  for (const o of list) {
    if (!['placing', 'open', 'filling'].includes(o.state)) continue;
    let total = 0n, filled = 0n, price = 0n;
    try { total = BigInt(o.amount || 0); filled = BigInt(o.filled || 0); price = BigInt(o.price || 0); } catch { continue; }
    const rem = total > filled ? total - filled : 0n;
    if (rem <= 0n || !o.market) continue;
    if (o.side === 'sell') {
      const h = o.market.base;
      locked[h] = ((BigInt(locked[h] || 0)) + rem).toString();
    } else if (o.side === 'buy' && price > 0n) {
      const h = o.market.quote;
      const bp = prec(o.market.base);
      const qAtoms = (rem * price) / (10n ** BigInt(bp));
      locked[h] = ((BigInt(locked[h] || 0)) + qAtoms).toString();
    }
  }
  return locked;
}

export function openOrderCount(ordersResp, market = null) {
  const list = (ordersResp && Array.isArray(ordersResp.orders)) ? ordersResp.orders : [];
  const inMarket = (x) => !market
    || (x.market && ((x.market.base === market.base && x.market.quote === market.quote)
      || (x.market.base === market.quote && x.market.quote === market.base)));
  return list.filter((o) => ['placing', 'open', 'filling'].includes(o.state) && inMarket(o)).length;
}

// Draws the chosen tab ('open' | 'balances' | 'trades' | 'history') into box.
export function drawOrders(box, note, opts) {
  box.textContent = '';
  note.hidden = true;
  const say = (t) => { note.hidden = false; note.textContent = t; };

  if (!P.account()) {
    const empty = el('div', 't-connect-inline');
    empty.appendChild(el('span', 'faint', 'Connect your wallet to view your ' + (opts.tab === 'balances' ? 'balances.' : 'orders and trades.')));
    const btn = el('button', 't-btn cm-primary', 'Connect Wallet');
    btn.type = 'button';
    btn.onclick = () => openConnectModal();
    empty.appendChild(btn);
    box.appendChild(empty);
    return null;
  }

  const table = (cols) => {
    const t = el('table', 't-ord');
    const h = el('tr');
    for (const [c, cls] of cols) h.appendChild(el('th', cls || null, c));
    const th = el('thead'); th.appendChild(h); t.appendChild(th);
    const b = el('tbody'); t.appendChild(b);
    box.appendChild(t);
    return b;
  };
  const td = (tr, text, cls) => { const d = el('td', cls || null, text); tr.appendChild(d); return d; };

  if (opts.tab === 'balances') {
    if (state.balancesError) { say(state.balancesError); return null; }
    const held = state.held || {};
    const arriving = state.arriving || {};
    const locked = lockedInOpenOrders(state.orders);
    const m = opts.market;
    const keys = new Set([...Object.keys(held), ...Object.keys(arriving), ...Object.keys(locked)]);
    if (m) { keys.add(m.base); keys.add(m.quote); }
    const rows = [...keys]
      .filter((h) => {
        if (m && (h === m.base || h === m.quote)) return true;
        try { return BigInt(held[h] || 0) > 0n || BigInt(arriving[h] || 0) > 0n || BigInt(locked[h] || 0) > 0n; } catch { return false; }
      })
      .map((h) => {
        const avail = held[h] || '0';
        const inOrd = locked[h] || '0';
        const arr = arriving[h] || '0';
        const tot = (BigInt(avail) + BigInt(inOrd) + BigInt(arr)).toString();
        return { h, avail, inOrd, arr, val: usdFor(h, tot), inPair: !!(m && (h === m.base || h === m.quote)) };
      })
      .sort((a, b) => (a.inPair !== b.inPair ? (a.inPair ? -1 : 1) : (b.val || 0) - (a.val || 0)));

    if (!rows.length) { say('No balances yet.'); return null; }
    const body = table([['Asset'], ['Available', 'r'], ['In Orders', 'r wide'], ['Arriving', 'r wide'], ['Value', 'r']]);
    for (const row of rows) {
      const tr = el('tr', row.inPair ? 'pair-asset' : '');
      const assetCell = td(tr, '');
      const nameWrap = el('span', 't-pair-line');
      nameWrap.appendChild(el('b', null, tk(row.h)));
      nameWrap.appendChild(buildAssetBadges(row.h, null, { compact: true }));
      assetCell.appendChild(nameWrap);
      td(tr, fmtMagnitude(row.avail, prec(row.h)) + ' ' + tk(row.h), 'r num');
      td(tr, BigInt(row.inOrd) > 0n ? fmtMagnitude(row.inOrd, prec(row.h)) + ' ' + tk(row.h) : '—', 'r num faint wide');
      td(tr, BigInt(row.arr) > 0n ? fmtMagnitude(row.arr, prec(row.h)) + ' ' + tk(row.h) : '—', 'r num faint wide');
      td(tr, row.val != null ? '$' + fmtUsd(row.val, 2) : (priceUsd(row.h) ? '$0.00' : '—'), 'r num');
      body.appendChild(tr);
    }
    return state.orders;
  }

  const r = state.orders;
  if (!r) { say(state.ordersError ? 'Orders are unreadable right now: ' + state.ordersError : 'Reading your orders…'); return null; }
  const m = opts.market;
  const inMarket = (x) => !m || (x.market.base === m.base && x.market.quote === m.quote) || (x.market.base === m.quote && x.market.quote === m.base);
  const name = (mk) => tk(mk.base) + ' / ' + tk(mk.quote);
  const priceOf = (o) => fmtPrice(Number(o.price) / Math.pow(10, prec(o.market.quote))) + ' ' + tk(o.market.quote);

  if (opts.tab === 'open') {
    const live = r.orders.filter((o) => ['placing', 'open', 'filling'].includes(o.state) && inMarket(o)).sort((a, b) => b.at - a.at);
    if (!live.length) { say('No open orders' + (m ? ' in this market.' : '.')); return r; }
    const body = table([['Placed', 'wide'], ['Market'], ['Side'], ['Price', 'r'], ['Amount', 'r'], ['Filled'], ['Cancellable', 'wide'], ['', 'r']]);
    for (const o of live) {
      const tr = el('tr'); tr.dataset.order = o.order;
      td(tr, when(o.at), 'num faint wide');
      td(tr, name(o.market));
      td(tr, o.side === 'buy' ? 'Buy' : 'Sell', o.side === 'buy' ? 'up' : 'down');
      td(tr, priceOf(o), 'r num');
      td(tr, fmtMagnitude(o.amount, prec(o.market.base)) + ' ' + tk(o.market.base), 'r num');
      const f = td(tr, '');
      const pct = Number(BigInt(o.filled || 0) * 100n / (BigInt(o.amount || 0) || 1n));
      const bar = el('span', 't-prog'); const i = el('i'); i.style.width = pct + '%'; bar.appendChild(i);
      f.appendChild(bar); f.appendChild(el('span', 'num', o.state === 'placing' ? 'Placing' : pct + '%'));
      td(tr, o.can_take_back ? 'Now' : o.take_back_from_text ? 'From ' + o.take_back_from_text : '', 'faint wide');
      const act = td(tr, '', 'r');
      if (o.can_take_back) {
        const b = el('button', 't-btn', 'Cancel'); b.type = 'button';
        b.onclick = async () => {
          b.disabled = true; b.textContent = 'Waiting for approval…';
          try { await P.request('cancelOrder', { order: o.order }); opts.onChange && opts.onChange(); }
          catch (e) { b.disabled = false; b.textContent = 'Cancel'; act.appendChild(el('div', 'status err', e.message)); }
        };
        act.appendChild(b);
      } else if (o.state !== 'filling') act.appendChild(el('span', 'faint', 'Locked on book'));
      body.appendChild(tr);
    }
    return r;
  }

  if (opts.tab === 'trades') {
    const rows = [];
    for (const t of r.trades.filter(inMarket)) {
      const fills = t.fills && t.fills.length ? t.fills : [{ base: t.base || '0', quote: t.quote || '0', state: t.state }];
      for (const f of fills) {
        if (!(BigInt(f.base || 0) > 0n) && !(BigInt(f.quote || 0) > 0n)) continue;
        const buy = t.side === 'buy';
        rows.push({ at: t.at, pay: buy ? [f.quote, t.market.quote] : [f.base, t.market.base], get: buy ? [f.base, t.market.base] : [f.quote, t.market.quote], state: f.state || t.state, note: t.note || '', v: usdFor(t.market.quote, f.quote) });
      }
    }
    if (!rows.length) { say('No trades yet' + (m ? ' in this market.' : '.')); return r; }
    const body = table([['Time', 'wide'], ['Trade'], ['Paid', 'r'], ['Received', 'r'], ['Value', 'r wide'], ['Status']]);
    for (const x of rows.sort((a, b) => b.at - a.at)) {
      const tr = el('tr');
      td(tr, when(x.at), 'num faint wide');
      td(tr, 'Swapped ' + fmtMagnitude(x.pay[0], prec(x.pay[1])) + ' ' + tk(x.pay[1]) + ' for ' + fmtMagnitude(x.get[0], prec(x.get[1])) + ' ' + tk(x.get[1]));
      td(tr, '-' + fmtMagnitude(x.pay[0], prec(x.pay[1])) + ' ' + tk(x.pay[1]), 'r num down');
      td(tr, '+' + fmtMagnitude(x.get[0], prec(x.get[1])) + ' ' + tk(x.get[1]), 'r num up');
      td(tr, x.v != null ? '$' + fmtUsd(x.v, 2) : '', 'r num faint wide');
      const s = td(tr, ''); const w = el('span', 't-st ' + x.state, STATE_WORDS[x.state] || 'Sent'); if (x.note) w.title = x.note; s.appendChild(w);
      body.appendChild(tr);
    }
    return r;
  }

  const done = r.orders.filter((o) => (o.state === 'filled' || o.state === 'withdrawn') && inMarket(o)).sort((a, b) => b.at - a.at);
  if (!done.length) { say('No completed orders yet' + (m ? ' in this market.' : '.')); return r; }
  const body = table([['Placed', 'wide'], ['Market'], ['Side'], ['Price', 'r'], ['Amount', 'r'], ['Filled', 'r'], ['Status']]);
  for (const o of done) {
    const tr = el('tr');
    td(tr, when(o.at), 'num faint wide');
    td(tr, name(o.market));
    td(tr, o.side === 'buy' ? 'Buy' : 'Sell', o.side === 'buy' ? 'up' : 'down');
    td(tr, priceOf(o), 'r num');
    td(tr, fmtMagnitude(o.amount, prec(o.market.base)) + ' ' + tk(o.market.base), 'r num');
    td(tr, fmtMagnitude(o.filled, prec(o.market.base)), 'r num');
    const st = o.state === 'filled' ? (o.settled ? 'settled' : 'sent') : 'returned';
    const s = td(tr, ''); s.appendChild(el('span', 't-st ' + st, o.state === 'withdrawn' ? 'Cancelled' : STATE_WORDS[st]));
    body.appendChild(tr);
  }
  return r;
}
