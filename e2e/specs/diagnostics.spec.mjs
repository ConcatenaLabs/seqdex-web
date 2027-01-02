// The diagnostics of the developer rooms: what the light verifier makes of a funded SEQDEX1 offer, and
// what the live relay serves. They are drawn only while the wallet is in developer mode.
import { readFileSync } from 'node:fs';
import { test, expect, expectDarkChassis, expectNoSidewaysScroll } from '../support/harness.mjs';
import { perpQuotes, registry, wallet as holdings } from '../support/fixtures.mjs';
import { DRIP, fundingTx } from '../support/funding.mjs';

const TX = fundingTx();
const API = 'https://sequentiatestnet.com/api';
const CROSS = '/seqob/v1/perp/cross';
// A whole crossing, as seqobd took it.
const CROSSING = JSON.parse(readFileSync(new URL('../../test/vectors/perp-relay.json', import.meta.url), 'utf8')).cross.request;
const row = (page, key) => page.locator(`#diagRows [data-check="${key}"]`);
const states = (page) => page.locator('#diagRows [data-check]').evaluateAll((all) => Object.fromEntries(all.map((r) => [r.dataset.check, r.querySelector('.pill').textContent])));
// The one Sequentia peer a visitor has, answering for `tx`.
const peer = (page, tx, change = {}) => page.route(API + '/**', (route) => {
  const path = new URL(route.request().url()).pathname.slice('/api'.length);
  const a = { ...tx.answers, ...change }[path];
  return route.fulfill({ status: a === undefined ? 404 : 200, headers: { 'access-control-allow-origin': '*' }, contentType: 'text/plain', body: typeof a === 'string' ? a : JSON.stringify(a ?? null) });
});
async function verify(page, text, drip = '') {
  await page.locator('#diagInput').fill(text);
  await page.locator('#diagDrip').fill(drip);
  await page.locator('#diagRun').click();
  await expect(page.locator('#diagStatus')).not.toHaveText('Checking…');
}

// The rooms ask any wallet for its channels.
for (const wallet of [null, { mode: 'user', answers: { lnChannels: holdings.channels } }]) {
  test.describe(wallet ? 'wallet in user mode' : 'no wallet', () => {
    test.use({ wallet });
    test('there are none, and nothing is asked for them', async ({ page, open }) => {
      const paths = [];
      page.on('request', (r) => paths.push(new URL(r.url()).pathname));
      await open('/rooms.html');
      await expect(page.locator('.tile')).toHaveCount(4);
      await expect(page.locator('#liveChain')).toContainText('15 resting orders');
      await page.waitForLoadState('networkidle');
      await expect(page.locator('#diagnostics')).toHaveCount(0);
      expect(await page.locator('body').innerText()).not.toMatch(/SEQDEX1|diagnostic|drip|quotes/i);
      expect(paths.filter((p) => /\/v1\/perp\/|\/v1\/locks|^\/api\//.test(p))).toEqual([]);
    });
  });
}

test.describe('wallet in developer mode', () => {
  test.use({ wallet: 'developer' });

  test('the panels look like the rooms and leave with the mode', async ({ page, open }) => {
    await page.addInitScript(() => { window.handlers = {}; window.sequentia.on = (name, f) => { (window.handlers[name] ||= []).push(f); }; });
    await open('/rooms.html');
    await expect(page.locator('#diagnostics .room-panel')).toHaveCount(2);
    await expect(page.locator('.tile')).toHaveCount(6);
    await expectDarkChassis(page, '#diagnostics .room-panel');
    await expectNoSidewaysScroll(page);
    expect(await page.locator('#diagnostics').innerText()).not.toMatch(/[\u2013\u2014]/);
    await page.evaluate(() => window.handlers.modeChanged.forEach((f) => f({ mode: 'user' })));
    await expect(page.locator('#diagnostics')).toHaveCount(0);
    await expect(page.locator('.tile')).toHaveCount(4);
    await page.evaluate(() => window.handlers.modeChanged.forEach((f) => f({ mode: 'developer' })));
    await expect(page.locator('#diagnostics .room-panel')).toHaveCount(2);
  });

  test('a funded offer is checked row by row, and what did not run is not called passed', async ({ page, open }) => {
    await peer(page, TX);
    await open('/rooms.html');
    await verify(page, TX.txid, DRIP);
    expect(await states(page)).toEqual({
      inclusion: 'passed', finality: 'not run', transaction: 'passed', disclosure: 'passed', covenant: 'passed', payout: 'passed', policy: 'passed', completion: 'not run',
    });
    await expect(page.locator('#diagStatus')).toHaveText('6 passed, 0 failed, 2 not run.');
    await expect(row(page, 'inclusion')).toContainText('Block 12345, from 1 peer; its Bitcoin anchor 143437 was not checked');
    await expect(row(page, 'disclosure')).toContainText('at 3/2, 5 bps');
    await expectNoSidewaysScroll(page);
    // Without the script that fees pay, the fee is not judged.
    await verify(page, TX.txid);
    await expect(row(page, 'policy').locator('.pill')).toHaveText('not run');
  });

  test('a fault is named by its code', async ({ page, open }) => {
    const short = fundingTx({ value: 1999 });
    await peer(page, short);
    await open('/rooms.html');
    await verify(page, short.txid, DRIP);
    await expect(row(page, 'covenant')).toContainText('SEQDEX1_FUNDING_OUTPUT');
    await expect(row(page, 'covenant').locator('.pill')).toHaveText('failed');
    await expect(page.locator('#diagStatus')).toHaveText('5 passed, 1 failed, 2 not run.');
    await expect(page.locator('#diagStatus')).toHaveClass(/\berr\b/);
  });

  test('another transaction under the same id is refused', async ({ page, open }) => {
    await peer(page, TX, { [`/tx/${TX.txid}/hex`]: fundingTx({ value: 600000 }).hex });
    await open('/rooms.html');
    await verify(page, TX.txid, DRIP);
    await expect(row(page, 'transaction')).toContainText('OFFER_TXID_INVALID');
    expect(await states(page)).toMatchObject({ transaction: 'failed', disclosure: 'not run', covenant: 'not run', payout: 'not run', policy: 'not run' });
  });

  test('a disclosure is read by itself, with no request, and what is neither is refused', async ({ page, open }) => {
    await open('/rooms.html');
    await verify(page, TX.tapscript, DRIP);
    await expect(page.locator('#diagStatus')).toHaveText('3 passed, 0 failed, 5 not run.');
    await verify(page, 'not hex');
    await expect(page.locator('#diagStatus')).toHaveText('Enter a transaction id or a disclosure in hex.');
    await expect(page.locator('#diagRows [data-check]')).toHaveCount(0);
  });

  test('the relay\'s makers, quotes and locks are listed, by market', async ({ page, open }) => {
    await open('/rooms.html');
    await expect(page.locator('#diagMakers h3')).toHaveText('Makers (1)');
    await expect(page.locator('#diagMakers .wrow')).toContainText('2 bps · takes USDC, BTC');
    await expect(page.locator('#diagQuotes h3')).toHaveText('Quotes (24)');
    await expect(page.locator('#diagQuotes .wrow')).toHaveCount(20);
    await expect(page.locator('#diagLocks h3')).toHaveText('Bitcoin locks (1)');
    await expect(page.locator('#diagLocks .wrow')).toContainText('2d' + '1c'.repeat(31) + ':1');
    await page.locator('#diagMarket').selectOption('1');
    await expect(page.locator('#diagQuotes h3')).toHaveText('Quotes (25)');
    await expect(page.locator('#diagQuotes .wrow').first()).toContainText('ETH');
  });

  test('a crossing is checked by the relay, and one with a completed signature is not sent', async ({ page, open }) => {
    const sent = [];
    page.on('request', (r) => { if (r.method() === 'POST') sent.push([new URL(r.url()).pathname, r.postData()]); });
    await open('/rooms.html');
    await page.locator('#diagCross').fill('{"terms":{},"completed_a":[1]}');
    await page.locator('#diagCrossRun').click();
    await expect(page.locator('#diagCrossStatus')).toContainText('Leave the completed signature out.');
    expect(sent).toEqual([]);
    await page.locator('#diagCross').fill('{"terms":{},"note":"x"}');
    await page.locator('#diagCrossRun').click();
    await expect(page.locator('#diagCrossStatus')).toHaveText('A crossing has no field note.');
    expect(sent).toEqual([]);
    await page.locator('#diagCross').fill('{"terms":{"A":{},"B":{}}}');
    await page.locator('#diagCrossRun').click();
    await expect(page.locator('#diagCrossStatus')).toHaveText('The crossing has no Signer in A.');
    expect(sent).toEqual([]);
    const text = CROSSING.replace('"EntryFunding":0', '"EntryFunding": 123456789012345678901234567890');
    expect(text).not.toBe(CROSSING);
    await page.locator('#diagCross').fill(text);
    await page.locator('#diagCrossRun').click();
    await expect(page.locator('#diagCrossStatus')).toHaveText(`The two sides fit (locked). They sign ${'a1'.repeat(32)} and ${'b2'.repeat(32)}.`);
    expect(sent).toEqual([[CROSS, text]]);
  });

  // The site's own wallet door, as the connect menu uses it.
  const door = (page, method, ...args) => page.evaluate(async ([m, a]) => { await (await import('/shared/provider.js'))[m](...a); }, [method, args]);
  const tell = (page, mode) => page.evaluate((m) => window.handlers.modeChanged.forEach((f) => f({ mode: m })), mode);
  const withEvents = (page) => page.addInitScript(() => { window.handlers = {}; window.sequentia.on = (name, f) => { (window.handlers[name] ||= []).push(f); }; });
  const drawn = async (page, yes) => {
    await expect(page.locator('#diagnostics')).toHaveCount(yes ? 1 : 0);
    await expect(page.locator('.tile')).toHaveCount(yes ? 6 : 4);
  };

  for (const [first, then] of [['developer', 'user'], ['user', 'developer']]) {
    test(`a first answer of "${first}" that comes after a change to "${then}" is dropped`, async ({ page, open }) => {
      await withEvents(page);
      await page.addInitScript((mode) => {
        const ask = window.sequentia.request;
        const held = [];
        window.answerModes = () => { const n = held.length; held.splice(0).forEach((f) => f({ mode })); return n; };
        window.sequentia.request = (r) => (r.method === 'getWalletMode' ? new Promise((done) => { held.push(done); }) : ask(r));
      }, first);
      await open('/rooms.html');
      // The page's own listener is the last one in: the one before it is the navigation's.
      await expect.poll(() => page.evaluate(() => (window.handlers.modeChanged || []).length)).toBe(2);
      await tell(page, then);
      await drawn(page, then === 'developer');
      expect(await page.evaluate(() => window.answerModes())).toBeGreaterThan(0);
      await page.evaluate(() => new Promise((r) => { setTimeout(r, 50); }));
      await drawn(page, then === 'developer');
    });
  }

  test('a crossing is not sent by a wallet that left the mode unheard', async ({ page, open }) => {
    const sent = [];
    page.on('request', (r) => { if (r.method() === 'POST') sent.push(r.url()); });
    await open('/rooms.html');
    await page.locator('#diagCross').fill(CROSSING);
    await page.evaluate(() => { window.walletAnswers.getWalletMode = { mode: 'user' }; });
    await page.locator('#diagCrossRun').click();
    await drawn(page, false);
    await page.waitForLoadState('networkidle');
    expect(sent).toEqual([]);
  });

  test('a crossing is not sent on an answer that something newer overtook', async ({ page, open }) => {
    const sent = [];
    page.on('request', (r) => { if (r.method() === 'POST') sent.push(r.url()); });
    await withEvents(page);
    await open('/rooms.html');
    await drawn(page, true);
    await page.locator('#diagCross').fill(CROSSING);
    await page.evaluate(() => {
      const ask = window.sequentia.request;
      window.sequentia.request = (r) => (r.method === 'getWalletMode' ? new Promise((done) => { window.answerMode = () => done({ mode: 'developer' }); }) : ask(r));
    });
    await page.locator('#diagCrossRun').click();
    await expect.poll(() => page.evaluate(() => typeof window.answerMode)).toBe('function');
    // The same mode heard meanwhile: the panels stay, and the older answer still counts for nothing.
    await tell(page, 'developer');
    await page.evaluate(() => window.answerMode());
    await expect(page.locator('#diagCrossStatus')).toHaveText('The wallet changed its mode. Nothing was sent.');
    await drawn(page, true);
    await page.waitForLoadState('networkidle');
    expect(sent).toEqual([]);
  });

  test('a disconnect and another wallet take the panels away, and the wallet brings them back', async ({ page, open }) => {
    await withEvents(page);
    await open('/rooms.html');
    await drawn(page, true);
    await door(page, 'disconnect');
    await drawn(page, false);
    // Nothing the wallet says counts while the site is disconnected from it.
    await tell(page, 'developer');
    await drawn(page, false);
    await door(page, 'choose', 'extension');
    await drawn(page, true);
    // A wallet that is not there says nothing of its mode.
    await door(page, 'choose', 'webwallet');
    await drawn(page, false);
    await tell(page, 'developer');
    await drawn(page, false);
    await door(page, 'choose', 'extension');
    await drawn(page, true);
    await page.evaluate(() => localStorage.setItem('seqdex.connector', 'none'));
    await page.reload();
    await expect(page.locator('#liveChain')).toContainText('resting orders');
    await drawn(page, false);
  });

  test('a maker\'s asset goes by its ticker only when it is verified, and then with its issuer', async ({ page, open }) => {
    const asset = 'bb'.repeat(32);
    for (const [entry, says, not] of [
      [['squat.example', 'USDC', 'Dollar', 6, false, false], 'atoms of bbbbbbbbbbbbbbbb…', 'USDC'],
      [['circle.example', 'USDC', 'Dollar', 6, true, false], 'Reserve 250000 USDC · circle.example', 'atoms'],
    ]) {
      await page.route('**/registry/index.minimal.json', (route) => route.fulfill({ json: { ...registry, [asset]: entry } }));
      await open('/rooms.html');
      const reserve = page.locator('#diagMakers .wrow .sub');
      await expect(reserve).toContainText(says);
      await expect(reserve).not.toContainText(not);
    }
  });

  test('a price longer than a number holds is listed to its last digit', async ({ page, open }) => {
    const body = JSON.stringify({ market_id: 1, quotes: perpQuotes(1, { bids: [{ price: 1, size: 1e8 }], asks: [] }) }).replace('"PriceE8":1,', '"PriceE8":9007199254740993,');
    await page.route('**/v1/perp/markets/1/quotes', (route) => route.fulfill({ contentType: 'application/json', body }));
    await open('/rooms.html');
    await page.locator('#diagMarket').selectOption('1');
    await expect(page.locator('#diagQuotes .wrow').first()).toContainText('$90,071,992.54740993');
  });

  test('an offer in no block yet is read, and counts for nothing', async ({ page, open }) => {
    await peer(page, TX, { [`/tx/${TX.txid}/status`]: { confirmed: false } });
    await open('/rooms.html');
    await verify(page, TX.txid, DRIP);
    expect(await states(page)).toMatchObject({ inclusion: 'failed', transaction: 'passed', disclosure: 'not run', covenant: 'not run', payout: 'not run', policy: 'not run' });
    await expect(row(page, 'disclosure')).toContainText('Not counted, as its transaction is not shown to be in a block.');
  });

  test.describe('on a relay that refuses or serves less', () => {
    test.use({ relayAnswers: {
      [CROSS]: [400, { code: 400, message: 'envelope is for another chain' }],
      '/seqob/v1/perp/makers': [404, { code: 404, message: 'not found' }], '/seqob/v1/locks': [503, { code: 503, message: 'current relay view unavailable' }],
      '/seqob/v1/perp/markets/0/quotes': [200, { market_id: 0, quotes: [] }],
    } });
    test('each part says what it got', async ({ page, open }) => {
      await open('/rooms.html');
      await expect(page.locator('#diagMakers')).toContainText('Not served by this relay.');
      await expect(page.locator('#diagLocks')).toContainText('Unavailable right now.');
      await expect(page.locator('#diagQuotes')).toContainText('None right now.');
      await page.locator('#diagCross').fill(CROSSING);
      await page.locator('#diagCrossRun').click();
      await expect(page.locator('#diagCrossStatus')).toHaveText('envelope is for another chain');
    });
  });

  test.describe('390 pixels wide', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    test('the panels stack and nothing scrolls sideways', async ({ page, open }) => {
      await peer(page, TX);
      await open('/rooms.html');
      await expect(page.locator('#diagQuotes .wrow')).toHaveCount(20);
      await verify(page, TX.txid, DRIP);
      await expectNoSidewaysScroll(page);
      const [a, b] = await page.locator('#diagnostics .room-panel').evaluateAll((all) => all.map((p) => p.getBoundingClientRect().toJSON()));
      expect(b.top).toBeGreaterThanOrEqual(a.bottom);
    });
  });
});
