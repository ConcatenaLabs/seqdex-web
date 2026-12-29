import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import {
  sanitizeText, detectNetwork, parseRegistry, setRegistryForTest,
  parsePairParam, formatPairParam, assetSupervised, supervisionNote,
  assetMeta, isAssetVerified, policyHex, priceUsd, usdFor, resolveAssetToken, assetByTicker,
} from '../shared/meta.js';
import { rankConnectors, ecosystemNavFor } from '../shared/app.js';
import { allocationSlices } from '../js/portfolio-page.js';
import { resolveInitialPair } from '../js/market-page.js';

const USDX = '2a515539da5e6a60caa7766ecd65bac0c10d15717ddd2088844ba58f4d04b9de';
const EURX = '3a0f9192219db59f8d7f87d93ac6311095dfe1255d149727b87baaa7d2cc71a1';
const UNV = '7fb46511223344556677889900aabbccddeeff0011223344556677889900aabb';
const SPOOF_USDX = '9988776655443322110099887766554433221100998877665544332211009988';

test('sanitizeText strips bidi, zero-width, tag chars, Hangul fillers, avoids NFKC spoofing, and preserves emoji code points', () => {
  assert.equal(sanitizeText('US\u202EDX\u200B\uFEFF\x07', 16), 'USDX');
  assert.equal(sanitizeText('  Gold\u2066  Bar\u2069  ', 48), 'Gold Bar');
  // Strip Unicode Tag characters (U+E0000..U+E007F), Hangul fillers (U+3164, U+115F), variation selectors (U+FE0F)
  assert.equal(sanitizeText('ABC\u{E0001}\u{E0041}\u3164\u115F\uFE0F', 16), 'ABC');
  // NFC does NOT fold full-width spoof letters into ASCII USDX
  assert.notEqual(sanitizeText('ＵＳＤＸ', 16), 'USDX');
  // Slicing by code points never splits surrogate pairs into lone surrogates
  const sliced = sanitizeText('🪙'.repeat(20), 5);
  assert.equal(Array.from(sliced).length, 5);
  assert.ok(!/[\uD800-\uDFFF]/.test(sliced.replace(/\p{Emoji}/gu, '')));
});

test('detectNetwork distinguishes mainnet SEQ/Bitcoin (no testnet policyHex, no Faucet) from testnet', () => {
  const main = detectNetwork({ hostname: 'sequentia.io', origin: 'https://sequentia.io' }, null);
  assert.equal(main.isTestnet, false);
  assert.equal(main.policyTicker, 'SEQ');
  assert.equal(main.policyHex, null);
  assert.equal(main.btcName, 'Bitcoin');
  assert.equal(main.faucetUrl, null);
  assert.equal(main.explorerUrl, '/explorer/');
  assert.deepEqual(ecosystemNavFor(main).map((x) => x[1]), ['Wallet', 'Pools', 'Explorer']);

  const testNet = detectNetwork({ hostname: 'sequentiatestnet.com', origin: 'https://sequentiatestnet.com' }, null);
  assert.equal(testNet.isTestnet, true);
  assert.equal(testNet.policyTicker, 'tSEQ');
  assert.ok(testNet.policyHex);
  assert.equal(testNet.btcName, 'Bitcoin testnet4');
  assert.equal(testNet.faucetUrl, '/faucet');
  assert.deepEqual(ecosystemNavFor(testNet).map((x) => x[1]), ['Wallet', 'Pools', 'Explorer', 'Faucet']);
});

test('unverified squatter USDX is never priced at $1, never resolved by ticker, and asset-ID routing works', () => {
  const reg = parseRegistry({
    [SPOOF_USDX]: ['sequentia.io', 'USDX', 'Fake USDX', 8, 0, 0],
    [USDX]: ['sequentia.io', 'USDX\u200B', 'USD Stablecoin', 8, 1, 0],
    [EURX]: ['sequentia.io', 'EURX', 'Euro Regulated', 8, 1, 1],
    [UNV]: ['evil.example', 'FAKE', 'Unverified Token', 8, 0, 0],
  });
  setRegistryForTest(reg, { USDX: 1, EURX: 1.08, BTC: 50000, SEQ: 0.2 });

  assert.equal(assetMeta(USDX).ticker, 'USDX');
  assert.equal(isAssetVerified(USDX), true);
  assert.equal(isAssetVerified(UNV), false);
  assert.equal(isAssetVerified(SPOOF_USDX), false);
  // Verified USDX priced at $1; unverified squatter USDX returns null!
  assert.equal(priceUsd(USDX), 1);
  assert.equal(priceUsd(SPOOF_USDX), null);
  assert.equal(usdFor(SPOOF_USDX, '100000000'), null);
  // assetByTicker and resolveAssetToken ignore unverified squatters even if they claim sequentia.io!
  assert.equal(assetByTicker('USDX', 'sequentia.io'), USDX);
  assert.equal(assetByTicker('FAKE', null), null);
  assert.equal(resolveAssetToken('FAKE'), null);
  assert.equal(resolveAssetToken('USDX'), USDX);
  assert.equal(resolveAssetToken(UNV), UNV);

  assert.equal(assetSupervised(EURX), true);
  assert.equal(assetSupervised(USDX), false);
  assert.match(supervisionNote(EURX), /issuer can freeze holdings/);
  assert.equal(supervisionNote(USDX), '');

  assert.equal(formatPairParam('BTC', USDX), 'BTC-USDX');
  assert.equal(formatPairParam(UNV, USDX), `${UNV}-USDX`);
  assert.deepEqual(parsePairParam('BTC-USDX'), { base: 'BTC', quote: USDX });
  assert.deepEqual(parsePairParam(`${UNV}-USDX`), { base: UNV, quote: USDX });
  assert.deepEqual(parsePairParam('tSEQ-USDX'), { base: policyHex(), quote: USDX });
});

test('resolveInitialPair distinguishes missing ?pair= from unknown ?pair= (never silently redirects)', () => {
  assert.deepEqual(resolveInitialPair(''), { kind: 'default' });
  assert.deepEqual(resolveInitialPair('?pair=BTC-USDX'), { kind: 'pair', pair: { base: 'BTC', quote: USDX } });
  assert.deepEqual(resolveInitialPair('?pair=NOPE-FAKE'), { kind: 'not-found', raw: 'NOPE-FAKE' });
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

test('zero innerHTML sinks across UI modules and zero inline <script> blocks across all HTML pages', () => {
  const files = [
    '../shared/asset-picker.js',
    '../shared/app.js',
    '../shared/endpoints.js',
    '../shared/light-verify.js',
    '../js/markets-page.js',
    '../js/tickers-panel.js',
    '../js/market-page.js',
    '../js/portfolio-page.js',
    '../js/orders-view.js',
    '../js/trade-room-boot.js',
  ];
  for (const rel of files) {
    const src = readFileSync(new URL(rel, import.meta.url), 'utf8');
    assert.ok(!/\.innerHTML\b/.test(src), `innerHTML found in ${rel}`);
  }
  const rootUrl = new URL('../', import.meta.url);
  const htmlFiles = readdirSync(rootUrl).filter((f) => f.endsWith('.html'));
  assert.ok(htmlFiles.length >= 10, 'expected all 10 HTML pages');
  for (const f of htmlFiles) {
    const html = readFileSync(new URL('../' + f, import.meta.url), 'utf8');
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    for (const [, attrs, body] of scripts) {
      assert.ok(/\bsrc\s*=/.test(attrs) && !body.trim(), `inline <script> found in ${f}`);
    }
  }
});
