// A phone's width: nothing scrolls sideways on Markets or on a pair.
import { test, expect, box, expectNoSidewaysScroll } from '../support/harness.mjs';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('Markets fits 390 pixels', async ({ page, open }) => {
  await open('/');
  await expect(page.locator('#tickers tbody tr')).toHaveCount(10);
  await expectNoSidewaysScroll(page);
  await page.getByRole('button', { name: 'Show inactive (1)' }).click();
  await expect(page.locator('#tickers tbody tr')).toHaveCount(12);
  await expectNoSidewaysScroll(page);
  const table = await box(page.locator('#tickers table'));
  expect(table.left).toBeGreaterThanOrEqual(0);
  expect(table.right).toBeLessThanOrEqual(390);
});

for (const wallet of [null, 'user']) {
  test.describe(wallet ? 'wallet connected' : 'no wallet', () => {
    test.use({ wallet });
    test('a pair fits 390 pixels on every tab and with its ticket open', async ({ page, open }) => {
      await open('/market.html?pair=tSEQ-USDX');
      await expect(page.locator('#legend .t-leg-ohlc')).toBeVisible();
      await expect(page.locator('#chartCard')).toBeVisible();
      await expect(page.locator('#bookCard')).toBeHidden();
      await expect(page.locator('#tickersSide')).toBeHidden();
      await expectNoSidewaysScroll(page);

      await page.locator('#mobTabs button[data-m="book"]').tap();
      await expect(page.locator('#asks .row')).toHaveCount(6);
      await expect(page.locator('#asks .row').last()).toBeVisible();
      await expect(page.locator('#chartCard')).toBeHidden();
      await expectNoSidewaysScroll(page);
      await page.locator('#mobTabs button[data-m="trades"]').tap();
      await expect(page.locator('#trades .row').first()).toBeVisible();
      await expectNoSidewaysScroll(page);

      await page.locator('#phBuy').tap();
      await expect(page.locator('#ticketCard')).toHaveClass(/\bopen\b/);
      await expect(page.locator('#fGo')).toBeInViewport();
      await expectNoSidewaysScroll(page);
      await page.locator('#sheetClose').tap();
      await expect(page.locator('#fGo')).not.toBeInViewport();

      await page.locator('#pairSwitchBtn').tap();
      await expect(page.locator('#tickersSide')).toBeVisible();
      await expectNoSidewaysScroll(page);
    });
  });
}
