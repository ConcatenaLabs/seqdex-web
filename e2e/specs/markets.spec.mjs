// Markets (index.html): the grouped Tickers panel in the dark chassis.
import { test, expect, expectDarkChassis } from '../support/harness.mjs';
import { ID } from '../support/fixtures.mjs';

const pairs = (page) => page.locator('#tickers tbody tr').evaluateAll((rows) => rows.map((r) => r.dataset.pair));

for (const path of ['/', '/index.html']) {
  test(`${path} is the Markets page, dark, with its header and navigation`, async ({ page, open }) => {
    await open(path);
    await expect(page).toHaveTitle('Markets · SeqDEX');
    await expect(page.getByRole('heading', { level: 1, name: 'Markets' })).toBeVisible();
    await expectDarkChassis(page, '.t-markets');

    await expect(page.locator('.seq-topbar-brand')).toHaveText('Sequentia');
    await expect(page.locator('.seq-topbar-nav a')).toHaveText(['Wallet', 'Pools', 'Explorer', 'Faucet']);
    await expect(page.locator('#btnEndpoints')).toBeVisible();
    await expect(page.locator('#btnConnect')).toHaveText('Connect Wallet');
    // A visitor's navigation holds the three default views and no room.
    await expect(page.locator('#devNav a')).toHaveText(['Markets', 'Perpetuals', 'Portfolio']);
    await expect(page.locator('#devNav a.on')).toHaveText('Markets');
    await expect(page.locator('.foot')).toContainText('TradingView');
  });
}

test('markets are grouped by asset, both ways round, and counted once', async ({ page, open }) => {
  await open('/');
  const rows = page.locator('#tickers tbody tr');
  await expect(rows).toHaveCount(10);
  // BTC first, then verified assets by volume, then unverified ones; in a group, the verified
  // counterparties first. An unverified asset is addressed by its id.
  expect(await pairs(page)).toEqual([
    'BTC-USDX',
    'USDX-BTC', 'USDX-GOLD', 'USDX-tSEQ', `USDX-${ID.USDCe}`,
    'GOLD-USDX',
    'tSEQ-USDX', 'tSEQ-EURX',
    'EURX-tSEQ',
    `${ID.USDCe}-USDX`,
  ]);
  await expect(page.locator('#tickers tr.first .t-base')).toHaveText(['BTC', 'USDX', 'GOLD', 'tSEQ', 'EURX', 'USDC.e']);

  await expect(page.locator('#stMarkets')).toHaveText('5');
  await expect(page.locator('#stVolume')).toHaveText('$386,000');
  await expect(page.locator('#stTrades')).toHaveText('278');

  const seq = page.locator('#tickers tr[data-pair="tSEQ-USDX"]');
  await expect(seq.locator('.t-last-main')).toHaveText('0.200000');
  await expect(seq.locator('.qt')).toHaveText('USDX');
  await expect(seq.locator('.t-chg.up')).toHaveText('+3.50%');
  await expect(seq.locator('td').nth(6)).toHaveText('$40,000');
  await expect(seq.locator('.spark-col svg polyline')).toBeVisible();
  const bridged = page.locator(`#tickers tr[data-pair="${ID.USDCe}-USDX"]`);
  await expect(bridged.locator('.t-badge.unv').first()).toHaveText('Unverified');
  await expect(bridged.locator('.t-badge.sup').first()).toHaveText('Supervised');
});

test('the quick chips, the search and the inactive toggle narrow the table', async ({ page, open }) => {
  await open('/');
  const rows = page.locator('#tickers tbody tr');
  await expect(page.locator('.t-chip-lbl')).toHaveText(['Any', 'USDX', 'BTC', 'tSEQ', 'EURX']);

  await page.locator('.t-chip', { hasText: 'USDX' }).click();
  await expect(rows).toHaveCount(4);
  expect(await pairs(page)).toEqual(['BTC-USDX', 'GOLD-USDX', 'tSEQ-USDX', `${ID.USDCe}-USDX`]);
  await page.locator('.t-chip', { hasText: 'Any' }).click();
  await expect(rows).toHaveCount(10);

  await page.getByRole('button', { name: 'Show inactive (1)' }).click();
  await expect(page.locator('#tickers tr.dim-row')).toHaveCount(2);
  await page.getByRole('button', { name: 'Hide inactive' }).click();
  await expect(rows).toHaveCount(10);

  await page.locator('#tickers input[type="search"]').fill('gold');
  await expect(rows).toHaveCount(2);
  // Groups keep their order by the whole asset's volume, however few of their rows match.
  expect(await pairs(page)).toEqual(['USDX-GOLD', 'GOLD-USDX']);
});

test('a row opens its pair, and back returns, with no page load', async ({ page, open }) => {
  await open('/');
  await page.evaluate(() => { window.samePage = true; });
  await page.locator('#tickers tr[data-pair="tSEQ-USDX"] .t-row-link').first().click();
  await expect(page).toHaveURL(/\/market\.html\?pair=tSEQ-USDX$/);
  await expect(page.locator('#pairName')).toHaveText('tSEQ/USDX');
  await expect(page.locator('#asks .row').first()).toBeVisible();
  await page.goBack();
  await expect(page.locator('#stMarkets')).toHaveText('5');
  expect(await page.evaluate(() => window.samePage)).toBe(true);
});
