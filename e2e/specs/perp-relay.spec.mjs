// Perpetuals on the live relay: its makers' quotes are the book, prices or not; a relay without them
// is read as before; and the wallet answers as its SeqDEX hooks do.
import { test, expect, expectNoSidewaysScroll } from '../support/harness.mjs';
import { ID, perpAccount, perpBook, perpMakers, perpQuotes, registry, wallet as holdings } from '../support/fixtures.mjs';

const PAGE = '/perpetuals.html?market=ETH-USD';
const QUOTES = '/seqob/v1/perp/markets/1/quotes', BOOK = '/seqob/v1/perp/market/1/orderbook';
const RAIL_WORDS = /(?<![a-z])(lightning|on[-_]?chain|covenant|leaf|leaves|round|operator|relay|atoms?|lndex|confidential|channels?|mempool|anchor|developer|rails?|htlc|rooms?|forfeit|submarine|maker|taker|quotes?|diagnostics?|seqdex1)(?![a-z])/gi;
const NOT_FOUND = [404, { code: 404, message: 'not found' }];
const railWords = async (page) => (await page.locator('body').innerText()).match(RAIL_WORDS) || [];
const prices = (page, side) => page.locator(`#${side} .row`).evaluateAll((all) => all.map((r) => r.children[0].textContent));
// The relay paths the page asked for, without its host.
function asked(page) {
  const paths = [];
  page.on('request', (r) => { const u = new URL(r.url()); if (u.pathname.includes('/v1/perp/') || u.pathname.endsWith('/v1/locks')) paths.push(`${r.method()} ${u.pathname}`); });
  return paths;
}
async function shown(page) {
  await expect(page.locator('#asks .row').first()).toBeAttached();
  return { asks: await prices(page, 'asks'), bids: await prices(page, 'bids') };
}

test('the book is what the makers quote, and only that is read for it', async ({ page, open }) => {
  const paths = asked(page);
  await open(PAGE);
  const book = await shown(page);
  expect(book.bids[0]).toBe('2,998.50');
  expect(book.asks.at(-1)).toBe('3,001.50');
  expect(paths).toContain('GET ' + QUOTES);
  expect(paths).not.toContain('GET ' + BOOK);
  // The makers, the locks and the crossings are no business of a visitor.
  expect(paths.filter((p) => /makers|locks|cross/.test(p))).toEqual([]);
  expect(await railWords(page)).toEqual([]);
});

test('quotes at one price are one level, and one that ran out is none', async ({ page, open }) => {
  const level = (usd, units) => ({ price: String(usd * 1e8), size: String(units * 1e8) });
  const quotes = perpQuotes(1, { bids: [level(2999, 1)], asks: [level(3001, 1), level(3001, 2), level(3000, 5)] });
  quotes[3].ExpiresAt = 1;
  await page.route('**' + QUOTES, (route) => route.fulfill({ json: { market_id: 1, quotes } }));
  await open(PAGE);
  await expect(page.locator('#asks .row')).toHaveCount(1);
  await expect(page.locator('#asks .row')).toContainText('3,001.00');
  await expect(page.locator('#asks .row')).toContainText('3');
});

test.describe('a relay that serves no quotes', () => {
  test.use({ relayAnswers: { [QUOTES]: NOT_FOUND } });
  test('is asked for its order book, which looks the same', async ({ page, open }) => {
    const paths = asked(page);
    await open(PAGE);
    const book = await shown(page);
    expect([book.bids[0], book.asks.at(-1)]).toEqual(['2,998.50', '3,001.50']);
    expect(paths).toContain('GET ' + BOOK);
    await expect(page.locator('#bookErrBar')).toBeHidden();
    await expect(page.locator('#sessionBadge')).not.toHaveText('Prices unavailable');
  });
});

test.describe('a relay whose view is out of date', () => {
  test.use({ relayAnswers: { [QUOTES]: [503, { code: 503, message: 'current relay view unavailable' }] } });
  test('leaves the book unavailable, in the page\'s own words', async ({ page, open }) => {
    const paths = asked(page);
    await open(PAGE);
    await expect(page.locator('#bookErrBar')).toContainText('Order book unavailable.');
    await expect(page.locator('#asks .row')).toHaveCount(0);
    expect(paths).not.toContain('GET ' + BOOK);
    expect(await railWords(page)).toEqual([]);
  });
});

// The live relay as it is today: makers, quotes and locks, and no prices, candles or trades.
test.describe('a relay of quotes alone', () => {
  test.use({
    wallet: 'perps',
    relayAnswers: Object.fromEntries(['markets', 'market/1/candles', 'market/1/trades', 'market/1/orderbook'].map((p) => ['/seqob/v1/perp/' + p, NOT_FOUND])),
  });
  test('shows the live book, says that prices are unavailable and sends no order', async ({ page, open }) => {
    await open(PAGE);
    const book = await shown(page);
    expect([book.bids[0], book.asks.at(-1)]).toEqual(['2,998.50', '3,001.50']);
    await expect(page.locator('#bookErrBar')).toBeHidden();
    await expect(page.locator('#sessionBadge')).toHaveText('Prices unavailable');
    await expect(page.locator('#lastPrice')).toHaveText('-');
    await page.locator('#fSize').fill('1');
    await expect(page.locator('#fEstimate')).toContainText('Prices are unavailable right now.');
    await expect(page.locator('#fGo')).toBeDisabled();
    expect(await railWords(page)).toEqual([]);
    await expectNoSidewaysScroll(page);
  });
});

// ---- the wallet, answering as its hooks do: an account without a list of orders, `state_seq` beside a
// fill, and a txid for what moves coins ----
const { orders, ...hookAccount } = perpAccount;
const EMPTY = { settle: { ticker: 'USDC', decimals: 6, balance: '0' }, realized_pnl_usd: '0', collateral: [], btc_pledge: null, positions: [] };
const HOOKS = {
  getPerpAccount: hookAccount, placePerpOrder: { filled: '100000000', state_seq: '7' }, splicePerpAccount: { txid: 'd2'.repeat(32) },
  pledgePerpBtc: { txid: 'd3'.repeat(32) }, exitPerpAccount: { txid: 'd4'.repeat(32) },
};
test.describe('the wallet\'s hooks, with an account', () => {
  test.use({ wallet: { mode: 'perps', answers: HOOKS, without: ['cancelPerpOrder'] } });
  test('an order on the live book, a pledge and an exit', async ({ page, open }) => {
    await open(PAGE);
    await expect(page.locator('#mEquity')).toHaveText('$10,200.00');
    await shown(page);
    await page.locator('#fSize').fill('1');
    await page.locator('#fGo').click();
    await expect(page.locator('#fStatus')).toHaveText('Filled 1 ETH in ETH/USD.');
    await page.locator('#pledgeBtn').click();
    await page.locator('#pledgeAmount').fill('0.25');
    await page.locator('#pledgeGo').click();
    await expect(page.locator('#fStatus')).toContainText('0.25000000 BTC is being pledged.');
    await page.locator('#exitBtn').click();
    await expect(page.locator('#fStatus')).toContainText('Exit started.');
    expect((await page.evaluate(() => window.perpRequests)).map((r) => r.method)).toEqual(['placePerpOrder', 'pledgePerpBtc', 'exitPerpAccount']);
    expect(await railWords(page)).toEqual([]);
  });
});

test.describe('the wallet\'s hooks, refusing', () => {
  const words = 'The wallet could not confirm the outcome. Check your wallet before trying again.';
  test.use({ wallet: { mode: 'perps', answers: HOOKS, refusals: { placePerpOrder: words } } });
  test('the wallet\'s sentence is passed on and the order stays in the ticket', async ({ page, open }) => {
    await open(PAGE);
    await shown(page);
    await page.locator('#fSize').fill('1');
    await page.locator('#fGo').click();
    await expect(page.locator('#fStatus')).toContainText(words);
    await expect(page.locator('#fSize')).toHaveValue('1');
  });
});

test.describe('the wallet\'s hooks, with no account yet', () => {
  const USDC = '92'.repeat(32);
  const balances = { ...holdings.balances, total: { ...holdings.balances.total, [ID.USDCe]: '2500000000' }, spendable: { ...holdings.balances.spendable, [ID.USDCe]: '2500000000' } };
  test.use({ wallet: { mode: 'perps', answers: { ...HOOKS, getPerpAccount: EMPTY, getBalances: balances } } });
  const entries = { ...registry, [ID.USDCe]: ['bridge.sequentia.io', 'USDC.e', 'Bridged USDC', 6, true, true], [USDC]: ['circle.example', 'USDC', 'Dollar', 6, true, false] };
  for (const [name, makers, first] of [
    ['in the asset a live maker takes first', perpMakers.map((m) => ({ ...m, SettleAsset: Array(32).fill(0x91) })), ['USDC.e · bridge.sequentia.io', 'USDC · circle.example']],
    ['in the order of the registry with no maker there', [], ['USDC · circle.example', 'USDC.e · bridge.sequentia.io']],
  ]) test(`one opens ${name}`, async ({ page, open }) => {
    await page.route('**/registry/index.minimal.json', (route) => route.fulfill({ json: entries }));
    await page.route('**/v1/perp/makers', (route) => route.fulfill({ json: { makers } }));
    const read = page.waitForResponse('**/v1/perp/makers');
    await open(PAGE);
    await read;
    await shown(page);
    await page.locator('#marginBtn').click();
    await expect(page.locator('#marginAsset option')).toHaveText(first);
    await page.locator('#marginAsset').selectOption(ID.USDCe);
    await page.locator('#marginAmount').fill('5');
    expect(await railWords(page)).toEqual([]);
    await page.locator('#marginGo').click();
    await expect.poll(() => page.evaluate(() => window.perpRequests)).toEqual([{ method: 'openPerpAccount', params: { asset: ID.USDCe, amount: '5000000' } }]);
  });
});
