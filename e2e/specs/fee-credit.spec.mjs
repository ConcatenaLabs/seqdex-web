// The fee credit on the portfolio: a card of the developer view, for a wallet that keeps it, and
// nothing of it anywhere else.
import { test, expect, expectDarkChassis, expectNoSidewaysScroll } from '../support/harness.mjs';
import { ID } from '../support/fixtures.mjs';

const credit = (asset, availableAtoms, lockedAtoms) => ({ asset, creditAsset: 'c7'.repeat(32), availableAtoms, lockedAtoms });
const getFeeCreditStatus = { byAsset: { BTC: credit('BTC', '125000000', '2500000'), [ID.USDX]: credit(ID.USDX, '123456700000000', '0'), [ID.tSEQ]: { asset: ID.tSEQ } } };
const card = (page) => page.locator('#pfCredit');
async function portfolio(page, open, query = '') {
  await open('/portfolio.html' + query);
  await expect(page.locator('#pfTotal')).toHaveText('$74,150.00');
  // Past the reads the page starts with.
  await page.waitForLoadState('networkidle');
}

// The stand-in refuses aloud what it does not serve, so these also show that nothing is asked.
for (const [name, wallet, query] of [
  ['user mode, a wallet that keeps it', { mode: 'user', answers: { getFeeCreditStatus } }, ''],
  ['user mode, a wallet that does not', 'user', ''],
  ['developer mode, a wallet that does not', 'developer', ''],
  ['developer mode, the default view chosen', { mode: 'developer', answers: { getFeeCreditStatus } }, '?view=default'],
]) {
  test.describe(name, () => {
    test.use({ wallet });
    test('shows nothing of the fee credit', async ({ page, open }) => {
      await portfolio(page, open, query);
      await expect(card(page)).toHaveCount(0);
      expect(await page.locator('#view').innerText()).not.toMatch(/credit/i);
    });
  });
}

test.describe('developer mode, a wallet that keeps it', () => {
  test.use({ wallet: { mode: 'developer', answers: { getFeeCreditStatus } } });

  test('shows what is available and what is locked, for the asset chosen', async ({ page, open }) => {
    await portfolio(page, open);
    await expect(card(page).getByRole('heading', { name: 'Fee credit' })).toBeVisible();
    await expect(page.locator('#pfCreditAvail')).toHaveText('1.25 BTC');
    await expect(page.locator('#pfCreditLocked')).toHaveText('0.025 BTC');
    await expect(page.locator('#pfCreditNote')).toBeHidden();
    await expect(page.locator('#pfCreditFigures .t-k')).toHaveText(['Available', 'Locked']);
    await expect(card(page)).not.toContainText(/epoch/i);
    await expect(page.locator('#pfCreditAsset option')).toHaveText(['BTC', 'tSEQ', 'GOLD', 'USDX']);
    await expectDarkChassis(page, '#pfCredit');
    await expectNoSidewaysScroll(page);

    await page.locator('#pfCreditAsset').selectOption(ID.USDX);
    await expect(page.locator('#pfCreditAvail')).toHaveText('1,234,567 USDX');
    await expect(page.locator('#pfCreditLocked')).toHaveText('0 USDX');
    // An answer that does not read shows no figure, and the next one does again.
    await page.locator('#pfCreditAsset').selectOption(ID.tSEQ);
    await expect(page.locator('#pfCreditNote')).toHaveText('Your fee credit could not be read from the wallet.');
    await expect(page.locator('#pfCreditFigures')).toBeHidden();
    await page.locator('#pfCreditAsset').selectOption('BTC');
    await expect(page.locator('#pfCreditAvail')).toHaveText('1.25 BTC');
    // The rest of the page is as it was.
    await expect(page.locator('#pfAssets tbody tr')).toHaveCount(4);
    await expect(page.locator('#pfTabOpen')).toHaveText('Open orders (2)');
  });

  test('the card leaves with developer mode', async ({ page, open }) => {
    await portfolio(page, open);
    await expect(card(page)).toBeVisible();
    await page.evaluate(() => { window.walletAnswers.getWalletMode = { mode: 'user' }; });
    await expect(card(page)).toHaveCount(0, { timeout: 15_000 });
  });

  test.describe('390 pixels wide', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    test('the card fits', async ({ page, open }) => {
      await portfolio(page, open);
      await expect(page.locator('#pfCreditAvail')).toHaveText('1.25 BTC');
      await expectNoSidewaysScroll(page);
    });
  });
});

test.describe('developer mode, a wallet that fails to answer', () => {
  test.use({ wallet: { mode: 'developer', answers: { getFeeCreditStatus }, refusals: { getFeeCreditStatus: 'The wallet could not verify the request.' } } });
  test('says so on the card, and the portfolio stands', async ({ page, open }) => {
    await portfolio(page, open);
    await expect(page.locator('#pfCreditNote')).toHaveText('Your fee credit could not be read from the wallet.');
    await expect(page.locator('#pfCreditFigures')).toBeHidden();
    await expect(page.locator('#pfAssets tbody tr')).toHaveCount(4);
  });
});
