// The developer rooms, as a visitor without a wallet finds them and as a wallet in developer
// mode does. The leaves and pools rooms draw nothing of themselves but in developer mode.
import { test, expect, expectDarkChassis, expectNoSidewaysScroll } from '../support/harness.mjs';

const ROOM_LINKS = ['Markets', 'Perpetuals', 'Portfolio', 'Rooms', 'LNDEX', 'On-chain DEX', 'Confidential DEX', 'Channels', 'Leaves', 'Pools'];

test.describe('no wallet', () => {
  test('rooms.html lists the four public rooms with their live lines', async ({ page, open }) => {
    await open('/rooms.html');
    await expect(page).toHaveTitle('Rooms · SeqDEX');
    await expect(page.locator('.tile')).toHaveCount(4);
    await expectDarkChassis(page, '.tile');
    await expect(page.locator('#liveLn')).toHaveText('2 live pure-Lightning offers · 1 markets');
    await expect(page.locator('#liveChain')).toHaveText('15 resting orders · 2 markets · 0 cross-chain');
    await expect(page.locator('#liveConf')).toHaveText('1 confidential markets');
    await expect(page.locator('#liveChan')).toHaveText('connect the wallet to see your channels');
    await expect(page.locator('#roomsDownloadLink')).toHaveAttribute('href', 'https://sequentiatestnet.com/download/');
    await expectNoSidewaysScroll(page);
  });

  test('channels.html asks for a wallet and lists what it sells', async ({ page, open }) => {
    await open('/channels.html');
    await expect(page.locator('#chanIntro')).toHaveText('Connect a wallet to trade.');
    await expect(page.locator('#inAsset option')).toHaveText(['BTC (testnet4)', 'tSEQ', 'USDX', 'EURX', 'GOLD', 'OILX']);
    await expect(page.locator('#btnInbound')).toBeEnabled();
    await expectDarkChassis(page, '.panel');
    await expectNoSidewaysScroll(page);
  });

  for (const path of ['/leaves.html', '/pools.html']) {
    test(`${path.slice(1)} draws nothing of its room`, async ({ page, open }) => {
      await open(path);
      await expect(page.locator('#room')).toHaveText('Nothing here without a wallet.');
      await expect(page.locator('#devNav a')).toHaveText(['Markets', 'Perpetuals', 'Portfolio']);
      await expect(page.locator('#room .panel')).toHaveCount(0);
    });
  }
});

test.describe('wallet in developer mode', () => {
  test.use({ wallet: 'developer' });

  test('rooms.html adds the leaves and pools rooms', async ({ page, open }) => {
    await open('/rooms.html');
    await expect(page.locator('#devNav a')).toHaveText(ROOM_LINKS);
    await expect(page.locator('.tile')).toHaveCount(6);
    await expect(page.locator('#tileLeaves')).toBeVisible();
    await expect(page.locator('#tilePools')).toBeVisible();
    await expect(page.locator('#liveChan')).toHaveText('2 of your channels active');
    await expectNoSidewaysScroll(page);
  });

  test('channels.html lists the wallet\'s channels', async ({ page, open }) => {
    await open('/channels.html');
    await expect(page.locator('#chanBody tr')).toHaveCount(2);
    await expect(page.locator('#chanBody tr').nth(1).locator('td')).toHaveText(['USDX', '102x1x0', '500', '1500']);
    await expectNoSidewaysScroll(page);
  });

  test('leaves.html draws its panels, its orders and its operator', async ({ page, open }) => {
    await open('/leaves.html');
    await expect(page).toHaveTitle('Leaves · SeqDEX');
    await expectDarkChassis(page, '.room-panel');
    await expect(page.locator('#room .room-panel')).toHaveCount(9);
    await expect(page.locator('#pOperator')).toContainText('10 min after it builds a round');
    await expect(page.locator('#pLeaves .wrow')).toContainText('USDX');
    await expect(page.locator('#pOrders tr[data-offer] button')).toHaveCount(12);
    await expect(page.locator('#pResting .take.resting')).toHaveCount(1);
    await expect(page.locator('#plSell option')).toHaveText(['tSEQ', 'USDX']);
    await expect(page.locator('#btnRest')).toBeVisible();
    await expect(page.locator('#room .status.err')).toHaveCount(0);
  });

  test('pools.html draws the pool and the clearing round', async ({ page, open }) => {
    await open('/pools.html');
    await expect(page).toHaveTitle('Pools · SeqDEX');
    await expectDarkChassis(page, '.room-panel');
    const [pools, rounds] = [page.locator('.room-panel').nth(0), page.locator('.room-panel').nth(1)];
    await expect(pools.locator('h3')).toHaveText('tSEQ / USDX');
    await expect(pools).toContainText('sells 700 tSEQ');
    await expect(pools).toContainText('pays 150 USDX');
    await expect(rounds.locator('h3')).toHaveText('0.2 USDX per tSEQ');
    await expect(rounds).toContainText('final: its block certified');
    await expectNoSidewaysScroll(page);
  });
});
