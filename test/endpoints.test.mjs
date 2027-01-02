import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_ENDPOINTS,
  ENDPOINTS_STORAGE_KEY,
  CONNECTOR_STORAGE_KEY,
  LOCAL_URL_STORAGE_KEY,
  MIN_BITCOIN_ENDPOINTS,
  validateEndpointUrl,
  canonicalPeerHost,
  isLoopbackEndpoint,
  parseEndpointList,
  readStoredProfile,
  resolveEndpoints,
  saveEndpointSettings,
  resetEndpointSettings,
  onEndpointsChange,
  fetchFromEndpoints,
  fetchJsonFromEndpoints,
} from '../shared/endpoints.js';
import { detectNetwork, loadMeta, assetMeta, priceUsd, currentNetwork } from '../shared/meta.js';
import { MOUNTS, mountUrls, markets, orderbook } from '../shared/book.js';

function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

test('DEFAULT_ENDPOINTS use only verified real domains (zero unowned placeholder domains) and default verifyBeforeSwap to true', () => {
  const allowedHosts = new Set([
    'sequentiatestnet.com',
    'sequentia.io',
    'mempool.space',
    'blockstream.info',
  ]);

  for (const [netName, isTestnet] of [['testnet', true], ['mainnet', false]]) {
    const storage = createMemoryStorage();
    const resolved = resolveEndpoints({
      isTestnet,
      loc: { hostname: 'ipfs.example', origin: 'https://ipfs.example', search: '' },
      storage,
      windowConfig: null,
      netOverride: null,
    });

    assert.equal(resolved.isTestnet, isTestnet, netName);
    assert.equal(resolved.isLocalEsplora, false, netName);
    assert.equal(resolved.verifyBeforeSwap, true, `${netName} verifyBeforeSwap defaults to true`);
    assert.ok(resolved.sequentiaEsplora.length >= 1, `${netName} Sequentia default present`);
    assert.ok(resolved.bitcoinEsplora.length >= MIN_BITCOIN_ENDPOINTS, `${netName} Bitcoin >= 2`);
    assert.ok(resolved.relays.length >= 1, `${netName} relays present`);

    const btcHosts = new Set(resolved.bitcoinEsplora.map(canonicalPeerHost));
    assert.equal(btcHosts.size, resolved.bitcoinEsplora.length, `${netName} Bitcoin hosts distinct`);

    for (const url of [...resolved.sequentiaEsplora, ...resolved.bitcoinEsplora, ...resolved.relays]) {
      assert.equal(validateEndpointUrl(url), url);
      assert.ok(url.startsWith('https://'));
      const host = canonicalPeerHost(url);
      assert.ok(allowedHosts.has(host), `unexpected unverified default host: ${host}`);
    }
  }
});

test('validateEndpointUrl normalizes FQDN trailing dots, duplicate slashes, and percent-escapes while rejecting dangerous URLs', () => {
  assert.equal(validateEndpointUrl('https://esplora.example.org/api/'), 'https://esplora.example.org/api');
  assert.equal(validateEndpointUrl('https://A.COM./%61pi///'), 'https://a.com/api');
  assert.equal(validateEndpointUrl('https://a.com:443/v1//api/'), 'https://a.com/v1/api');
  assert.equal(validateEndpointUrl('  https://dex.example.net:8443/seqob///  '), 'https://dex.example.net:8443/seqob');
  assert.equal(validateEndpointUrl('http://127.0.0.1:3003/api/'), 'http://127.0.0.1:3003/api');
  assert.equal(validateEndpointUrl('http://127.0.0.1:80/api/'), 'http://127.0.0.1/api');
  assert.equal(validateEndpointUrl('http://LOCALHOST.:7419/'), 'http://localhost:7419');
  assert.equal(isLoopbackEndpoint('http://127.0.0.1:7419/api'), true);
  assert.equal(isLoopbackEndpoint('http://localhost.:3000'), true);
  assert.equal(isLoopbackEndpoint('https://esplora.example.org/api'), false);

  const rejected = [
    '',
    '   ',
    null,
    undefined,
    12345,
    '/relative/path',
    'javascript:alert(1)',
    'JAVASCRIPT:fetch("https://evil.example")',
    'data:text/html,<script>alert(1)</script>',
    'blob:https://example.com/123',
    'file:///etc/passwd',
    'ftp://files.example.com/api',
    'ws://127.0.0.1:7419',
    'wss://relay.example.com',
    'http://sequentiatestnet.com/api',
    'http://192.168.1.20:3003/api',
    'http://10.0.0.1:3003/api',
    'http://127.0.0.1.evil.example/api',
    'http://localhost.evil.example/api',
    'https://user:secret@esplora.example.org/api',
    'https://esplora.example.org/api?inject=1',
    'https://esplora.example.org/api#frag',
    'https://esplora.example.org/api/%2f../evil',
    'https://esplora.example.org/api/%00bad',
    'https://esplora.example.org/api\nhttps://evil.example',
    'not a url',
  ];
  for (const bad of rejected) {
    assert.equal(validateEndpointUrl(bad), null, `expected rejection for: ${String(bad)}`);
  }

  const parsed = parseEndpointList([
    'https://a.example/api/',
    'https://A.EXAMPLE./%61pi',
    'https://a.example/v2',
    'javascript:alert(1)',
    'http://evil.example/api',
    'http://127.0.0.1:3003/api/',
  ], { enforceDistinctNonLoopbackHosts: true });
  assert.deepEqual(parsed.urls, ['https://a.example/api', 'http://127.0.0.1:3003/api']);
  assert.deepEqual(parsed.duplicateHosts, ['a.example']);
  assert.deepEqual(parsed.invalid, ['javascript:alert(1)', 'http://evil.example/api']);
});

test('unauthenticated URL query parameters NEVER override localStorage, checkpoints, network, or local port', () => {
  const storage = createMemoryStorage();
  saveEndpointSettings({
    network: 'testnet',
    sequentiaEsplora: ['https://trusted-seq.user.test/api'],
    bitcoinEsplora: ['https://trusted-btc1.user.test/api', 'https://trusted-btc2.user.test/api'],
    relays: ['https://trusted-relay.user.test'],
    bitcoinCheckpoint: { height: 169000, hash: '11'.repeat(32) },
  }, { storage });

  const resolved = resolveEndpoints({
    loc: {
      hostname: 'sequentiatestnet.com',
      origin: 'https://sequentiatestnet.com',
      search: '?network=mainnet&seqEsplora=https://evil.attacker.test/api&btcEsplora=https://evil-btc.attacker.test/api&relays=https://evil-relay.attacker.test&btcCheckpoint=1:' + 'ff'.repeat(32) + '&local=9999',
    },
    storage,
    windowConfig: null,
    netOverride: null,
  });

  assert.equal(resolved.isTestnet, true);
  assert.deepEqual(resolved.sequentiaEsplora, ['https://trusted-seq.user.test/api']);
  assert.deepEqual(resolved.bitcoinEsplora, ['https://trusted-btc1.user.test/api', 'https://trusted-btc2.user.test/api']);
  assert.deepEqual(resolved.relays, ['https://trusted-relay.user.test']);
  assert.deepEqual(resolved.bitcoinCheckpoint, { height: 169000, hash: '11'.repeat(32) });
});

test('downloadsUrl is pinned to canonical network URLs and never derived from third-party relays, and currentNetwork updates live', () => {
  const prevStorage = globalThis.localStorage;
  const storage = createMemoryStorage();
  globalThis.localStorage = storage;
  try {
    saveEndpointSettings({
      network: 'testnet',
      relays: ['https://third-party-relay.example'],
    }, { storage });

    const testNet = detectNetwork({ hostname: 'ipfs.example', origin: 'https://ipfs.example', search: '' }, null, storage);
    assert.equal(testNet.base, 'https://third-party-relay.example');
    assert.equal(testNet.downloadsUrl, 'https://sequentiatestnet.com/download/');
    assert.equal(currentNetwork().downloadsUrl, 'https://sequentiatestnet.com/download/');
    assert.equal(currentNetwork().faucetUrl, '/faucet');

    saveEndpointSettings({
      network: 'mainnet',
      relays: ['https://third-party-relay.example'],
    }, { storage });

    const mainNet = detectNetwork({ hostname: 'ipfs.example', origin: 'https://ipfs.example', search: '' }, null, storage);
    assert.equal(mainNet.downloadsUrl, 'https://sequentia.io/download/');
    assert.equal(currentNetwork().downloadsUrl, 'https://sequentia.io/download/');
    assert.equal(currentNetwork().faucetUrl, null);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('custom localStorage overrides enforce distinct peer hostnames and fail closed with zero fallback', () => {
  const storage = createMemoryStorage();
  const events = [];
  const unsub = onEndpointsChange((ep) => events.push(ep));
  try {
    // Reject duplicate non-loopback hostnames even with different paths, ports, FQDN trailing dots, or %61pi:
    assert.throws(
      () => saveEndpointSettings({
        sequentiaEsplora: [
          'https://same-host.custom.test/peer1',
          'https://SAME-HOST.custom.test./peer2',
          'https://third-host.custom.test/api',
        ],
      }, { storage }),
      /duplicate peer hostname "same-host\.custom\.test"/,
    );

    assert.throws(
      () => saveEndpointSettings({
        sequentiaEsplora: ['https://only-one.custom.test/api', 'https://only-two.custom.test/api'],
      }, { storage, requireQuorumCounts: true }),
      /at least 3 independent hostnames/,
    );

    saveEndpointSettings({
      network: 'testnet',
      sequentiaEsplora: [
        'https://seq-a.custom.test/api/',
        'https://seq-b.custom.test/api',
        'https://seq-c.custom.test/api',
      ],
      bitcoinEsplora: [
        'https://btc-a.custom.test/api',
        'https://btc-b.custom.test/api/',
      ],
      relays: ['https://relay-only.custom.test/'],
      bitcoinCheckpoint: { height: 140000, hash: '00'.repeat(32), bits: 0x1d00ffff },
      verifyBeforeSwap: true,
    }, { storage, requireQuorumCounts: true });

    assert.equal(events.length, 1);

    const resolved = resolveEndpoints({
      loc: { hostname: 'ipfs.dweb.link', origin: 'https://ipfs.dweb.link', search: '' },
      storage,
      windowConfig: null,
      netOverride: null,
    });
    assert.deepEqual(resolved.sequentiaEsplora, [
      'https://seq-a.custom.test/api',
      'https://seq-b.custom.test/api',
      'https://seq-c.custom.test/api',
    ]);
    assert.deepEqual(resolved.bitcoinEsplora, [
      'https://btc-a.custom.test/api',
      'https://btc-b.custom.test/api',
    ]);
    assert.deepEqual(resolved.relays, ['https://relay-only.custom.test']);
    assert.deepEqual(resolved.bitcoinCheckpoint, { height: 140000, hash: '00'.repeat(32), bits: 0x1d00ffff });

    // Poisoned localStorage with all-invalid URLs fails closed to [] rather than falling back to defaults.
    storage.setItem(ENDPOINTS_STORAGE_KEY, JSON.stringify({
      relays: ['javascript:alert(1)', 'http://remote-cleartext.example'],
    }));
    const poisoned = resolveEndpoints({
      loc: { hostname: 'sequentiatestnet.com', origin: 'https://sequentiatestnet.com', search: '' },
      storage,
    });
    assert.deepEqual(poisoned.relays, []);

    resetEndpointSettings({ storage });
    const afterResetMain = resolveEndpoints({
      loc: { hostname: 'mirror.example', origin: 'https://mirror.example', search: '' },
      storage,
      windowConfig: null,
      netOverride: null,
    });
    assert.deepEqual(afterResetMain.relays, DEFAULT_ENDPOINTS.mainnet.relays);
  } finally {
    unsub();
  }
});

test('loopback Esplora endpoints set isLocalEsplora (quorum=1) regardless of connector, and sequentia-connect never synthesizes :7419/api', () => {
  // 1. Selecting sequentia-connect (`local` connector on :7419) without a loopback Esplora
  // must NOT invent fake :7419/api or :7419/bitcoin/api URLs:
  const daemonOnlyStorage = createMemoryStorage({
    [CONNECTOR_STORAGE_KEY]: 'local',
    [LOCAL_URL_STORAGE_KEY]: 'http://127.0.0.1:7419',
  });
  const daemonOnly = resolveEndpoints({
    loc: { hostname: 'sequentiatestnet.com', origin: 'https://sequentiatestnet.com', search: '' },
    storage: daemonOnlyStorage,
  });
  assert.equal(daemonOnly.localConnectorActive, true);
  assert.equal(daemonOnly.localDaemonUrl, 'http://127.0.0.1:7419');
  assert.equal(daemonOnly.isLocalEsplora, false);
  assert.deepEqual(daemonOnly.sequentiaEsplora, DEFAULT_ENDPOINTS.testnet.sequentiaEsplora);
  assert.deepEqual(daemonOnly.bitcoinEsplora, DEFAULT_ENDPOINTS.testnet.bitcoinEsplora);
  assert.ok(!daemonOnly.sequentiaEsplora.some((u) => u.includes('7419')));
  assert.ok(!daemonOnly.bitcoinEsplora.some((u) => u.includes('7419')));

  // 2. Configuring loopback Esplora URLs (even when using browser extension or web wallet!)
  // activates `isLocalEsplora: true` (`quorum = 1`) and overrides remote peers:
  const localEsploraStorage = createMemoryStorage({
    [CONNECTOR_STORAGE_KEY]: 'extension',
    [ENDPOINTS_STORAGE_KEY]: JSON.stringify({
      sequentiaEsplora: ['http://127.0.0.1:3003/api', 'https://remote-ignored.example/api'],
      bitcoinEsplora: ['http://localhost:3004/api', 'https://btc-remote-ignored.example/api'],
    }),
  });
  const localEsplora = resolveEndpoints({
    loc: { hostname: 'ipfs.example', origin: 'https://ipfs.example', search: '' },
    storage: localEsploraStorage,
  });
  assert.equal(localEsplora.isLocalEsplora, true);
  assert.deepEqual(localEsplora.localEsplora, { sequentia: true, bitcoin: true });
  assert.deepEqual(localEsplora.sequentiaEsplora, ['http://127.0.0.1:3003/api']);
  assert.deepEqual(localEsplora.bitcoinEsplora, ['http://localhost:3004/api']);
  assert.equal(localEsplora.quorum.sequentia, 1);
  assert.equal(localEsplora.quorum.bitcoin, 1);
});

test('custom endpoints have failover across HTTP errors and 200 HTML pages, attach timeout signals, and NEVER fall back to unconfigured origins', async () => {
  const prevStorage = globalThis.localStorage;
  const storage = createMemoryStorage({
    [ENDPOINTS_STORAGE_KEY]: JSON.stringify({
      relays: [
        'https://relay-down.custom.test',
        'https://relay-html-captive.custom.test',
        'https://relay-up.custom.test',
      ],
    }),
  });
  globalThis.localStorage = storage;

  const requestedUrls = [];
  const seenSignals = [];
  const customAsset = 'aa'.repeat(32);
  const mockFetch = async (url, init = {}) => {
    requestedUrls.push(url);
    seenSignals.push(Boolean(init && init.signal));
    if (url.startsWith('https://relay-down.custom.test')) {
      return { ok: false, status: 503, async json() { return {}; } };
    }
    // Simulate an IPFS gateway / captive proxy returning HTTP 200 OK with an HTML page!
    if (url.startsWith('https://relay-html-captive.custom.test')) {
      return {
        ok: true,
        status: 200,
        headers: { get: (h) => (h.toLowerCase() === 'content-type' ? 'text/html; charset=utf-8' : null) },
        async json() { throw new SyntaxError('Unexpected token < in JSON'); },
      };
    }
    if (url === 'https://relay-up.custom.test/registry/index.minimal.json') {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        async json() { return { [customAsset]: ['custom.test', 'CST', 'Custom Asset', 8, 1, 0] }; },
      };
    }
    if (url === 'https://relay-up.custom.test/prices') {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        async json() { return { CST: 4.5 }; },
      };
    }
    if (url === 'https://relay-up.custom.test/seqob/v1/markets') {
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        async json() {
          return {
            markets: [{
              pair: { base_asset: customAsset, quote_asset: 'BTC', confidential: false },
              best_bid: 100,
              best_ask: 105,
              last_price: 102,
              n_orders: 3,
            }],
          };
        },
      };
    }
    if (url.includes('/orderbook')) {
      return { ok: true, status: 200, async json() { return { offers: [], statuses: [] }; } };
    }
    throw new Error('Unexpected fetch URL: ' + url);
  };

  try {
    assert.equal(MOUNTS.chain, 'https://relay-down.custom.test/seqob');
    assert.deepEqual(mountUrls('chain'), [
      'https://relay-down.custom.test/seqob',
      'https://relay-html-captive.custom.test/seqob',
      'https://relay-up.custom.test/seqob',
    ]);

    await loadMeta({ fetchFn: mockFetch });
    assert.equal(assetMeta(customAsset).ticker, 'CST');

    const mkts = await markets('chain', { fetchFn: mockFetch });
    assert.equal(mkts.length, 1);
    assert.equal(mkts[0].nOrders, 3);
    assert.ok(seenSignals.every(Boolean), 'every endpoint fetch includes an AbortSignal timeout');

    const book = await orderbook('chain', customAsset, 'BTC', { fetchFn: mockFetch });
    assert.deepEqual(book, []);

    // Also verify a 200 OK non-JSON body without Content-Type header fails over cleanly:
    let nonJsonAttempts = 0;
    const recovered = await fetchJsonFromEndpoints(
      ['https://bad-json.custom.test', 'https://good-json.custom.test'],
      '/v1/ping',
      {},
      async (u) => {
        nonJsonAttempts++;
        if (u.startsWith('https://bad-json.custom.test')) {
          return { ok: true, status: 200, async json() { throw new SyntaxError('Unexpected token <'); } };
        }
        return { ok: true, status: 200, async json() { return { ok: true }; } };
      },
    );
    assert.deepEqual(recovered, { ok: true });
    assert.equal(nonJsonAttempts, 2);

    // When all custom relays fail, fail closed with ZERO requests to sequentiatestnet.com or sequentia.io:
    const failingUrls = [];
    const alwaysDownFetch = async (url) => {
      failingUrls.push(url);
      return { ok: false, status: 502, async json() { return {}; } };
    };
    await assert.rejects(markets('chain', { fetchFn: alwaysDownFetch }), /HTTP 502/);
    await assert.rejects(
      fetchFromEndpoints(['https://relay-only.custom.test'], '/v1/markets', {}, alwaysDownFetch),
      /HTTP 502/,
    );

    for (const u of [...requestedUrls, ...failingUrls]) {
      assert.ok(!u.includes('sequentiatestnet.com'), `unexpected hardcoded origin contacted: ${u}`);
      assert.ok(!u.includes('sequentia.io'), `unexpected hardcoded origin contacted: ${u}`);
    }
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('per-network endpoint profiles & checkpoints stay isolated across network switches, meta caches reset, downloadsUrl ignores override, and localhost relay failover is preserved', async () => {
  const prevStorage = globalThis.localStorage;
  const storage = createMemoryStorage();
  globalThis.localStorage = storage;

  const tAsset = 'ab'.repeat(32);
  const mAsset = 'cd'.repeat(32);

  try {
    // 1. downloadsUrl is unconditionally pinned per network, even if window.SEQ_NET_CONFIG passes downloadsUrl:
    const pinnedTest = detectNetwork(
      { hostname: 'ipfs.example', origin: 'https://ipfs.example', search: '' },
      { isTestnet: true, downloadsUrl: 'https://evil-phish.attacker.test/download/' },
      storage,
    );
    assert.equal(pinnedTest.downloadsUrl, 'https://sequentiatestnet.com/download/');

    const pinnedMain = detectNetwork(
      { hostname: 'ipfs.example', origin: 'https://ipfs.example', search: '' },
      { isTestnet: false, downloadsUrl: 'https://evil-phish.attacker.test/download/' },
      storage,
    );
    assert.equal(pinnedMain.downloadsUrl, 'https://sequentia.io/download/');

    // 2. Save custom testnet profile (including loopback primary relay + remote backup relay + testnet4 checkpoint):
    saveEndpointSettings({
      network: 'testnet',
      sequentiaEsplora: ['https://seq-testnet.user.test/api'],
      bitcoinEsplora: ['https://btc-t1.user.test/api', 'https://btc-t2.user.test/api'],
      relays: ['http://127.0.0.1:8080', 'https://relay-testnet-backup.user.test'],
      bitcoinCheckpoint: { height: 169_000, hash: 'aa'.repeat(32) },
    }, { storage });

    const resolvedTest = resolveEndpoints({
      loc: { hostname: 'localhost', origin: 'http://localhost:8080', search: '' },
      storage,
    });
    assert.equal(resolvedTest.isTestnet, true);
    // Sequential relay failover list MUST preserve remote backup behind localhost primary:
    assert.deepEqual(resolvedTest.relays, [
      'http://127.0.0.1:8080',
      'https://relay-testnet-backup.user.test',
    ]);
    assert.deepEqual(resolvedTest.bitcoinCheckpoint, { height: 169_000, hash: 'aa'.repeat(32) });

    // Load testnet REGISTRY & PRICES:
    await loadMeta({
      fetchFn: async (url) => {
        if (url.endsWith('/registry/index.minimal.json')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            async json() { return { [tAsset]: ['testnet.org', 'TSTA', 'Test Asset', 8, 1, 0] }; },
          };
        }
        if (url.endsWith('/prices')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            async json() { return { TSTA: 2.5 }; },
          };
        }
        return { ok: false, status: 404 };
      },
    });
    assert.equal(assetMeta(tAsset).verified, true);
    assert.equal(priceUsd(tAsset), 2.5);

    // 3. Switch to mainnet WITHOUT specifying mainnet endpoints -> must resolve clean mainnet defaults
    //    with bitcoinCheckpoint === null (never carrying over testnet endpoints or testnet4 checkpoint!)
    //    and must clear stale testnet REGISTRY & PRICES caches:
    saveEndpointSettings({ network: 'mainnet' }, { storage });

    const resolvedMain = resolveEndpoints({
      loc: { hostname: 'sequentiatestnet.com', origin: 'https://sequentiatestnet.com', search: '' },
      storage,
    });
    assert.equal(resolvedMain.isTestnet, false);
    assert.deepEqual(resolvedMain.sequentiaEsplora, DEFAULT_ENDPOINTS.mainnet.sequentiaEsplora);
    assert.deepEqual(resolvedMain.bitcoinEsplora, DEFAULT_ENDPOINTS.mainnet.bitcoinEsplora);
    assert.deepEqual(resolvedMain.relays, DEFAULT_ENDPOINTS.mainnet.relays);
    assert.equal(resolvedMain.bitcoinCheckpoint, null);
    assert.equal(readStoredProfile('testnet', storage).bitcoinCheckpoint.height, 169_000);

    // Stale testnet REGISTRY & PRICES were cleared immediately on network switch:
    assert.equal(assetMeta(tAsset).verified, false);
    assert.equal(priceUsd(tAsset), null);

    // Load mainnet REGISTRY & PRICES, then save custom mainnet profile:
    saveEndpointSettings({
      network: 'mainnet',
      sequentiaEsplora: ['https://seq-mainnet.user.test/api'],
      bitcoinEsplora: ['https://btc-m1.user.test/api', 'https://btc-m2.user.test/api'],
      relays: ['https://relay-mainnet.user.test'],
      bitcoinCheckpoint: { height: 880_000, hash: 'bb'.repeat(32) },
    }, { storage });
    await loadMeta({
      fetchFn: async (url) => {
        if (url.endsWith('/registry/index.minimal.json')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            async json() { return { [mAsset]: ['mainnet.org', 'MNA', 'Main Asset', 8, 1, 0] }; },
          };
        }
        if (url.endsWith('/prices')) {
          return {
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            async json() { return { MNA: 99 }; },
          };
        }
        return { ok: false, status: 404 };
      },
    });
    assert.equal(assetMeta(mAsset).verified, true);
    assert.equal(priceUsd(mAsset), 99);

    // 4. Switch back to testnet -> saved testnet profile & checkpoint 169_000 are still intact,
    //    and mainnet REGISTRY & PRICES are cleared:
    saveEndpointSettings({ network: 'testnet' }, { storage });
    const backToTest = resolveEndpoints({
      loc: { hostname: 'mirror.example', origin: 'https://mirror.example', search: '' },
      storage,
    });
    assert.equal(backToTest.isTestnet, true);
    assert.deepEqual(backToTest.sequentiaEsplora, ['https://seq-testnet.user.test/api']);
    assert.deepEqual(backToTest.bitcoinCheckpoint, { height: 169_000, hash: 'aa'.repeat(32) });
    assert.equal(assetMeta(mAsset).verified, false);
    assert.equal(priceUsd(mAsset), null);

    // Per-network reset clears only testnet while keeping mainnet intact:
    resetEndpointSettings({ storage, network: 'testnet' });
    assert.equal(readStoredProfile('testnet', storage), null);
    assert.equal(readStoredProfile('mainnet', storage).bitcoinCheckpoint.height, 880_000);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('stale in-flight loadMeta response resolving after network switch is discarded', async () => {
  const storage = createMemoryStorage();
  const prevStorage = globalThis.localStorage;
  globalThis.localStorage = storage;

  const tAsset = 'ef'.repeat(32);
  let resolveSlowReg;
  let resolveSlowPrices;

  try {
    saveEndpointSettings({
      network: 'testnet',
      relays: ['https://slow-testnet.user.test'],
    }, { storage });

    const slowLoad = loadMeta({
      endpoints: resolveEndpoints({ loc: { hostname: 'mirror.example', origin: 'https://mirror.example', search: '' }, storage }),
      fetchFn: (url) => new Promise((resolve) => {
        if (url.endsWith('/registry/index.minimal.json')) {
          resolveSlowReg = () => resolve({
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            async json() { return { [tAsset]: ['testnet.example', 'FAKE', 'Stale Testnet', 8, 1, 0] }; },
          });
        } else {
          resolveSlowPrices = () => resolve({
            ok: true,
            status: 200,
            headers: { get: () => 'application/json' },
            async json() { return { FAKE: 1234 }; },
          });
        }
      }),
    });

    // Switch to mainnet while the testnet fetch is still in flight:
    saveEndpointSettings({
      network: 'mainnet',
      relays: ['https://fast-mainnet.user.test'],
    }, { storage });

    // Now resolve the stale testnet responses:
    resolveSlowReg();
    resolveSlowPrices();
    await slowLoad;

    assert.equal(assetMeta(tAsset).verified, false);
    assert.equal(priceUsd(tAsset), null);
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test('JSON failover: a 404 is the answer only when every endpoint asked gave one', async () => {
  const list = ['https://a.example', 'https://b.example', 'https://c.example'];
  const ask = (...answers) => fetchJsonFromEndpoints(list.slice(0, answers.length), '/x', {}, async (url) => {
    const a = answers[list.indexOf(new URL(url).origin)];
    if (a instanceof Error) throw a;
    return new Response(a === 200 ? '<html>' : '{}', { status: a, headers: { 'content-type': a === 200 ? 'text/html' : 'application/json' } });
  }).then(() => assert.fail('accepted'), (e) => e.status);
  assert.equal(await ask(404, 404, 404), 404);
  for (const other of [503, 429, 200, new Error('timeout')]) {
    for (const answers of [[other, 404, 404], [404, other, 404], [404, 404, other]]) assert.notEqual(await ask(...answers), 404, String(answers));
  }
  // An address that is not one was not asked.
  await assert.rejects(fetchJsonFromEndpoints(['http://plain.example', list[0]], '/x', {}, async () => new Response('', { status: 404 })), { status: 404 });
});
