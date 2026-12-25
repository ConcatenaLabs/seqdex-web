// The Markets view: Bitfinex-style grouped Tickers panel and deduplicated 24h totals.
import { el } from '../shared/app.js';
import { assetMeta, priceUsd } from '../shared/meta.js';
import { mountTickers, fmtUsd, tk } from './tickers-panel.js';
import { marketTotals } from '../shared/tickers.js';
import { subscribe } from './store.js';

export function mountMarkets(root, life) {
  root.textContent = '';
  document.title = 'Markets · SeqDEX';

  const card = el('div', 't-card t-markets');

  const stats = el('div', 't-stats');
  const titleWrap = el('div', 't-stats-title');
  titleWrap.appendChild(el('h1', null, 'Markets'));
  stats.appendChild(titleWrap);

  const kpiRow = el('div', 't-stats-kpis');
  const mkStat = (label, id) => {
    const s = el('div', 't-stat');
    s.appendChild(el('span', 't-k', label));
    const v = el('span', 'v', '—');
    v.id = id;
    s.appendChild(v);
    kpiRow.appendChild(s);
    return v;
  };
  const stMarkets = mkStat('Active Markets', 'stMarkets');
  const stVolume = mkStat('24h Volume', 'stVolume');
  const stTrades = mkStat('24h Trades', 'stTrades');
  stats.appendChild(kpiRow);
  card.appendChild(stats);

  const tickersHost = el('div');
  tickersHost.id = 'tickers';
  card.appendChild(tickersHost);

  card.appendChild(el(
    'p',
    't-small t-markets-note',
    'Each price is the last trade, in the asset named beside it. Volume is in US dollars, counted once per market.',
  ));

  root.appendChild(card);

  let held = new Set();
  const panel = mountTickers(tickersHost, {
    held: () => held,
    onData(tickers) {
      if (!life.alive) return;
      const totals = marketTotals(tickers, {
        meta: assetMeta,
        refPrice: priceUsd,
        tickerOf: tk,
      });
      stMarkets.textContent = String(totals.activeMarkets);
      // Drop cents from headline volume for clean readability.
      stVolume.textContent = '$' + fmtUsd(totals.volume, 0);
      stTrades.textContent = totals.trades.toLocaleString('en-US');
    },
  });

  life.add(panel.stop);
  life.add(subscribe((s) => {
    const next = new Set(Object.entries(s.held).filter(([, v]) => {
      try { return BigInt(v || 0) > 0n; } catch { return false; }
    }).map(([h]) => h));
    if ([...next].join() !== [...held].join()) { held = next; panel.redraw(); }
  }));
  return {};
}
