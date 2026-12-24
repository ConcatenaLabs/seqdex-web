import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  sanitizeText, detectNetwork, parseRegistry, setRegistryForTest,
  parsePairParam, formatPairParam, assetSupervised, supervisionNote,
  assetMeta, isAssetVerified, policyHex,
} from '../shared/meta.js';
import { rankConnectors } from '../shared/app.js';
import { allocationSlices } from '../js/portfolio-page.js';

const USDX = '2a515539da5e6a60caa7766ecd65bac0c10d15717ddd2088844ba58f4d04b9de';
const EURX = '3a0f9192219db59f8d7f87d93ac6311095dfe1255d149727b87baaa7d2cc71a1';
const UNV = '7fb46511223344556677889900aabbccddeeff0011223344556677889900aabb';

test('sanitizeText strips Unicode bidi overrides, zero-width chars, and control characters', () => {
  assert.equal(sanitizeText('US\u202EDX\u200B\uFEFF\x07', 16), 'USDX');
  assert.equal(sanitizeText('  Gold\u2066  Bar\u2069  ', 48), 'Gold Bar');
  assert.equal(sanitizeText('A'.repeat(40), 16).length, 16);
});

test('detectNetwork distinguishes mainnet SEQ/Bitcoin from testnet tSEQ/Bitcoin testnet4', () => {
  const main = detectNetwork({ hostname: 'sequentia.io', origin: 'https://sequentia.io' }, null);
  assert.equal(main.isTestnet, false);
  assert.equal(main.policyTicker, 'SEQ');
  assert.equal(main.btcName, 'Bitcoin');
  assert.equal(main.faucetUrl, null);
  assert.equal(main.explorerUrl, '/explorer/');

  const testNet = detectNetwork({ hostname: 'sequentiatestnet.com', origin: 'https://sequentiatestnet.com' }, null);
  assert.equal(testNet.isTestnet, true);
  assert.equal(testNet.policyTicker, 'tSEQ');
  assert.equal(testNet.btcName, 'Bitcoin testnet4');
  assert.equal(testNet.faucetUrl, '/faucet');
});

test('parseRegistry, ?pair= asset-ID routing, and assetSupervised() work cleanly', () => {
  const reg = parseRegistry({
    [USDX]: ['sequentia.io', 'USDX\u200B', 'USD Stablecoin', 8, 1, 0],
    [EURX]: ['sequentia.io', 'EURX', 'Euro Regulated', 8, 1, 1],
    [UNV]: ['evil.example', 'FAKE', 'Unverified Token', 8, 0, 0],
  });
  setRegistryForTest(reg, { USDX: 1, EURX: 1.08, BTC: 50000, SEQ: 0.2 });

  assert.equal(assetMeta(USDX).ticker, 'USDX');
  assert.equal(isAssetVerified(USDX), true);
  assert.equal(isAssetVerified(UNV), false);
  assert.equal(assetSupervised(EURX), true);
  assert.equal(assetSupervised(USDX), false);
  assert.match(supervisionNote(EURX), /issuer can freeze holdings/);
  assert.equal(supervisionNote(USDX), '');

  // Verified pairs encode with clean tickers; unverified pairs encode with exact 64-hex asset IDs!
  assert.equal(formatPairParam('BTC', USDX), 'BTC-USDX');
  assert.equal(formatPairParam(UNV, USDX), `${UNV}-USDX`);
  assert.deepEqual(parsePairParam('BTC-USDX'), { base: 'BTC', quote: USDX });
  assert.deepEqual(parsePairParam(`${UNV}-USDX`), { base: UNV, quote: USDX });
  assert.deepEqual(parsePairParam(`${UNV}-${USDX}`), { base: UNV, quote: USDX });
  assert.deepEqual(parsePairParam('tSEQ-USDX'), { base: policyHex(), quote: USDX });
});

test('rankConnectors leads with Web Wallet & Ambra Mobile, folds desktop-only under More, hides them on mobile', () => {
  const conns = [
    { id: 'extension', label: 'Ambra browser' },
    { id: 'local', label: 'Sequentia Core' },
    { id: 'webwallet', label: 'Sequentia web wallet' },
    { id: 'phone', label: 'Ambra mobile' },
  ];
  const desk = rankConnectors({ connectors: conns, isMobile: false, extensionPresent: false, webwalletOpen: false, phonePaired: false });
  assert.deepEqual(desk.primary.map((x) => x.connector.id), ['webwallet', 'phone']);
  assert.equal(desk.primary[0].label, 'Open Web Wallet & Connect');
  assert.deepEqual(desk.more.map((x) => x.connector.id), ['extension', 'local']);

  const deskExt = rankConnectors({ connectors: conns, isMobile: false, extensionPresent: true, webwalletOpen: false, phonePaired: false });
  assert.equal(deskExt.primary[0].connector.id, 'extension');

  const mob = rankConnectors({ connectors: conns, isMobile: true, extensionPresent: false, webwalletOpen: false, phonePaired: false });
  assert.deepEqual(mob.primary.map((x) => x.connector.id), ['webwallet', 'phone']);
  assert.deepEqual(mob.more, []);
});

test('allocationSlices rolls up Top-5 + Other when >5 assets have value', () => {
  const rows = [
    { label: 'BTC', value: 500 },
    { label: 'USDX', value: 200 },
    { label: 'tSEQ', value: 100 },
    { label: 'GOLD', value: 80 },
    { label: 'EURX', value: 60 },
    { label: 'OILX', value: 40 },
    { label: 'SLVX', value: 20 },
  ];
  const slices = allocationSlices(rows, 1000);
  assert.equal(slices.length, 6);
  assert.equal(slices[5].label, 'Other (2)');
  assert.equal(slices[5].value, 60);
  assert.equal(Math.round(slices.reduce((s, x) => s + x.pct, 0)), 100);
});

test('zero innerHTML sinks across all new and modified UI modules', () => {
  const files = [
    '../shared/asset-picker.js',
    '../shared/app.js',
    '../js/markets-page.js',
    '../js/tickers-panel.js',
    '../js/market-page.js',
    '../js/portfolio-page.js',
    '../js/orders-view.js',
  ];
  for (const rel of files) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.ok(!/\.innerHTML\b/.test(src), `innerHTML found in ${rel}`);
  }
});
