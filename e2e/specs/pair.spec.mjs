// A pair (market.html): the four-column terminal, its chart, book, ticket and Tickers panel.
import { test, expect, box, expectDarkChassis, expectNoSidewaysScroll } from '../support/harness.mjs';

const PAIR = '/market.html?pair=tSEQ-USDX';
const COLUMNS = ['#tickersSide', '#chartCard', '#bookCard', '#ticketCard'];

// Words of a rail or of developer mode, none of which the default view shows (DESIGN.md, "No
// rail on the page"). The list is the one the extension's test/market/drive.mjs reads for.
const RAIL_WORDS = /(?<![a-z])(lightning|on[-_]?chain|covenant|leaf|leaves|round|operator|relay|atoms?|lndex|confidential|channels?|mempool|anchor|developer|rails?|htlc|rooms?|forfeit|submarine|maker|taker)(?![a-z])/gi;
const railWords = async (page) => (await page.locator('body').innerText()).match(RAIL_WORDS) || [];

async function ready(page) {
  await expect(page.locator('#tickers tbody tr').first()).toBeVisible();
  await expect(page.locator('#asks .row').first()).toBeVisible();
  await expect(page.locator('#legend .t-leg-ohlc')).toBeVisible();
  await expect(page.locator('#fGo')).toBeVisible();
}

test('1440 by 900: four columns side by side, none over another', async ({ page, open }) => {
  await open(PAIR);
  await ready(page);
  await expectDarkChassis(page, '#chartCard');

  const columns = [];
  for (const id of COLUMNS) {
    await expect(page.locator(id)).toBeVisible();
    columns.push(await box(page.locator(id)));
  }
  expect(columns[0].left).toBeGreaterThanOrEqual(0);
  for (let i = 1; i < columns.length; i++) {
    expect(columns[i].left, `${COLUMNS[i]} starts after ${COLUMNS[i - 1]} ends`).toBeGreaterThanOrEqual(columns[i - 1].right);
    expect(Math.abs(columns[i].top - columns[0].top), `${COLUMNS[i]} is on the first row`).toBeLessThanOrEqual(1);
  }
  expect(columns[3].right).toBeLessThanOrEqual(1440);
  for (const [i, c] of columns.entries()) {
    expect(c.width, `${COLUMNS[i]} width`).toBeGreaterThanOrEqual(250);
    expect(c.height, `${COLUMNS[i]} height`).toBeGreaterThanOrEqual(400);
  }
  expect(columns[1].width, 'the chart is the widest').toBe(Math.max(...columns.map((c) => c.width)));

  // The market header above them, the blotter below.
  const top = Math.min(...columns.map((c) => c.top)), bottom = Math.max(...columns.map((c) => c.bottom));
  expect((await box(page.locator('.t-mbar'))).bottom).toBeLessThanOrEqual(top);
  expect((await box(page.locator('.t-bottom'))).top).toBeGreaterThanOrEqual(bottom);
  await expectNoSidewaysScroll(page);
});

test('the price chart is mounted and drawn', async ({ page, open }) => {
  await open(PAIR);
  await ready(page);
  await expect(page.locator('#chartNote')).toBeEmpty();
  const largest = await box(page.locator('#priceChart canvas').first());
  expect(largest.width).toBeGreaterThan(300);
  expect(largest.height).toBeGreaterThan(200);
  const host = await box(page.locator('#priceChart'));
  expect(largest.right).toBeLessThanOrEqual(host.right + 1);
  expect(largest.bottom).toBeLessThanOrEqual(host.bottom + 1);

  // Candles of both colours are on the canvas: a mounted chart can still be blank.
  const inked = (rgb) => page.locator('#priceChart canvas').evaluateAll((all, [r, g, b]) => all.reduce((n, c) => {
    if (!c.width || !c.height) return n;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < d.length; i += 4) if (d[i] === r && d[i + 1] === g && d[i + 2] === b) n++;
    return n;
  }, 0), rgb);
  await expect.poll(() => inked([61, 220, 132]), 'pixels of rising candles').toBeGreaterThan(200);
  await expect.poll(() => inked([255, 107, 122]), 'pixels of falling candles').toBeGreaterThan(200);
  // The library's attribution stays on the chart.
  await expect(page.locator('#priceChart a[href*="tradingview.com"]')).toBeVisible();

  await page.locator('#viewTabs button[data-v="depth"]').click();
  await expect(page.locator('#depthChart')).toBeVisible();
  const depth = await box(page.locator('#depthChart canvas').first());
  expect(depth.width).toBeGreaterThan(300);
  expect(depth.height).toBeGreaterThan(200);
});

test('the header, the book, the ticket and the Tickers panel show the market', async ({ page, open }) => {
  await open(PAIR);
  await ready(page);
  await expect(page.locator('#pairName')).toHaveText('tSEQ/USDX');
  await expect(page.locator('#lastPrice')).toHaveText('0.200000');
  await expect(page.locator('#lastChange')).toHaveText('+3.50%');
  await expect(page.locator('#statVol')).toHaveText('$40,000');

  // Asks run down to the best one, bids down from it.
  await expect(page.locator('#asks .p-val')).toHaveText(['0.203000', '0.202500', '0.202000', '0.201500', '0.201000', '0.200500']);
  await expect(page.locator('#bids .p-val')).toHaveText(['0.199500', '0.199000', '0.198500', '0.198000', '0.197500', '0.197000']);
  await expect(page.locator('#spread')).toContainText('Spread 0.001 (0.50%)');
  await expect(page.locator('#bookErrBar')).toBeHidden();

  await expect(page.locator('#side-buy')).toHaveText('Buy tSEQ');
  await expect(page.locator('#side-sell')).toHaveText('Sell tSEQ');
  await expect(page.locator('#type-market')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#fPay')).toBeEditable();
  await expect(page.locator('#fReceive')).toBeEditable();
  await expect(page.locator('#fGo')).toHaveText('Connect Wallet to Trade');

  await expect(page.locator('#tickersSide h2')).toHaveText('Tickers');
  await expect(page.locator('#tickers tbody tr')).toHaveCount(10);
  await expect(page.locator('#tickers tr.cur')).toHaveAttribute('data-pair', 'tSEQ-USDX');

  // A click on a level makes a limit order at its price.
  await page.locator('#asks .row').last().click();
  await expect(page.locator('#type-limit')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#fPrice')).toHaveValue('0.2005');
});

test('another ticker opens in place', async ({ page, open }) => {
  await open(PAIR);
  await ready(page);
  await page.locator('#tickers tr[data-pair="GOLD-USDX"] .t-row-link').first().click();
  await expect(page.locator('#pairName')).toHaveText('GOLD/USDX');
  await expect(page).toHaveURL(/pair=GOLD-USDX$/);
  await expect(page.locator('#lastPrice')).toHaveText('4,000.00');
  await expect(page.locator('#spread')).toContainText('Empty book');
});

// The book the relay serves holds an order resting in an operator's tree at 0.1998, ahead of
// every other: a visitor and a wallet that does not take it are never quoted it.
for (const wallet of [null, 'user']) {
  test.describe(wallet ? 'default view, wallet connected' : 'default view, no wallet', () => {
    test.use({ wallet });
    test('names no rail on any tab', async ({ page, open }) => {
      await open(PAIR);
      await ready(page);
      await expect(page.locator('#routeChips')).toBeHidden();
      await expect(page.locator('#htRoute')).toBeHidden();
      await expect(page.locator('#bookPane')).not.toContainText('0.1998');
      await expect(page.locator('#devNav a')).toHaveText(['Markets', 'Perpetuals', 'Portfolio']);
      expect(await railWords(page), 'on load').toEqual([]);

      await page.locator('#bookTabs button[data-b="trades"]').click();
      await expect(page.locator('#trades .row').first()).toBeVisible();
      await page.locator('#type-limit').click();
      await expect(page.locator('#fPrice')).toBeVisible();
      expect(await railWords(page), 'recent trades and a limit order').toEqual([]);

      for (const tab of ['balances', 'trades', 'history', 'open']) {
        await page.locator(`#ordTabs button[data-o="${tab}"]`).click();
        if (wallet) await expect(page.locator('#ordersBox tbody tr').first()).toBeVisible();
        else await expect(page.locator('#ordersBox .t-connect-inline')).toBeVisible();
        expect(await railWords(page), `blotter, ${tab}`).toEqual([]);
      }
    });
  });
}

// The same page in the developer view names them, which also shows that the reading above can find one.
test('the developer view names the routes', async ({ page, open }) => {
  await open(PAIR + '&view=developer');
  await ready(page);
  await expect(page.locator('#routeChips button')).toHaveText(['Settles in one step', 'On-chain covenant 12', 'Resting leaf 1', 'Pools 0']);
  await expect(page.locator('#asks .row').last()).toContainText('0.199800');
  expect(await railWords(page)).toContain('covenant');
});
