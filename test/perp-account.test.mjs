// Opening a perpetuals account and moving its margin: when each is offered, which assets it takes,
// and the exact request to the wallet. And the wallet's fee credit, read whole or not at all.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseRegistry, setRegistryForTest, settlementAssets } from '../shared/meta.js';
import { parseAccount } from '../shared/perp-feed.js';
import { MAX_MARGIN_ATOMS, isEmptyAccount, marginAction, marginAssets, walletAtoms, planMargin, vaultActions, planPledge } from '../shared/perp-account.js';
import { parseFeeCredit } from '../js/portfolio-page.js';

const id = (byte) => byte.repeat(32);
const answer = (more = {}) => ({ settle: { ticker: 'USDC', decimals: 6, balance: '0' }, realized_pnl_usd: '0', collateral: [], btc_pledge: null, positions: [], ...more });
const settle = (balance, more) => ({ settle: { ticker: 'USDC', decimals: 6, balance, ...more } });
const asset = { id: id('91'), ticker: 'USDC.e', precision: 6, domain: 'bridge.sequentia.io' };
const ETH = { market_id: 1, size: '100000000', entry_price: '300000000000', entry_funding: '0' };
const feeds = { 1: { id: 1, mark: 300000000000n, twap: 300000000000n, funding: 0n } };
const all = { canOpen: true, canSplice: true };

test('an account is empty only while every part of it is', () => {
  assert.equal(isEmptyAccount(parseAccount(answer())), true);
  for (const more of [settle('1'), { realized_pnl_usd: '-1' }, { btc_pledge: { sats: '50000', credit_active: false } },
    { collateral: [{ market_id: 3, balance: '0', init_bps: 0, maint_bps: 0 }] }, { positions: [ETH] }]) {
    assert.equal(isEmptyAccount(parseAccount(answer(more))), false, JSON.stringify(more));
  }
  const withOrder = { ...parseAccount(answer()), orders: [{ id: 'ord-1' }] };
  assert.equal(isEmptyAccount(withOrder), false);
});

test('open for no account or an empty one, adjust for an active one, and nothing on any doubt', () => {
  const empty = { kind: 'ready', data: parseAccount(answer()) }, active = { kind: 'ready', data: parseAccount(answer(settle('5'))) }, none = { kind: 'unopened', data: null };
  assert.deepEqual([none, empty, active].map((a) => marginAction(a, all)), ['open', 'open', 'adjust']);
  for (const kind of ['none', 'unserved', 'unread']) assert.equal(marginAction({ kind, data: null }, all), null, kind);
  // An account that cannot be opened is not adjusted instead, nor the other way round.
  assert.deepEqual([none, empty, active].map((a) => marginAction(a, { canOpen: false, canSplice: true })), [null, null, 'adjust']);
  assert.deepEqual([none, empty, active].map((a) => marginAction(a, { canOpen: true, canSplice: false })), ['open', 'open', null]);
  assert.deepEqual([none, empty, active].map((a) => marginAction(a)), [null, null, null]);
});

test('settlement assets are verified registry entries of six decimals, and no other', () => {
  setRegistryForTest(parseRegistry({
    [id('01')]: ['bridge.sequentia.io', 'USDC.e', 'Bridged USDC', 6, 1, 1],
    [id('AB')]: ['tether.example', 'USDT', 'Dollar', 6, true, false],
    [id('03')]: ['circle.example', 'USDC', 'Dollar', 6, true, false],
    [id('04')]: ['spoof.example', 'USDC', 'Dollar', 6, false, false],
    [id('05')]: ['coarse.example', 'USDC', 'Dollar', 8, true, false],
    [id('06')]: ['vague.example', 'USDT', 'Dollar', null, true, false],
    [id('07')]: ['sequentia.io', 'USDX', 'Dollar', 6, true, false],
    [id('08')]: ['case.example', 'usdc', 'Dollar', 6, true, false],
    'not-an-id': ['circle.example', 'USDC', 'Dollar', 6, true, false],
  }), {});
  assert.deepEqual(settlementAssets().map((a) => [a.ticker, a.id, a.domain]), [
    ['USDC', id('03'), 'circle.example'], ['USDT', id('ab'), 'tether.example'], ['USDC.e', id('01'), 'bridge.sequentia.io'],
  ]);
  setRegistryForTest({}, {});
  assert.deepEqual(settlementAssets(), []);
});

test('an open account moves margin in the asset it settles in, bridged or not', () => {
  const list = [{ ticker: 'USDC', precision: 6 }, { ticker: 'USDT', precision: 6 }, { ticker: 'USDC.e', precision: 6 }];
  const of = (more) => marginAssets(list, more && parseAccount(answer(more))).map((a) => a.ticker);
  assert.deepEqual(of(null), ['USDC', 'USDT', 'USDC.e']);
  assert.deepEqual(of({}), ['USDC', 'USDT', 'USDC.e']);
  assert.deepEqual(of(settle('5')), ['USDC', 'USDC.e']);
  assert.deepEqual(of(settle('5', { ticker: 'USDC.e' })), ['USDC', 'USDC.e']);
  assert.deepEqual(of(settle('5', { ticker: 'USDT' })), ['USDT']);
  assert.deepEqual(of(settle('5', { decimals: 8 })), []);
});

test('the wallet\'s balance is known or null, never guessed', () => {
  const account = { address: 'a' };
  assert.equal(walletAtoms({ account, spendable: { x: '7' }, held: { x: '9' } }, 'x'), 7n);
  assert.equal(walletAtoms({ account, spendable: {}, held: { x: '9' } }, 'x'), 0n);
  assert.equal(walletAtoms({ account, spendable: null, held: { x: '9' } }, 'x'), 9n);
  assert.equal(walletAtoms({ account, spendable: null, held: { BTC: '9' } }, 'x'), 0n);
  for (const s of [{ account: null, held: { x: '9' } }, { account, held: {} }, { account, held: { x: '9' }, balancesError: 'locked' }, { account, held: { x: '1.5' } }]) assert.equal(walletAtoms(s, 'x'), null);
});

test('a pledge uses Bitcoin on the chain even when spendable has no BTC entry', () => {
  const state = { account: { address: 'a' }, btc: '50000000', held: { BTC: '50000000' }, spendable: {} };
  const have = walletAtoms(state, 'BTC');
  assert.equal(have, 50000000n);
  assert.deepEqual(planPledge({ text: '0.5', have, data: {}, canPledge: true }).params, { sats: '50000000' });
  assert.equal(walletAtoms({ ...state, btc: '0', spendable: { BTC: '50000000' } }, 'BTC'), 0n);
  assert.equal(walletAtoms({ ...state, btc: null }, 'BTC'), have);
  assert.equal(walletAtoms({ ...state, btc: null, held: { x: '1' } }, 'BTC'), null);
});

test('openPerpAccount is asked for with its two fields, in whole atoms', () => {
  const plan = (text, more) => planMargin({ action: 'open', asset, text, ...more });
  const p = plan(' 01000.50 ');
  assert.deepEqual([p.method, p.params, p.after, p.why], ['openPerpAccount', { asset: asset.id, amount: '1000500000' }, 100050000000n, null]);
  assert.deepEqual(plan('0.000001').params, { asset: asset.id, amount: '1' });
  assert.equal(plan('5', { have: 5000000n }).why, null);
  assert.equal(plan(String(MAX_MARGIN_ATOMS / 1000000n)).params.amount, MAX_MARGIN_ATOMS.toString());
  const stops = [
    [plan(''), ''], [plan('  '), ''], [plan('abc'), 'Enter a valid amount.'], [plan('1e3'), 'Enter a valid amount.'], [plan('1,000'), 'Enter a valid amount.'], [plan('-1'), 'Enter a valid amount.'],
    [plan('0'), 'Enter an amount above zero.'], [plan('0.0000001'), 'The amount takes at most 6 decimals.'],
    [plan('5.000001', { have: 5000000n }), 'This is more USDC.e than your wallet has.'], [plan('1', { have: 0n }), 'This is more USDC.e than your wallet has.'],
    [plan(String(MAX_MARGIN_ATOMS / 1000000n + 1n)), 'This amount is too large.'], [plan('1', { asset: null }), 'No verified settlement asset is available for this right now.'],
  ];
  for (const [p, why] of stops) assert.deepEqual([p.why, p.method, p.params], [why, undefined, undefined]);
});

test('splicePerpAccount is asked for with its three fields, and a withdrawal leaves what is needed', () => {
  const held = parseAccount(answer({ ...settle('1000000000'), positions: [ETH] }));   // 1,000 and one ETH at 3,000
  const plan = (direction, text, more) => planMargin({ action: 'adjust', direction, asset, text, data: held, feeds, ...more });
  const into = plan('deposit', '250'), out = plan('withdraw', '250');
  assert.deepEqual([into.method, into.params], ['splicePerpAccount', { direction: 'deposit', asset: asset.id, amount: '250000000' }]);
  assert.deepEqual([out.method, out.params], ['splicePerpAccount', { direction: 'withdraw', asset: asset.id, amount: '250000000' }]);
  assert.equal(into.after - out.after, 50000000000n);
  // To the atom: all that is available goes, and one atom more does not.
  const most = plan('withdraw', '1').after + 100000000n, text = (atoms) => `${atoms / 1000000n}.${String(atoms % 1000000n).padStart(6, '0')}`;
  assert.equal(plan('withdraw', text(most / 100n)).after, 0n);
  assert.match(plan('withdraw', text(most / 100n + 1n)).why, /^Your positions need this margin/);
  assert.equal(plan('withdraw', '1000.000001').why, 'Your account holds 1,000.000000 USDC.e.');
  // The wallet's own balance bounds a deposit and not a withdrawal.
  assert.equal(plan('withdraw', '250', { have: 0n }).why, null);
  assert.equal(plan('deposit', '250', { have: 0n }).why, 'This is more USDC.e than your wallet has.');
  // With no prices a position cannot be counted: margin can be added to it, and not taken.
  assert.deepEqual([plan('deposit', '1', { feeds: null }).method, plan('deposit', '1', { feeds: null }).after], ['splicePerpAccount', null]);
  assert.equal(plan('withdraw', '1', { feeds: null }).why, 'Your margin cannot be counted right now.');
  // With none, there is nothing to price.
  const flat = parseAccount(answer(settle('1000000000')));
  assert.deepEqual([plan('withdraw', '1000', { data: flat, feeds: null }).method, plan('withdraw', '1000', { data: flat, feeds: null }).after], ['splicePerpAccount', 0n]);
});

test('a fee credit is read whole or not at all', () => {
  const good = { asset: 'BTC', creditAsset: id('c7'), availableAtoms: '12', lockedAtoms: '0' };
  assert.deepEqual(parseFeeCredit(good, 'BTC'), { available: 12n, locked: 0n });
  assert.deepEqual(parseFeeCredit({ ...good, asset: id('AB') }, id('ab')), { available: 12n, locked: 0n });
  for (const j of [null, {}, { ...good, asset: ['BTC'] }, { ...good, asset: id('ab') }, { ...good, creditAsset: undefined },
    { ...good, creditAsset: 'bad' }, { ...good, availableAtoms: '-1' }, { ...good, availableAtoms: 12 }, { ...good, lockedAtoms: '1.5' }, { ...good, lockedAtoms: undefined }]) assert.throws(() => parseFeeCredit(j, 'BTC'));
});

test('a new account is offered the assets of live makers first, and every other still', () => {
  const of = (byte, ticker) => ({ id: id(byte), ticker, precision: 6, domain: 'issuer.example' });
  const assets = [of('01', 'USDC'), of('02', 'USDT'), of('03', 'USDC.e')], ids = (list) => list.map((a) => a.id.slice(0, 2));
  const empty = parseAccount(answer()), active = parseAccount(answer(settle('5')));
  for (const data of [null, empty]) {
    assert.deepEqual(ids(marginAssets(assets, data, [{ settleAsset: id('03') }, { settleAsset: id('03') }])), ['03', '01', '02']);
    for (const makers of [null, undefined, [], [{ settleAsset: id('09') }]]) assert.deepEqual(ids(marginAssets(assets, data, makers)), ['01', '02', '03']);
  }
  // An account that is open keeps to what it settles in.
  assert.deepEqual(ids(marginAssets(assets, active, [{ settleAsset: id('02') }])), ['01', '03']);
});

test('pledge and exit require an active account, the vault feature and the respective method', () => {
  const ready = { kind: 'ready', data: parseAccount(answer(settle('1'))) };
  const features = new Set(['perp-vault']), methods = { canPledge: true, canExit: true };
  for (const other of [{ kind: 'unread' }, { kind: 'unopened' }, { kind: 'ready', data: parseAccount(answer()) }]) {
    assert.deepEqual(vaultActions(other, features, methods), {});
  }
  assert.deepEqual(vaultActions(ready, new Set(['perp-btc-pairs']), methods), {});
  assert.equal(vaultActions(ready, features, { canPledge: true }).exit, null);
  assert.deepEqual(vaultActions(ready, features, methods), { canPledge: true, exit: { method: 'exitPerpAccount' } });
});

test('pledge sends only whole satoshis and refuses a second pledge, even after credit expires', () => {
  const data = parseAccount(answer(settle('1')));
  const plan = (text, more) => planPledge({ text, data, canPledge: true, ...more });
  assert.deepEqual(plan('000.00050000'), { sats: 50000n, why: null, method: 'pledgePerpBtc', params: { sats: '50000' } });
  assert.deepEqual(plan('0.12345678').params, { sats: '12345678' });
  for (const text of ['', '0', '-1', '1e-3', '0.00049999', '0.000500001', '21000000.00000001']) assert.equal(plan(text).method, undefined);
  for (const more of [{ have: 49999n }, { data: null }, { canPledge: false }, { data: { ...data, btcPledge: { sats: 50000n, creditActive: false } } }]) {
    assert.equal(plan('0.0005', more).method, undefined);
  }
});
