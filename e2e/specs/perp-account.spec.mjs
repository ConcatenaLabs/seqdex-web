// The perpetuals account (perpetuals.html): opening it, and moving margin into it and out of it.
// Each is offered only by what the wallet answers, takes verified settlement assets alone, and is
// one request to the wallet.
import { test, expect, box, expectNoSidewaysScroll } from '../support/harness.mjs';
import { ID, perpAccount, registry, wallet as holdings } from '../support/fixtures.mjs';

const PAGE = '/perpetuals.html?market=ETH-USD';
const RAIL_WORDS = /(?<![a-z])(lightning|on[-_]?chain|covenant|leaf|leaves|round|operator|relay|atoms?|lndex|confidential|channels?|mempool|anchor|developer|rails?|htlc|rooms?|forfeit|submarine|maker|taker|splice|vault|epoch)(?![a-z])/gi;
const USDC = '92'.repeat(32), USDT = '93'.repeat(32), SPOOF = '94'.repeat(32), COARSE = '95'.repeat(32);
const BRIDGED = ['bridge.sequentia.io', 'USDC.e', 'Bridged USDC', 6, true, true];
const EMPTY = { settle: { ticker: 'USDC', decimals: 6, balance: '0' }, realized_pnl_usd: '0', collateral: [], btc_pledge: null, positions: [] };
const DECLINED = 'the user rejected the request';
// 2,500 USDC.e in the wallet.
const funded = { ...holdings.balances, total: { ...holdings.balances.total, [ID.USDCe]: '2500000000' }, spendable: { ...holdings.balances.spendable, [ID.USDCe]: '2500000000' } };
const perps = (getPerpAccount, more = {}) => ({ mode: 'perps', ...more, answers: { getPerpAccount, getBalances: funded, ...more.answers } });

const button = (page) => page.locator('#marginBtn');
const requests = (page) => page.evaluate(() => window.perpRequests);
// The registry with the entries given in place of its one bridged dollar.
async function withRegistry(page, entries = { [ID.USDCe]: BRIDGED }) {
  const { [ID.USDCe]: unverified, ...rest } = registry;
  await page.route('**/registry/index.minimal.json', (route) => route.fulfill({ json: { ...rest, ...entries } }));
}
async function load(page, open, entries) {
  await withRegistry(page, entries);
  await open(PAGE);
  await expect(page.locator('#asks .row').first()).toBeAttached();
}

// ---- when each is offered ----
const OFFERS = [
  ['no wallet', null, 'Connect a wallet to see your margin.', null],
  ['a wallet without perpetuals', 'user', 'This wallet does not offer perpetuals yet.', null],
  ['no account', perps(null), 'You have no perpetuals account yet.', 'Open account'],
  ['no account, and a wallet that cannot open one', perps(null, { without: ['openPerpAccount'] }), 'You have no perpetuals account yet.', null],
  ['an account nothing was put into', perps(EMPTY), '$0.00', 'Open account'],
  ['an empty account, and a wallet that cannot open one', perps(EMPTY, { without: ['openPerpAccount'] }), '$0.00', null],
  ['a read that failed', perps(null, { refusals: { getPerpAccount: 'the wallet is locked' } }), 'Your account could not be read from the wallet.', null],
  ['an answer that does not read', perps({}), 'Your account could not be read from the wallet.', null],
  ['an open account', 'perps', '$10,200.00', 'Adjust margin'],
  ['an open account, and a wallet that cannot move its margin', perps(perpAccount, { without: ['splicePerpAccount'] }), '$10,200.00', null],
  ['an account of a pledge alone', perps({ ...EMPTY, btc_pledge: { sats: '100000', credit_active: false } }), '$0.00', 'Adjust margin'],
];
for (const [name, wallet, says, offer] of OFFERS) {
  test.describe(name, () => {
    test.use({ wallet });
    test(offer ? `offers "${offer}"` : 'offers neither', async ({ page, open }) => {
      await load(page, open);
      await expect(page.locator('#healthBox')).toContainText(says);
      if (offer) await expect(button(page)).toHaveText(offer);
      else await expect(button(page)).toBeHidden();
      await expect(button(page)).toBeVisible({ visible: !!offer });
      expect(await requests(page) ?? []).toEqual([]);
    });
  });
}

// ---- opening ----
test.describe('opening an account', () => {
  test.use({ wallet: perps(null, { then: { openPerpAccount: { getPerpAccount: { ...EMPTY, settle: { ...EMPTY.settle, balance: '1000500000' } } } } }) });

  test('asks the wallet once, in whole units, and shows the account it opened', async ({ page, open }) => {
    await load(page, open);
    await expect(page.locator('#exitBtn')).toBeDisabled();
    await button(page).click();
    const modal = page.locator('#openAccountModal'), go = page.locator('#marginGo'), amount = page.locator('#marginAmount');
    await expect(modal).toHaveAttribute('aria-modal', 'true');
    await expect(page.getByRole('heading', { name: 'Open account' })).toBeVisible();
    await expect(amount).toBeFocused();
    await expect(page.locator('#marginAsset option')).toHaveText(['USDC.e · bridge.sequentia.io']);
    await expect(page.locator('#marginHave')).toHaveText('Your wallet: 2,500.000000 USDC.e');
    await expect(page.locator('#marginWays')).toHaveCount(0);
    await expect(go).toBeDisabled();
    for (const [typed, why] of [['abc', 'Enter a valid amount.'], ['-5', 'Enter a valid amount.'], ['0', 'Enter an amount above zero.'], ['1.0000001', 'The amount takes at most 6 decimals.'], ['2500.000001', 'This is more USDC.e than your wallet has.']]) {
      await amount.fill(typed);
      await expect(page.locator('#marginEstimate'), typed).toContainText(why);
      await expect(go).toBeDisabled();
    }
    await amount.fill('1000.5');
    await expect(page.locator('#marginAfter')).toHaveText('$1,000.50');
    expect((await page.locator('body').innerText()).match(RAIL_WORDS) || []).toEqual([]);
    expect(await modal.innerText()).not.toMatch(/[\u2013\u2014]/);
    await go.click();
    await expect(modal).toHaveCount(0);
    await expect(page.locator('#fStatus')).toHaveText('Your account is being opened with 1,000.500000 USDC.e.');
    await expect(page.locator('#mEquity')).toHaveText('$1,000.50');
    await expect(button(page)).toHaveText('Adjust margin');
    expect(await requests(page)).toEqual([{ method: 'openPerpAccount', params: { asset: ID.USDCe, amount: '1000500000' } }]);
  });

  test('closes by Cancel, Escape, its cross and a click beside it, and asks nothing', async ({ page, open }) => {
    await load(page, open);
    const modal = page.locator('#openAccountModal');
    for (const shut of [() => page.locator('#marginCancel').click(), () => page.keyboard.press('Escape'), () => modal.locator('.cm-close').click(), () => modal.click({ position: { x: 5, y: 5 } })]) {
      await button(page).click();
      await page.locator('#marginAmount').fill('10');
      await shut();
      await expect(modal).toHaveCount(0);
      await expect(button(page)).toBeFocused();
    }
    // It does not outlive the view.
    await button(page).click();
    await page.evaluate(() => history.pushState(null, '', 'portfolio.html'));
    await page.evaluate(() => window.dispatchEvent(new PopStateEvent('popstate')));
    await expect(modal).toHaveCount(0);
    expect(await requests(page)).toEqual([]);
  });

  test('only verified settlement assets of six decimals are offered', async ({ page, open }) => {
    await load(page, open, {
      [ID.USDCe]: BRIDGED, [USDT]: ['tether.example', 'USDT', 'Dollar', 6, true, false], [USDC]: ['circle.example', 'USDC', 'Dollar', 6, true, false],
      [SPOOF]: ['spoof.example', 'USDC', 'Dollar', 6, false, false], [COARSE]: ['coarse.example', 'USDC', 'Dollar', 8, true, false],
    });
    await button(page).click();
    const options = page.locator('#marginAsset option');
    await expect(options).toHaveText(['USDC · circle.example', 'USDT · tether.example', 'USDC.e · bridge.sequentia.io']);
    expect(await options.evaluateAll((all) => all.map((o) => o.value))).toEqual([USDC, USDT, ID.USDCe]);
    // Each is counted against what the wallet has of it.
    await page.locator('#marginAmount').fill('5');
    await expect(page.locator('#marginEstimate')).toContainText('This is more USDC than your wallet has.');
    await page.locator('#marginAsset').selectOption(ID.USDCe);
    await page.locator('#marginGo').click();
    await expect.poll(() => requests(page)).toEqual([{ method: 'openPerpAccount', params: { asset: ID.USDCe, amount: '5000000' } }]);
  });

  for (const [name, entries] of [['missing from the registry', {}], ['unverified', { [ID.USDCe]: registry[ID.USDCe], [SPOOF]: ['sequentia.io', 'USDC', 'Dollar', 6, false, false] }]]) {
    test(`with its asset ${name}, nothing can be sent`, async ({ page, open }) => {
      await load(page, open, entries);
      await button(page).click();
      await expect(page.locator('#marginEstimate')).toContainText('No verified settlement asset is available for this right now.');
      await expect(page.locator('#marginAsset')).toBeDisabled();
      await expect(page.locator('#marginAmount')).toBeDisabled();
      await expect(page.locator('#marginGo')).toBeDisabled();
      await expect(page.locator('#marginCancel')).toBeFocused();
      await page.locator('#marginCancel').click();
      expect(await requests(page)).toEqual([]);
    });
  }
});

// ---- what the wallet refuses ----
for (const [name, account, method] of [['opening an account', null, 'openPerpAccount'], ['moving margin', perpAccount, 'splicePerpAccount']]) {
  const ask = async (page) => {
    await button(page).click();
    await page.locator('#marginAmount').fill('10');
    await page.locator('#marginGo').click();
  };
  test.describe(`${name}, declined in the wallet`, () => {
    test.use({ wallet: perps(account, { refusals: { [method]: DECLINED } }) });
    test('says so and can be asked again', async ({ page, open }) => {
      await load(page, open);
      await ask(page);
      await expect(page.locator('#fStatus')).toHaveText('You declined in the wallet. Nothing was changed.');
      await expect(page.locator('#fStatus')).toHaveClass('status err');
      await expect(button(page)).toBeEnabled();
      await expect(button(page)).toHaveText(account ? 'Adjust margin' : 'Open account');
      await ask(page);
      await expect.poll(() => requests(page)).toHaveLength(2);
    });
  });
  test.describe(`${name}, failed in the wallet`, () => {
    test.use({ wallet: perps(account, { refusals: { [method]: 'The wallet could not verify the request.' } }) });
    test('passes the wallet\'s words on', async ({ page, open }) => {
      await load(page, open);
      await ask(page);
      await expect(page.locator('#fStatus')).toHaveText('The wallet could not verify the request.');
      await expect(button(page)).toBeEnabled();
    });
  });
  test.describe(`${name}, answered with no transaction`, () => {
    test.use({ wallet: perps(account, { answers: { [method]: {} } }) });
    test('is not taken for done', async ({ page, open }) => {
      await load(page, open);
      await ask(page);
      await expect(page.locator('#fStatus')).toContainText('The wallet did not say whether this went through.');
      await expect(page.locator('#fStatus')).toHaveClass('status err');
    });
  });
}

// ---- moving margin ----
test.describe('moving margin', () => {
  test.use({ wallet: perps(perpAccount, { then: { splicePerpAccount: { getPerpAccount: { ...perpAccount, settle: { ...perpAccount.settle, balance: '11000000000' } } } } }) });

  test('a deposit and a withdrawal are one request each, and what positions need stays', async ({ page, open }) => {
    await load(page, open);
    await expect(page.locator('#mAvail')).toHaveText('$9,815.00');
    await button(page).click();
    const amount = page.locator('#marginAmount'), go = page.locator('#marginGo'), est = page.locator('#marginEstimate');
    const way = (w) => page.locator(`#marginWays button[data-w="${w}"]`);
    await expect(page.locator('#adjustMarginModal')).toBeVisible();
    await expect(way('deposit')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#marginNow')).toHaveText('$9,815.00');
    await amount.fill('3000');
    await expect(est).toContainText('This is more USDC.e than your wallet has.');
    await amount.fill('1000');
    await expect(page.locator('#marginAfter')).toHaveText('$10,815.00');
    // The same amount, the other way.
    await way('withdraw').click();
    await expect(way('withdraw')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#marginHave')).toHaveText('Your account: 10,000.000000 USDC.e');
    await expect(page.locator('#marginAfter')).toHaveText('$8,815.00');
    await amount.fill('10000.000001');
    await expect(est).toContainText('Your account holds 10,000.000000 USDC.e.');
    await expect(go).toBeDisabled();
    await amount.fill('9815.000001');
    await expect(est).toContainText('Your positions need this margin.');
    await expect(go).toBeDisabled();
    await amount.fill('9815');
    await expect(go).toBeEnabled();
    expect((await page.locator('body').innerText()).match(RAIL_WORDS) || []).toEqual([]);
    await way('deposit').click();
    await amount.fill('1000');
    await go.click();
    await expect(page.locator('#adjustMarginModal')).toHaveCount(0);
    await expect(page.locator('#fStatus')).toHaveText('1,000.000000 USDC.e is being added to your margin.');
    await expect(page.locator('#mAvail')).toHaveText('$10,815.00');

    await button(page).click();
    await way('withdraw').click();
    await amount.fill('0.5');
    await go.click();
    await expect(page.locator('#fStatus')).toHaveText('0.500000 USDC.e is on its way to your wallet.');
    expect(await requests(page)).toEqual([
      { method: 'splicePerpAccount', params: { direction: 'deposit', asset: ID.USDCe, amount: '1000000000' } },
      { method: 'splicePerpAccount', params: { direction: 'withdraw', asset: ID.USDCe, amount: '500000' } },
    ]);
  });

  test('cancelled, it asks nothing', async ({ page, open }) => {
    await load(page, open);
    await button(page).click();
    await page.locator('#marginAmount').fill('10');
    await page.locator('#marginCancel').click();
    await expect(page.locator('#adjustMarginModal')).toHaveCount(0);
    expect(await requests(page)).toEqual([]);
  });

  test('an asset the account does not settle in is not offered', async ({ page, open }) => {
    await load(page, open, { [USDT]: ['tether.example', 'USDT', 'Dollar', 6, true, false] });
    await button(page).click();
    await expect(page.locator('#marginEstimate')).toContainText('No verified settlement asset is available for this right now.');
    await expect(page.locator('#marginGo')).toBeDisabled();
  });

  test('with no prices, margin positions may need is not withdrawn', async ({ page, open }) => {
    await page.route('**/v1/perp/**', (route) => route.fulfill({ json: {} }));
    await withRegistry(page);
    await open(PAGE);
    await expect(page.locator('#sessionBadge')).toHaveText('Prices unavailable');
    await button(page).click();
    await page.locator('#marginAmount').fill('10');
    await expect(page.locator('#marginGo')).toBeEnabled();
    await page.locator('#marginWays button[data-w="withdraw"]').click();
    await expect(page.locator('#marginEstimate')).toContainText('Your margin cannot be counted right now.');
    await expect(page.locator('#marginGo')).toBeDisabled();
  });

  test('the dialog closes when the account can no longer be read', async ({ page, open }) => {
    await load(page, open);
    await button(page).click();
    await expect(page.locator('#adjustMarginModal')).toBeVisible();
    await page.evaluate(() => { window.walletAnswers.getPerpAccount = {}; });
    await expect(page.locator('#adjustMarginModal')).toHaveCount(0, { timeout: 15_000 });
    await expect(button(page)).toBeHidden();
  });
});

test.describe('390 pixels wide', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  for (const [id, account] of [['openAccountModal', null], ['adjustMarginModal', perpAccount]]) {
    test.describe(id, () => {
      test.use({ wallet: perps(account) });
      test('the ticket and the dialog fit', async ({ page, open }) => {
        await load(page, open);
        await page.locator('#phBuy').tap();
        await expect(page.locator('#ticketCard')).toHaveClass(/\bopen\b/);
        await button(page).tap();
        await page.locator('#marginAmount').fill('10');
        const dialog = await box(page.locator(`#${id} .cm-dialog`));
        expect(dialog.left).toBeGreaterThanOrEqual(0);
        expect(dialog.right).toBeLessThanOrEqual(390);
        await expect(page.locator('#marginGo')).toBeInViewport();
        await expectNoSidewaysScroll(page);
      });
    });
  }
});
