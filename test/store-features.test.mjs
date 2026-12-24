// Verifies js/store.js treats a failed capability read (tryFeatures() -> null) as
// no change for the SAME account, while clearing stale state on disconnect or account switch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readInto } from '../js/store.js';

test('store.readInto keeps existing features and mode for the same account when reads fail transiently', async () => {
  const acc = { address: 'tex1storetest' };
  const target = {
    account: acc,
    held: {},
    spendable: null,
    arriving: {},
    balancesError: null,
    orders: null,
    ordersError: null,
    features: new Set(['order-no-rest', 'order-post-only']),
    mode: 'developer',
    at: 0,
  };
  const fakeProvider = {
    account: () => acc,
    getBalances: async () => ({ balances: { BTC: '100000' }, spendable: { BTC: '100000' }, arriving: {} }),
    supports: async () => true,
    request: async () => [],
    tryFeatures: async () => null,
    walletMode: async () => null,
  };

  await readInto(target, fakeProvider);
  assert.deepEqual([...target.features].sort(), ['order-no-rest', 'order-post-only'], 'failed capability read must not wipe features for the same account');
  assert.equal(target.mode, 'developer', 'failed walletMode read must not wipe mode for the same account');

  // A genuine empty feature set from a successful read DOES update features.
  fakeProvider.tryFeatures = async () => new Set();
  fakeProvider.walletMode = async () => 'user';
  await readInto(target, fakeProvider);
  assert.deepEqual([...target.features], []);
  assert.equal(target.mode, 'user');
});

test('store.readInto clears previous-account data on non-null account replacement even if new reads fail', async () => {
  const accA = { address: 'tex1accountA' };
  const accB = { address: 'tex1accountB' };
  const target = {
    account: accA,
    held: { BTC: '100000' },
    spendable: { BTC: '100000' },
    arriving: {},
    balancesError: null,
    orders: [{ id: 'a1' }],
    ordersError: null,
    features: new Set(['order-no-rest', 'order-auction']),
    mode: 'developer',
    at: 0,
  };
  const fakeProvider = {
    account: () => accB,
    getBalances: async () => { throw new Error('locked'); },
    supports: async () => false,
    request: async () => [],
    tryFeatures: async () => null,
    walletMode: async () => null,
  };

  await readInto(target, fakeProvider);
  assert.equal(target.account.address, 'tex1accountB');
  assert.deepEqual(target.held, {}, 'account B must not inherit account A balances');
  assert.equal(target.orders, null, 'account B must not inherit account A orders');
  assert.deepEqual([...target.features], [], 'account B must not inherit account A features');
  assert.equal(target.mode, null, 'account B must not inherit account A mode');
});

test('store.readInto discards stale balances/features if account disconnects or switches mid-read', async () => {
  const accA = { address: 'tex1accountA' };
  const accB = { address: 'tex1accountB' };
  const target = {
    account: accA,
    held: { BTC: '100000' },
    spendable: { BTC: '100000' },
    arriving: {},
    balancesError: null,
    orders: [{ id: '1' }],
    ordersError: null,
    features: new Set(['order-no-rest']),
    mode: 'developer',
    at: 0,
  };
  let curAcc = accA;
  const fakeProvider = {
    account: () => curAcc,
    getBalances: async () => {
      curAcc = accB; // replaced mid-read
      return { balances: { BTC: '999999' }, spendable: { BTC: '999999' }, arriving: {} };
    },
    supports: async () => true,
    request: async () => [{ id: 'stale' }],
    tryFeatures: async () => new Set(['order-auction']),
    walletMode: async () => 'developer',
  };

  await readInto(target, fakeProvider);
  assert.equal(target.account.address, 'tex1accountB');
  assert.deepEqual(target.held, {});
  assert.equal(target.orders, null);
  assert.deepEqual([...target.features], []);
  assert.equal(target.mode, null);

  // Disconnect mid-read also clears all account state.
  curAcc = accB;
  target.held = { BTC: '500' };
  target.features = new Set(['order-no-rest']);
  fakeProvider.getBalances = async () => { curAcc = null; return { balances: { BTC: '500' } }; };
  await readInto(target, fakeProvider);
  assert.equal(target.account, null);
  assert.deepEqual(target.held, {});
  assert.deepEqual([...target.features], []);
  assert.equal(target.mode, null);
});
