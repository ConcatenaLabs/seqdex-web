// Portfolio (portfolio.html): one card without a wallet, balances and orders with one.
import { test, expect, box, expectDarkChassis, expectNoSidewaysScroll } from '../support/harness.mjs';

test('without a wallet: one card that offers to connect', async ({ page, open }) => {
  await open('/portfolio.html');
  await expect(page).toHaveTitle('Portfolio · SeqDEX');
  await expect(page.locator('#devNav a.on')).toHaveText('Portfolio');
  await expect(page.getByRole('heading', { level: 1, name: 'Your Sequentia Portfolio' })).toBeVisible();
  await expectDarkChassis(page, '.t-pf-hero');
  await expect(page.locator('#pfAssets')).toHaveCount(0);

  await page.locator('#pfConnectBtn').click();
  await expect(page.locator('#connectModal .cm-opt').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#connectModal')).toHaveCount(0);
});

test.describe('with a wallet', () => {
  test.use({ wallet: 'user' });

  test('balances and orders are drawn, one section under another', async ({ page, open }) => {
    await open('/portfolio.html');
    await expect(page.locator('#btnConnect')).toHaveClass(/\bok\b/);
    await expectDarkChassis(page, '.t-kpi');

    await expect(page.locator('#pfTotal')).toHaveText('$74,150.00');
    await expect(page.locator('#pfAvail')).toHaveText('$70,000.00');
    await expect(page.locator('#pfLocked')).toHaveText('$4,050.00');
    await expect(page.locator('#pfArriving')).toHaveText('$100.00');
    await expect(page.locator('#pfLegend > span')).toHaveText(['BTC 67.4%', 'USDX 21.4%', 'GOLD 8.1%', 'tSEQ 3.0%']);

    await expect(page.locator('#pfErr')).toBeHidden();
    const assets = page.locator('#pfAssets tbody tr');
    await expect(assets).toHaveCount(4);
    await expect(assets.nth(0)).toContainText('BTC');
    await expect(assets.nth(0)).toContainText('$50,000.00');
    await expect(assets.nth(3)).toContainText('10,000.00 tSEQ');
    await expect(assets.locator('a.t-btn')).toHaveText(['Trade', 'Trade', 'Trade', 'Trade']);

    const sections = ['.t-pf-kpis', '#pfAllocCard', '#pfAssets', '.t-bottom'];
    let above = await box(page.locator('.topbar'));
    for (const s of sections) {
      const b = await box(page.locator(s));
      expect(b.height, `${s} height`).toBeGreaterThan(20);
      expect(b.top, `${s} starts below what is above it`).toBeGreaterThanOrEqual(above.bottom);
      above = b;
    }
    await expectNoSidewaysScroll(page);
  });

  test('open orders, trades and history each list theirs', async ({ page, open }) => {
    await open('/portfolio.html');
    const rows = page.locator('#ordersBox tbody tr');
    await expect(page.locator('#pfTabOpen')).toHaveText('Open orders (2)');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('GOLD / USDX');
    await expect(rows.nth(1)).toContainText('tSEQ / USDX');
    await expect(rows.nth(1)).toContainText('25%');
    await expect(rows.nth(1).getByRole('button', { name: 'Cancel' })).toBeVisible();

    await page.locator('#pfTabTrades').click();
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('Settled');
    await expect(rows.nth(1)).toContainText('Sent');
    await expect(page.locator('#exportCsv')).toBeEnabled();

    await page.locator('#pfTabHistory').click();
    await expect(rows).toHaveCount(1);
    await expect(rows.nth(0)).toContainText('Settled');
  });
});
