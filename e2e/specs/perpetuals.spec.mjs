// Perpetuals (perpetuals.html): the four-column terminal over the 25 markets, in US dollars and
// in BTC, its ticket, the pledge of bitcoin and the exit.
import { test, expect, box, expectDarkChassis, expectNoSidewaysScroll, backgroundLuminance } from '../support/harness.mjs';
import { perpMarkets, perpQuotes } from '../support/fixtures.mjs';

const PAGE = '/perpetuals.html';
const COLUMNS = ['#tickersSide', '#chartCard', '#bookCard', '#ticketCard'];
const GROUPS = {
  Crypto: ['BTC', 'ETH', 'SOL', 'SEQ', 'XRP', 'HYPE', 'ZEC', 'DOGE'],
  Equities: ['NVDA', 'TSLA', 'MSTR', 'AAPL', 'AMZN', 'GOOGL', 'META', 'MSFT', 'COIN', 'HOOD'],
  Indices: ['SP500', 'US100'],
  Commodities: ['XAU', 'XAG', 'WTI', 'BRENT', 'COPPER'],
};
const ALL = Object.values(GROUPS).flat();
// The same words pair.spec.mjs reads the default view for.
const RAIL_WORDS = /(?<![a-z])(lightning|on[-_]?chain|covenant|leaf|leaves|round|operator|relay|atoms?|lndex|confidential|channels?|mempool|anchor|developer|rails?|htlc|rooms?|forfeit|submarine|maker|taker)(?![a-z])/gi;
const railWords = async (page) => (await page.locator('body').innerText()).match(RAIL_WORDS) || [];

const rows = (page) => page.locator('#tickers tr[data-market]:visible');
const markets = (page) => rows(page).evaluateAll((all) => all.map((r) => r.dataset.market));
const chip = (page, name) => page.locator(`#classChips button[data-c="${name}"]`);
const pricedIn = (page, unit) => page.locator(`#pricedIn button[data-u="${unit}"]`);
const requests = (page) => page.evaluate(() => window.perpRequests);

async function ready(page) {
  await expect(page.locator('#lastPrice')).not.toHaveText('-');
  await expect(page.locator('#asks .row').first()).toBeAttached();
  await expect(page.locator('#legend .t-leg-ohlc')).toBeAttached();
}
// Candles of both colours are on the canvas: a mounted chart can still be blank.
async function expectCandles(page) {
  const inked = (rgb) => page.locator('#priceChart canvas').evaluateAll((all, [r, g, b]) => all.reduce((n, c) => {
    if (!c.width || !c.height) return n;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < d.length; i += 4) if (d[i] === r && d[i + 1] === g && d[i + 2] === b) n++;
    return n;
  }, 0), rgb);
  await expect.poll(() => inked([61, 220, 132]), 'pixels of rising candles').toBeGreaterThan(200);
  await expect.poll(() => inked([255, 107, 122]), 'pixels of falling candles').toBeGreaterThan(200);
}

for (const wallet of [null, 'perps']) {
  test.describe(wallet ? 'layout, wallet connected' : 'layout, no wallet', () => {
    test.use({ wallet });
    test('1440 by 900: four columns side by side, the chart the widest', async ({ page, open }) => {
      await open(PAGE);
      await ready(page);
      await expect(page).toHaveTitle('100,000.00 BTC/USD perpetual · SeqDEX');
      await expect(page.locator('#devNav a')).toHaveText(['Markets', 'Perpetuals', 'Portfolio']);
      await expect(page.locator('#devNav a.on')).toHaveText('Perpetuals');

      const columns = [];
      for (const id of COLUMNS) { await expect(page.locator(id)).toBeVisible(); columns.push(await box(page.locator(id))); }
      expect(columns[0].left).toBeGreaterThanOrEqual(0);
      for (let i = 1; i < columns.length; i++) {
        expect(columns[i].left, `${COLUMNS[i]} starts after ${COLUMNS[i - 1]} ends`).toBeGreaterThanOrEqual(columns[i - 1].right);
        expect(Math.abs(columns[i].top - columns[0].top), `${COLUMNS[i]} is on the first row`).toBeLessThanOrEqual(1);
        expect(Math.abs(columns[i].bottom - columns[0].bottom), `${COLUMNS[i]} ends with the others`).toBeLessThanOrEqual(1);
      }
      expect(columns[3].right).toBeLessThanOrEqual(1440);
      for (const [i, c] of columns.entries()) {
        expect(c.width, `${COLUMNS[i]} width`).toBeGreaterThanOrEqual(250);
        expect(c.height, `${COLUMNS[i]} height`).toBeGreaterThanOrEqual(400);
      }
      expect(columns[1].width, 'the chart is the widest').toBe(Math.max(...columns.map((c) => c.width)));
      expect((await box(page.locator('.t-mbar'))).bottom).toBeLessThanOrEqual(columns[0].top);
      expect((await box(page.locator('.t-bottom'))).top).toBeGreaterThanOrEqual(columns[0].bottom);
      await expectNoSidewaysScroll(page);
      // Every control of the ticket stays inside it.
      for (const b of await page.locator('#ticketCard button:visible').all()) {
        const r = await box(b);
        expect(r.right, await b.innerText()).toBeLessThanOrEqual(columns[3].right);
        expect(await b.evaluate((e) => e.scrollWidth <= e.clientWidth + 1), await b.innerText()).toBe(true);
      }
    });
  });
}

test('the chassis is as dark as the other pages\'', async ({ page, open }) => {
  const shades = async () => {
    const out = [];
    for (const s of ['body', '.seq-topbar', '#chartCard', '#bookCard', '#ticketCard', '#tickersSide']) out.push(await backgroundLuminance(page.locator(s)));
    return out;
  };
  await open('/market.html?pair=tSEQ-USDX');
  await expect(page.locator('#asks .row').first()).toBeVisible();
  const pair = await shades();
  await page.locator('#devNav a', { hasText: 'Perpetuals' }).click();
  await ready(page);
  await expectDarkChassis(page, '#chartCard');
  expect(await shades()).toEqual(pair);
});

test('all 25 markets are listed in their classes, and the chips and the search narrow them', async ({ page, open }) => {
  await open(PAGE);
  await ready(page);
  expect(await markets(page)).toEqual(ALL.map((b) => b + '-USD'));
  await expect(page.locator('#classChips button')).toHaveText(['All', 'Crypto', 'Equities', 'Indices', 'Commodities']);
  await expect(page.locator('#tickers .pp-grp:visible')).toHaveText(Object.keys(GROUPS));
  for (const r of await rows(page).all()) await expect(r.locator('.t-last-main')).not.toHaveText('-');
  await expect(page.locator('#tickers tr[data-market="ETH-USD"]')).toContainText('3,000.00');
  await expect(page.locator('#tickers tr[data-market="ETH-USD"] .t-chg.up')).toHaveText('+1.00%');

  for (const [name, bases] of Object.entries(GROUPS)) {
    await chip(page, name).click();
    await expect(chip(page, name)).toHaveAttribute('aria-pressed', 'true');
    expect(await markets(page)).toEqual(bases.map((b) => b + '-USD'));
    await expect(page.locator('#tickers .pp-grp:visible')).toHaveText([name]);
  }
  await chip(page, 'All').click();
  await expect(rows(page)).toHaveCount(25);
  await page.locator('#tickers input[type="search"]').fill('gold');
  expect(await markets(page)).toEqual(['XAU-USD']);
  await page.locator('#tickers input[type="search"]').fill('nothing like it');
  await expect(rows(page)).toHaveCount(0);
  await expect(page.locator('#tickers')).toContainText('No market matches.');
});

test('every market opens from its row, with no page load, and back returns', async ({ page, open }) => {
  await open(PAGE);
  await ready(page);
  await page.evaluate(() => { window.samePage = true; });
  for (const base of ALL.slice(1)) {
    await page.locator(`#tickers tr[data-market="${base}-USD"] .t-row-link`).click();
    await expect(page.locator('#pairName')).toHaveText(base + '/USD');
    await expect(page.locator('#asks .row')).toHaveCount(10);
  }
  await expect(page).toHaveURL(/\/perpetuals\.html\?market=COPPER-USD$/);
  await page.goBack();
  await expect(page.locator('#pairName')).toHaveText('BRENT/USD');
  // The rest of a row opens it as its link does.
  await page.locator('#tickers tr[data-market="ETH-USD"] td').last().click();
  await expect(page.locator('#pairName')).toHaveText('ETH/USD');
  await page.locator('#devNav a', { hasText: 'Portfolio' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Your Sequentia Portfolio' })).toBeVisible();
  await page.goBack();
  await expect(page.locator('#pairName')).toHaveText('ETH/USD');
  expect(await page.evaluate(() => window.samePage)).toBe(true);
});

test('Priced in: USD or BTC switches the header, the book, the chart and the fee', async ({ page, open }) => {
  await open(PAGE + '?market=ETH-USD');
  await ready(page);
  await expect(page.locator('.pp-unit')).toContainText('Priced in:');
  await expect(page.locator('#pricedIn button')).toHaveText(['USD', 'BTC']);
  await expect(pricedIn(page, 'USD')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#pairName')).toHaveText('ETH/USD');
  await expect(page.locator('#lastPrice')).toHaveText('3,000.00');
  await expect(page.locator('#hPrice')).toHaveText('Price (USD)');
  await expect(page.locator('#asks .row').last().locator('.p-val')).toHaveText('3,001.50');
  await expect(page.locator('#bids .row').first().locator('.p-val')).toHaveText('2,998.50');
  await expectCandles(page);
  await expect(page.locator('#priceChart a[href*="tradingview.com"]')).toBeVisible();
  const legend = await page.locator('#legend .t-leg-ohlc').innerText();
  await page.locator('#fSize').fill('1');
  await expect(page.locator('#eValue')).toHaveText('$3,001.50');
  await expect(page.locator('#eFee')).toHaveText('$0.6003');
  await expect(page.locator('#fEstimate')).toContainText('Fee (2 bps)');
  await expect(page.locator('#eHedge')).toHaveCount(0);

  await pricedIn(page, 'BTC').click();
  await ready(page);
  await expect(page).toHaveURL(/market=ETH-BTC$/);
  await expect(pricedIn(page, 'BTC')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#pairName')).toHaveText('ETH/BTC');
  await expect(page.locator('#lastPrice')).toHaveText('0.0300000');
  await expect(page.locator('#lastUsd')).toHaveText('≈ $3,000.00');
  await expect(page.locator('#lastChange')).toHaveText('-0.98%');       // (1.01 / 1.02) - 1
  await expect(page.locator('#hPrice')).toHaveText('Price (BTC)');
  await expect(page.locator('#hTotal')).toHaveText('Total (BTC)');
  // 3,001.50 against BTC's best bid, 99,950; 2,998.50 against its best ask, 100,050.
  await expect(page.locator('#asks .row').last().locator('.p-val')).toHaveText('0.0300300');
  await expect(page.locator('#bids .row').first().locator('.p-val')).toHaveText('0.0299700');
  await expect(page.locator('#legend .t-leg-ohlc')).not.toHaveText(legend);
  await expect(page.locator('#legend .t-leg-ohlc')).toContainText('C 0.0300000');
  await expectCandles(page);
  await expect(page.locator('#priceChart a[href*="tradingview.com"]')).toBeVisible();
  await page.locator('#fSize').fill('1');
  await expect(page.locator('#eValue')).toHaveText('0.03003002 BTC');
  await expect(page.locator('#eHedge')).toHaveText('0.03003002 BTC');
  await expect(page.locator('#fEstimate')).toContainText('Single fee (2 bps)');
  await expect(page.locator('#eFee')).toHaveText('0.00000601 BTC');     // once: not 0.00001202
  await page.locator('#bookTabs button[data-b="trades"]').click();
  await expect(page.locator('#trades .row').first()).toContainText('0.03');

  // The 24 pairs against BTC: every market but BTC itself.
  expect(await markets(page)).toEqual(ALL.slice(1).map((b) => b + '-BTC'));
  await page.goBack();
  await expect(page.locator('#pairName')).toHaveText('ETH/USD');
  await expect(rows(page)).toHaveCount(25);
});

test('a trade older than every BTC trade has no price in BTC', async ({ page, open }) => {
  const now = Math.floor(Date.now() / 1000);
  const trades = (...all) => (route) => route.fulfill({ json: { trades: all.map(([ago, usd]) => ({ ts: now - ago, price: String(usd * 1e8), size: '100000000', side: 'buy' })) } });
  await page.route('**/v1/perp/market/1/trades?*', trades([10, 3000], [100, 2000]));
  await page.route('**/v1/perp/market/0/trades?*', trades([5, 50000], [50, 100000]));
  await open(PAGE + '?market=ETH-BTC');
  await ready(page);
  await page.locator('#bookTabs button[data-b="trades"]').click();
  await expect(page.locator('#trades .row span:first-child')).toHaveText(['0.0300000', '-']);
});

test('BTC prices start at a market that has them, and an address opens one', async ({ page, open }) => {
  await open(PAGE);
  await ready(page);
  await pricedIn(page, 'BTC').click();
  await expect(page.locator('#pairName')).toHaveText('ETH/BTC');
  await open(PAGE + '?market=xau-btc');
  await expect(page.locator('#pairName')).toHaveText('XAU/BTC');
  await expect(page.locator('#lastPrice')).toHaveText('0.0400000');
  await open(PAGE + '?market=BTC-BTC');
  await expect(page.locator('#pairName')).toHaveText('BTC/USD');
});

test('the badge says whether the session is open, and a closed market keeps to its collar', async ({ page, open }) => {
  await open(PAGE + '?market=ETH-USD');
  await ready(page);
  const badge = page.locator('#sessionBadge');
  await expect(badge).toHaveText('Session open');
  await expect(page.locator('#levValue')).toHaveText('5x of 25x');
  await page.locator('#tickers tr[data-market="SP500-USD"] .t-row-link').click();
  await expect(badge).toHaveText('Session open');
  await page.locator('#tickers tr[data-market="TSLA-USD"] .t-row-link').click();
  await expect(badge).toHaveText('Market closed (collar)');
  await expect(badge).toHaveAttribute('title', /within 5% of the last price, at half the leverage/);
  await expect(page.locator('#levValue')).toHaveText('5x of 10x');
  await expect(page.locator('#tickers tr[data-market="TSLA-USD"] .t-badge')).toHaveText('Closed');
  await expect(page.locator('#tickers .t-badge:visible')).toHaveCount(10);

  await page.locator('#type-limit').click();
  await page.locator('#fSize').fill('1');
  await page.locator('#fPrice').fill('316');
  await expect(page.locator('#fEstimate')).toContainText('between $285.0000 and $315.0000');
  await page.locator('#fPrice').fill('315');
  await expect(page.locator('#fEstimate')).not.toContainText('between');
});

for (const wallet of [null, 'user', 'perps']) {
  test.describe(`default copy, ${wallet || 'no'} wallet`, () => {
    test.use({ wallet });
    test('names no rail anywhere on the page', async ({ page, open }) => {
      for (const market of ['ETH-USD', 'TSLA-BTC']) {
        await open(`${PAGE}?market=${market}`);
        await ready(page);
        if (wallet) await expect(page.locator('#btnConnect')).toHaveClass(/\bok\b/);
        for (const t of ['market', 'limit']) {
          await page.locator('#type-' + t).click();
          await page.locator('#fSize').fill('0.5');
          expect(await railWords(page), `${market}, ${t}`).toEqual([]);
        }
        await page.locator('#bookTabs button[data-b="trades"]').click();
        await page.locator('#posTabs button[data-p="orders"]').click();
        await page.locator('#pledgeBtn').click();
        await page.locator('#pledgeAmount').fill('0.1');
        expect(await railWords(page), `${market}, trades, orders and the pledge`).toEqual([]);
        // Nor in what shows on hover, nor an em or en dash.
        const titles = await page.locator('#view [title], #pledgeModal [title]').evaluateAll((all) => all.map((e) => e.title).join('\n'));
        expect(titles.match(RAIL_WORDS) || []).toEqual([]);
        expect(titles + await page.locator('#view').innerText() + await page.locator('#pledgeModal').innerText()).not.toMatch(/[\u2013\u2014]/);
      }
    });
  });
}

test('without a wallet the pledge opens, counts and closes, and the exit is off', async ({ page, open }) => {
  await open(PAGE);
  await ready(page);
  const modal = page.locator('#pledgeModal'), opener = page.locator('#pledgeBtn');
  await expect(page.locator('#exitBtn')).toBeDisabled();
  await opener.click();
  await expect(modal).toBeVisible();
  await expect(modal).toHaveAttribute('aria-modal', 'true');
  await expect(page.getByRole('heading', { name: 'Pledge BTC as collateral' })).toBeVisible();
  await expect(page.locator('#pledgeAmount')).toBeFocused();
  await page.locator('#pledgeAmount').fill('0.25');
  await expect(page.locator('#pledgeWorth')).toHaveText('$25,000.00');
  await expect(page.locator('#pledgeCounts')).toHaveText('$22,500.00');
  await page.locator('#pledgeAmount').fill('0.0004');
  await expect(modal).toContainText('The smallest amount is 0.00050000 BTC.');
  // By Escape, by its cross, by Cancel and by a click beside it; the focus goes back each time.
  for (const shut of [() => page.keyboard.press('Escape'), () => modal.locator('.cm-close').click(), () => page.locator('#pledgeCancel').click(), () => modal.click({ position: { x: 5, y: 5 } })]) {
    if (!await modal.count()) await opener.click();
    await expect(modal).toBeVisible();
    await shut();
    await expect(modal).toHaveCount(0);
    await expect(opener).toBeFocused();
  }
  // It does not outlive the view.
  await opener.click();
  await page.goBack();
  await expect(modal).toHaveCount(0);
});

test('without a wallet the ticket offers to connect one', async ({ page, open }) => {
  await open(PAGE);
  await ready(page);
  await expect(page.locator('#healthBox')).toContainText('Connect a wallet to see your margin.');
  await page.locator('#fGo').click();
  await expect(page.locator('#connectModal .cm-opt').first()).toBeVisible();
});

test.describe('a wallet that does not offer perpetuals', () => {
  test.use({ wallet: 'user' });
  test('is told so, and is asked for nothing', async ({ page, open }) => {
    await open(PAGE + '?market=ETH-USD');
    await ready(page);
    await expect(page.locator('#healthBox')).toContainText('This wallet does not offer perpetuals yet.');
    await page.locator('#fSize').fill('1');
    await expect(page.locator('#eFee')).toHaveText('$0.6003');
    await expect(page.locator('#fGo')).toBeDisabled();
    await expect(page.locator('#exitBtn')).toBeDisabled();
    await page.locator('#pledgeBtn').click();
    await page.locator('#pledgeAmount').fill('0.1');
    await expect(page.locator('#pledgeGo')).toBeDisabled();
  });
});

test.describe('a wallet that offers perpetuals', () => {
  test.use({ wallet: 'perps' });

  test('margin health, leverage and positions, in dollars and in BTC', async ({ page, open }) => {
    await open(PAGE + '?market=ETH-USD');
    await ready(page);
    // 10,000 and 200 of result; 2% of 6,000 and 1.25% of 5,800 to keep.
    await expect(page.locator('#mEquity')).toHaveText('$10,200.00');
    await expect(page.locator('#mAvail')).toHaveText('$9,815.00');
    await expect(page.locator('#mLev')).toHaveText('1.16x');
    await expect(page.locator('#healthBar')).toHaveAttribute('aria-valuenow', '98');
    await expect(page.locator('#posTabs button')).toHaveText(['Positions (2)', 'Open orders (1)']);
    const eth = page.locator('#posBox tr[data-position="ETH-USD"]');
    await expect(eth).toContainText('Long');
    await expect(eth).toContainText('$200.00');
    await expect(page.locator('#levTabs button')).toHaveText(['1x', '5x', '10x', '20x', '25x']);

    await pricedIn(page, 'BTC').click();
    await expect(page.locator('#mEquity')).toHaveText('0.10200000 BTC');
    await expect(page.locator('#posBox th').nth(6)).toHaveText('PnL (BTC)');
    await expect(eth).toContainText('0.00200000 BTC');
  });

  test('an order is asked of the wallet in whole units, in dollars and in BTC', async ({ page, open }) => {
    await open(PAGE + '?market=ETH-USD');
    await ready(page);
    await page.locator('#fSize').fill('1');
    await page.locator('#levTabs button', { hasText: '10x' }).click();
    await expect(page.locator('#eMargin')).toHaveText('$300.15');
    await page.locator('#fGo').click();
    await expect(page.locator('#fStatus')).toHaveText('Filled 1 ETH in ETH/USD.');
    await expect(page.locator('#fSize')).toHaveValue('');
    await pricedIn(page, 'BTC').click();
    await ready(page);
    await page.locator('#side-sell').click();
    await page.locator('#type-limit').click();
    await page.locator('#fPrice').fill('0.031');
    await page.locator('#fSize').fill('1.5');
    await page.locator('#fGo').click();
    await expect.poll(() => requests(page).then((r) => r.length)).toBe(2);
    expect(await requests(page)).toEqual([
      { method: 'placePerpOrder', params: { market_id: 1, side: 'buy', type: 'market', size: '100000000', priced_in: 'USD', price: '303151500000', price_decimals: 8, rest: false, reduce_only: false, leverage: 10 } },
      { method: 'placePerpOrder', params: { market_id: 1, side: 'sell', type: 'limit', size: '150000000', priced_in: 'BTC', price: '31000000000', price_decimals: 12, rest: true, reduce_only: false, leverage: 10 } },
    ]);
  });

  test('what the margin does not cover is not sent, and Max is covered', async ({ page, open }) => {
    await open(PAGE + '?market=ETH-BTC');
    await expect(page.locator('#mAvail')).toBeVisible();
    await ready(page);
    await page.locator('#fSize').fill('40');
    await expect(page.locator('#fEstimate')).toContainText('Not enough margin at 5x.');
    await expect(page.locator('#fGo')).toBeDisabled();
    for (const unit of ['BTC', 'USD']) {
      await pricedIn(page, unit).click();
      await ready(page);
      for (const lev of ['1x', '25x']) {
        await page.locator('#levTabs button', { hasText: new RegExp(`^${lev}$`) }).click();
        await page.locator('#fPcts button', { hasText: 'Max' }).click();
        await expect(page.locator('#fSize')).not.toHaveValue('');
        await expect(page.locator('#fGo'), `${unit} at ${lev}`).toBeEnabled();
      }
    }
  });

  test('a position closes with a reduce-only order, never a larger one', async ({ page, open }) => {
    await open(PAGE + '?market=XAU-USD');
    await expect(page.locator('#posBox tr[data-position]')).toHaveCount(2);
    await page.locator('#posBox tr[data-position="ETH-USD"] button').click();
    await expect(page.locator('#pairName')).toHaveText('ETH/USD');
    await expect(page.locator('#fSize')).toHaveValue('2');
    await expect(page.locator('#side-sell')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#optReduce')).toBeChecked();
    await expect(page.locator('#fGo')).toBeEnabled();
    await page.locator('#fSize').fill('2.1');
    await expect(page.locator('#fEstimate')).toContainText('This is more than the position it reduces.');
    await expect(page.locator('#fGo')).toBeDisabled();
  });

  test('a close against BTC that would open a BTC position is priced in USD instead', async ({ page, open }) => {
    await open(PAGE + '?market=ETH-BTC');
    await expect(page.locator('#posBox tr[data-position]')).toHaveCount(2);
    await ready(page);
    // Half of it buys back 0.03 of the 0.058 BTC sold; all of it would leave BTC bought.
    await page.locator('#side-sell').click();
    await page.locator('#optReduce').check();
    await page.locator('#fSize').fill('1');
    await expect(page.locator('#fGo')).toBeEnabled();
    await page.locator('#fSize').fill('2');
    await expect(page.locator('#fEstimate')).toContainText('This would also open or add to a BTC position. Switch to USD to reduce ETH only.');
    await expect(page.locator('#fGo')).toBeDisabled();

    await page.locator('#posBox tr[data-position="ETH-USD"] button').click();
    await expect(page.locator('#pairName')).toHaveText('ETH/USD');
    await expect(page.locator('#fStatus')).toContainText('Your BTC position stays as it is.');
    await expect(page.locator('#optReduce')).toBeChecked();
    await page.locator('#fGo').click();
    await expect.poll(() => requests(page)).toHaveLength(1);
    expect((await requests(page))[0].params).toMatchObject({ market_id: 1, side: 'sell', size: '200000000', priced_in: 'USD', reduce_only: true });
  });

  test('while BTC is halted, an order against BTC may only reduce the BTC position', async ({ page, open }) => {
    await page.route('**/v1/perp/markets', (route) => route.fulfill({ json: { markets: perpMarkets.map((m) => ({ ...m, halted: m.market_id === 0 })) } }));
    await open(PAGE + '?market=ETH-BTC');
    await expect(page.locator('#mAvail')).toBeVisible();
    await ready(page);
    await page.locator('#fSize').fill('1');
    await expect(page.locator('#fEstimate')).toContainText('BTC is halted, and this order would open or add to a BTC position.');
    await expect(page.locator('#fGo')).toBeDisabled();
    await page.locator('#side-sell').click();
    await expect(page.locator('#fGo')).toBeEnabled();
    await pricedIn(page, 'USD').click();
    await ready(page);
    await page.locator('#side-buy').click();
    await page.locator('#fSize').fill('1');
    await expect(page.locator('#fGo')).toBeEnabled();
  });

  test('a BTC sell limit below the best bid checks the improved hedge against BTC halt and reduce-only', async ({ page, open }) => {
    await page.route('**/v1/perp/markets', (route) => route.fulfill({ json: { markets: perpMarkets.map((m) => ({ ...m, halted: m.market_id === 0 })) } }));
    await open(PAGE + '?market=ETH-BTC');
    await expect(page.locator('#mAvail')).toBeVisible();
    await ready(page);
    await page.locator('#type-limit').click();
    await page.locator('#side-sell').click();
    await page.locator('#fPrice').fill('0.025');
    await page.locator('#fSize').fill('2');
    await expect(page.locator('#fEstimate')).toContainText('BTC is halted, and this order would open or add to a BTC position.');
    await expect(page.locator('#fGo')).toBeDisabled();
  });

  test('an order that reverses a position needs the margin of the leverage chosen', async ({ page, open }) => {
    await open(PAGE + '?market=ETH-USD');
    await expect(page.locator('#mAvail')).toBeVisible();
    await ready(page);
    await page.locator('#levTabs button', { hasText: /^1x$/ }).click();
    await page.locator('#side-sell').click();
    await page.locator('#fSize').fill('4');
    await expect(page.locator('#fEstimate')).toContainText('Not enough margin at 1x.');
    await expect(page.locator('#fGo')).toBeDisabled();
    await page.locator('#levTabs button', { hasText: /^5x$/ }).click();
    await expect(page.locator('#fGo')).toBeEnabled();
  });

  test('a market order past what the book holds within 1% asks for what was shown', async ({ page, open }) => {
    const level = (usd, units) => ({ price: String(usd * 1e8), size: String(units * 1e8) });
    const quotes = perpQuotes(1, { bids: [level(2999, 1)], asks: [level(3000, 1), level(3030, 0.5), level(3100, 9)] });
    await page.route('**/v1/perp/markets/1/quotes', (route) => route.fulfill({ json: { market_id: 1, quotes } }));
    await open(PAGE + '?market=ETH-USD');
    await expect(page.locator('#mAvail')).toBeVisible();
    await ready(page);
    await page.locator('#fSize').fill('3');
    await expect(page.locator('#fEstimate')).toContainText('The book can fill 1.5 ETH within the price limit. The rest is not ordered.');
    await expect(page.locator('#eValue')).toHaveText('$4,515.00');
    await expect(page.locator('#eFee')).toHaveText('$0.9030');
    await expect(page.locator('#fGo')).toHaveText('Buy 1.5 ETH');
    await page.locator('#fGo').click();
    await expect.poll(() => requests(page)).toHaveLength(1);
    expect((await requests(page))[0].params).toMatchObject({ size: '150000000', price: '303000000000', type: 'market' });
  });

  test('the pledge, the exit and a cancel are one request each to the wallet', async ({ page, open }) => {
    await open(PAGE);
    await expect(page.locator('#mEquity')).toBeVisible();
    await page.locator('#pledgeBtn').click();
    await page.locator('#pledgeAmount').fill('0.6');
    await expect(page.locator('#pledgeEstimate')).toContainText('more BTC than your wallet has');
    await expect(page.locator('#pledgeGo')).toBeDisabled();
    await page.locator('#pledgeAmount').fill('0.25');
    await expect(page.locator('#pledgeAfter')).toHaveText('$32,315.00');
    await page.locator('#pledgeGo').click();
    await expect(page.locator('#pledgeModal')).toHaveCount(0);
    await expect(page.locator('#fStatus')).toContainText('0.25000000 BTC is being pledged.');
    await page.locator('#exitBtn').click();
    await expect(page.locator('#fStatus')).toContainText('Exit started.');
    await page.locator('#posTabs button[data-p="orders"]').click();
    await page.locator('#posBox tr[data-order="perp-1"] button').click();
    await expect(page.locator('#fStatus')).toHaveText('Your order was cancelled.');
    expect(await requests(page)).toEqual([
      { method: 'pledgePerpBtc', params: { sats: '25000000' } },
      { method: 'exitPerpAccount', params: {} },
      { method: 'cancelPerpOrder', params: { order: 'perp-1' } },
    ]);
  });
});

test.describe('with no prices to read', () => {
  test.use({ wallet: 'perps' });
  test('a stalled USD refresh clears stale prices, funding and health before the next poll', async ({ page, open }) => {
    await open(PAGE + '?market=ETH-BTC');
    await expect(page.locator('#mEquity')).toBeVisible();
    await page.route('**/v1/perp/markets', () => {});
    await pricedIn(page, 'USD').click();
    await expect(page.locator('#sessionBadge')).toHaveText('Session open');
    await expect(page.locator('#lastPrice')).toHaveText('3,000.00');
    await expect(page.locator('#statFunding')).toHaveText('0.0025%');
    await expect(page.locator('#sessionBadge')).toHaveText('Prices unavailable', { timeout: 6000 });
    await expect(page.locator('#lastPrice')).toHaveText('-');
    await expect(page.locator('#statFunding')).toHaveText('-');
    await expect(page.locator('#mEquity')).toHaveCount(0);
  });

  test('the page says so, shows no figure and sends nothing', async ({ page, open }) => {
    await page.route('**/v1/perp/**', (route) => route.fulfill({ json: {} }));
    await open(PAGE + '?market=ETH-USD');
    await expect(page.locator('#sessionBadge')).toHaveText('Prices unavailable');
    await expect(page.locator('#bookErrBar')).toContainText('Order book unavailable.');
    await expect(rows(page)).toHaveCount(25);
    await expect(page.locator('#lastPrice')).toHaveText('-');
    await page.locator('#fSize').fill('1');
    await expect(page.locator('#fEstimate')).toContainText('Prices are unavailable right now.');
    await expect(page.locator('#fGo')).toBeDisabled();
    await page.unroute('**/v1/perp/**');
    await page.locator('#bookErrBar button').click();
    await ready(page);
    await expect(page.locator('#fGo')).toBeEnabled();
  });
});

test.describe('390 pixels wide', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  for (const wallet of [null, 'perps']) {
    test.describe(wallet ? 'wallet connected' : 'no wallet', () => {
      test.use({ wallet });
      test('nothing scrolls sideways on any tab, sheet, drawer or dialog', async ({ page, open }) => {
        for (const market of ['BTC-USD', 'COPPER-BTC']) {
          await open(`${PAGE}?market=${market}`);
          await ready(page);
          await expect(page.locator('#chartCard')).toBeVisible();
          await expect(page.locator('#bookCard')).toBeHidden();
          await expect(page.locator('#tickersSide')).toBeHidden();
          await expectNoSidewaysScroll(page);
          await page.locator('#mobTabs button[data-m="book"]').tap();
          await expect(page.locator('#asks .row').last()).toBeVisible();
          await expect(page.locator('#chartCard')).toBeHidden();
          await expectNoSidewaysScroll(page);
          await page.locator('#mobTabs button[data-m="trades"]').tap();
          await expect(page.locator('#trades .row').first()).toBeVisible();
          await expectNoSidewaysScroll(page);

          await page.locator('#phBuy').tap();
          await expect(page.locator('#ticketCard')).toHaveClass(/\bopen\b/);
          await page.locator('#fSize').fill('1');
          await expectNoSidewaysScroll(page);
          await page.locator('#pledgeBtn').tap();
          await expect(page.locator('#pledgeModal')).toBeVisible();
          const dialog = await box(page.locator('#pledgeModal .cm-dialog'));
          expect(dialog.left).toBeGreaterThanOrEqual(0);
          expect(dialog.right).toBeLessThanOrEqual(390);
          await expectNoSidewaysScroll(page);
          await page.locator('#pledgeModal .cm-close').tap();
          await page.locator('#sheetClose').tap();
          await expect(page.locator('#fGo')).not.toBeInViewport();

          await page.locator('#pairSwitchBtn').tap();
          await expect(page.locator('#tickersSide')).toBeVisible();
          await expectNoSidewaysScroll(page);
          await page.locator('#tickersClose').tap();
        }
      });
    });
  }
});

test.describe('BTC feed', () => {
  test.use({ wallet: 'perps' });
  test('pending BTC reads allow USD marks immediately and fall back before the next poll', async ({ page, open }) => {
    await page.route('**/v1/perp/**priced_in=BTC', () => {});
    await open(PAGE + '?market=ETH-BTC');
    await expect(page.locator('#lastUsd')).toHaveText('≈ $3,000.00', { timeout: 2500 });
    await expect(page.locator('#mEquity')).toHaveText('0.10200000 BTC');
    await expect(page.locator('#lastPrice')).toHaveText('0.0300000');
    await expect(page.locator('#legend .t-leg-ohlc')).toContainText('C 0.0300000', { timeout: 6000 });
    await expect(page.locator('#trades .row').first()).toBeAttached();
  });

  test('an open BTC pair respects a halted USD leg and a subsequent USD outage', async ({ page, open }) => {
    let down = false;
    await page.route('**/v1/perp/markets', (route) => route.fulfill({ json: {
      markets: down ? [] : perpMarkets.map((m) => ({ ...m, halted: m.market_id === 0 })),
    } }));
    await page.route('**/v1/perp/markets?priced_in=BTC', (route) => route.fulfill({ json: {
      priced_in: 'BTC', price_decimals: 12, markets: [{ market_id: 1, mark: '31000000000', session_open: true }],
    } }));
    await open(PAGE + '?market=ETH-BTC');
    await expect(page.locator('#lastPrice')).toHaveText('0.0310000');
    await expect(page.locator('#sessionBadge')).toHaveText('Market halted');
    await expect(page.locator('#mEquity')).toBeVisible();
    down = true;
    await expect(page.locator('#sessionBadge')).toHaveText('Prices unavailable', { timeout: 15000 });
    await expect(page.locator('#lastPrice')).toHaveText('0.0310000');
    await expect(page.locator('#lastUsd')).toBeEmpty();
    await expect(page.locator('#statFunding')).toHaveText('-');
    await expect(page.locator('#mEquity')).toHaveCount(0);
  });

  test('the relay prices the header, chart and trades while margin keeps the USD marks', async ({ page, open }) => {
    const unit = { priced_in: 'BTC', price_decimals: 12 };
    await page.route('**/v1/perp/markets?priced_in=BTC', (route) => route.fulfill({ json: {
      ...unit, markets: [{ market_id: 1, mark: '31000000000', open_24h: '25000000000', high_24h: '34000000000',
        low_24h: '24000000000', volume_usd_24h: '300000000000', session_open: true, halted: true }],
    } }));
    await page.route('**/v1/perp/market/1/candles?*priced_in=BTC', (route) => route.fulfill({ json: {
      ...unit, market_id: 1, interval: 3600,
      candles: [{ t: 1800000000, o: '31000000000', h: '33000000000', l: '30000000000', c: '32000000000', v: '100000000' }],
    } }));
    await page.route('**/v1/perp/market/1/trades?*priced_in=BTC', (route) => route.fulfill({ json: {
      ...unit, market_id: 1, trades: [{ ts: 1800000000, price: '33000000000', size: '100000000', side: 'sell' }],
    } }));
    await open(PAGE + '?market=ETH-USD');
    await ready(page);
    await pricedIn(page, 'BTC').click();
    await expect(page.locator('.t-mbar #sessionBadge')).toHaveText('Market halted');
    await expect(page.locator('#lastPrice')).toHaveText('0.0310000');
    await expect(page.locator('#lastChange')).toHaveText('+24.00%');
    await expect(page.locator('#statHigh')).toHaveText('0.0340000');
    await expect(page.locator('#statLow')).toHaveText('0.0240000');
    await expect(page.locator('#lastUsd')).toHaveText('≈ $3,000.00');
    await expect(page.locator('#mEquity')).toHaveText('0.10200000 BTC');
    await expect(page.locator('#legend .t-leg-ohlc')).toContainText('C 0.0320000');
    await page.locator('#bookTabs button[data-b="trades"]').click();
    await expect(page.locator('#trades .row')).toContainText('0.0330000');
    await page.locator('#fSize').fill('1');
    await expect(page.locator('#fEstimate')).toContainText('This market is halted.');
    await expect(page.locator('#fGo')).toBeDisabled();
    await pricedIn(page, 'USD').click();
    await expect(page.locator('.t-mbar #sessionBadge')).toHaveText('Session open');
    await expect(page.locator('#lastPrice')).toHaveText('3,000.00');
  });
});

for (const options of [{ features: [] }, { without: ['pledgePerpBtc', 'exitPerpAccount'] }]) {
  test.describe(options.features ? 'methods without the vault feature' : 'vault feature without the methods', () => {
    test.use({ wallet: { mode: 'perps', ...options } });
    test('neither pledge nor exit can request approval', async ({ page, open }) => {
      await open(PAGE);
      await expect(page.locator('#mEquity')).toBeVisible();
      await expect(page.locator('#exitBtn')).toBeDisabled();
      await page.locator('#pledgeBtn').click();
      await page.locator('#pledgeAmount').fill('0.0005');
      await expect(page.locator('#pledgeGo')).toBeDisabled();
      expect(await requests(page)).toEqual([]);
    });
  });
}

test.describe('BTC held on Bitcoin', () => {
  test.use({ wallet: { mode: 'perps', answers: { getBalances: { btc: '50000000', total: { BTC: '50000000' }, spendable: {} } } } });
  test('a pledge can use the full balance without a spendable BTC entry', async ({ page, open }) => {
    await open(PAGE);
    await expect(page.locator('#mEquity')).toBeVisible();
    await page.locator('#pledgeBtn').click();
    await expect(page.locator('#pledgeHave')).toHaveText('Your wallet: 0.50000000 BTC');
    await page.locator('#pledgeAmount').fill('0.5');
    await page.locator('#pledgeGo').click();
    await expect.poll(() => requests(page)).toEqual([{ method: 'pledgePerpBtc', params: { sats: '50000000' } }]);
  });
});

test.describe('wallet approval', () => {
  test.use({ wallet: { mode: 'perps', answers: { pledgePerpBtc: {} }, refusals: { exitPerpAccount: 'the user rejected the request' } } });
  test('specific refusals survive and a network rejection is no decline', async ({ page, open }) => {
    await open(PAGE);
    await expect(page.locator('#mEquity')).toBeVisible();
    await page.evaluate(() => {
      const request = window.sequentia.request;
      const failures = [
        new Error('The quote changed. Nothing was signed.'),
        Object.assign(new Error('Terms changed.'), { code: 'SEQDEX_MISMATCH' }),
        Object.assign(new Error('Service unavailable.'), { code: 'SEQDEX_UNAVAILABLE' }),
        new Error('the approval window was closed'),
        new Error('approval timed out'),
        new Error('the request was cancelled'),
        new Error('could not open the approval window: blocked'),
        Object.assign(new Error('The wallet could not verify the request.'), { code: 'SEQDEX_FAILED' }),
        Object.assign(new Error('Network rejected the transaction.'), { code: 'SEQDEX_FAILED' }),
      ];
      window.sequentia.request = async (args) => {
        if (args.method === 'pledgePerpBtc') throw new Error('the wallet is locked');
        if (args.method === 'exitPerpAccount') throw failures.shift();
        return request(args);
      };
    });
    await page.locator('#pledgeBtn').click();
    await page.locator('#pledgeAmount').fill('0.0005');
    await page.locator('#pledgeGo').click();
    await expect(page.locator('#fStatus')).toHaveText('The wallet is locked.');
    for (const text of ['The quote changed. Nothing was signed.', 'Terms changed.', 'Service unavailable.',
      'The approval window was closed.', 'Approval timed out.', 'The request was cancelled.',
      'Could not open the approval window: blocked.', 'The wallet could not verify the request.',
      'The wallet could not confirm the outcome. Check your wallet before trying again.']) {
      await page.locator('#exitBtn').click();
      await expect(page.locator('#fStatus')).toHaveText(text);
    }
  });

  test('switching accounts dismisses a pending exit', async ({ page, open }) => {
    await open(PAGE);
    await page.evaluate(() => {
      const request = window.sequentia.request;
      window.sequentia.request = (args) => args.method === 'exitPerpAccount' ? new Promise(() => {}) : request(args);
    });
    await page.locator('#exitBtn').click();
    await expect(page.locator('#exitModal')).toBeVisible();
    await page.evaluate(async () => {
      window.walletAnswers.getAccounts = { accounts: [{ address: 'another' }] };
      await (await import('/shared/provider.js')).restore();
    });
    await expect(page.locator('#exitModal')).toHaveCount(0);
  });

  test('an unconfirmed pledge and a declined exit never show success', async ({ page, open }) => {
    await open(PAGE);
    await expect(page.locator('#mEquity')).toBeVisible();
    await page.locator('#pledgeBtn').click();
    await page.locator('#pledgeAmount').fill('0.0005');
    await page.locator('#pledgeGo').click();
    await expect(page.locator('#fStatus')).toContainText('Check your wallet before trying again.');
    await page.evaluate(() => {
      const request = window.sequentia.request;
      window.sequentia.request = async (args) => {
        if (args.method === 'exitPerpAccount') await new Promise((resolve) => { window.answerExit = resolve; });
        return request(args);
      };
    });
    await page.locator('#exitBtn').click();
    await expect(page.locator('#exitModal')).toContainText('120 Sequentia blocks');
    await expect(page.locator('#exitBtn')).toBeDisabled();
    expect(await railWords(page)).toEqual([]);
    await page.evaluate(() => window.answerExit());
    await expect(page.locator('#exitModal')).toHaveCount(0);
    await expect(page.locator('#fStatus')).toHaveText('You declined in the wallet. Nothing was changed.');
    expect(await requests(page)).toEqual([
      { method: 'pledgePerpBtc', params: { sats: '50000' } },
      { method: 'exitPerpAccount', params: {} },
    ]);
  });
});
