// Asset metadata (registry) + prices + network config. Display-only mirrors of
// the wallet's rules: user-facing names come from the registry, tickers and names
// are untrusted text sanitized and clamped by the UI, and precision defaults are
// never guessed for real sends (the wallet enforces that side).

import {
  resolveEndpoints,
  fetchJsonFromEndpoints,
  validateEndpointUrl,
  onEndpointsChange,
} from './endpoints.js';

const TESTNET_POLICY_HEX = 'c8eccacf0953e1931cd31e434d8319101cc36e6c38b0e2104d8687552fae3e40';
const TESTNET_DOWNLOADS_URL = 'https://sequentiatestnet.com/download/';
const MAINNET_DOWNLOADS_URL = 'https://sequentia.io/download/';

// Strips ASCII/C1 controls, Unicode bidi overrides, zero-width/invisible format
// chars, Hangul/Mongolian fillers, variation selectors, and Unicode Tag chars.
const UNSAFE_CHARS = /[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u115F\u1160\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2069\u3164\uFE00-\uFE0F\uFEFF\uFFA0\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]/gu;

export function sanitizeText(s, maxLen = 48) {
  if (typeof s !== 'string') return '';
  let out = s.replace(UNSAFE_CHARS, '');
  // Use NFC (never NFKC) so full-width spoof characters like ＵＳＤＸ do not
  // silently fold into ASCII verified tickers.
  try { out = out.normalize('NFC'); } catch { /* ignore */ }
  out = out.replace(UNSAFE_CHARS, '').replace(/\s+/g, ' ').trim();
  // Slice by Unicode code points so surrogate-pair emojis never split cleanly in half.
  return Array.from(out).slice(0, maxLen).join('');
}

export function detectNetwork(loc = globalThis.location, override = globalThis.SEQ_NET_CONFIG, storage = globalThis.localStorage) {
  const endpoints = resolveEndpoints({ loc, netOverride: override, storage });
  const isTestnet = endpoints.isTestnet;
  const overrideBase = override && override.base ? validateEndpointUrl(override.base) : null;
  const base = overrideBase || endpoints.relays[0] || '';
  // Never attach the testnet policy asset hex to mainnet SEQ.
  const policyHexVal = (override && 'policyHex' in override)
    ? override.policyHex
    : (isTestnet ? TESTNET_POLICY_HEX : null);
  return Object.freeze({
    isTestnet,
    base,
    endpoints,
    policyHex: policyHexVal,
    policyTicker: (override && override.policyTicker) || (isTestnet ? 'tSEQ' : 'SEQ'),
    policyName: (override && override.policyName) || 'Sequence',
    btcName: (override && override.btcName) || (isTestnet ? 'Bitcoin testnet4' : 'Bitcoin'),
    networkLabel: (override && override.networkLabel) || (isTestnet ? 'Sequentia testnet' : 'Sequentia'),
    explorerUrl: (override && override.explorerUrl) || '/explorer/',
    faucetUrl: (override && 'faucetUrl' in override) ? override.faucetUrl : (isTestnet ? '/faucet' : null),
    // Pin wallet download links unconditionally to canonical per-network constants.
    downloadsUrl: isTestnet ? TESTNET_DOWNLOADS_URL : MAINNET_DOWNLOADS_URL,
  });
}

let REGISTRY = {};
let PRICES = {};
let metaGeneration = 0;

let activeNet = detectNetwork();
let activeIsTestnet = activeNet.isTestnet;

onEndpointsChange(() => {
  const nextNet = detectNetwork();
  const switchedNetwork = nextNet.isTestnet !== activeIsTestnet;
  activeNet = nextNet;
  activeIsTestnet = nextNet.isTestnet;
  if (switchedNetwork) {
    // Never carry over cached verified registry assets or prices across a network switch.
    metaGeneration += 1;
    REGISTRY = {};
    PRICES = {};
    if (typeof globalThis.fetch === 'function') {
      loadMeta({ endpoints: nextNet.endpoints }).catch(() => {});
    }
  }
});

export const NET = activeNet;
export const BASE = NET.base;

export function currentNetwork() { return activeNet; }
export function currentEndpoints() { return resolveEndpoints(); }

export function parseRegistry(idx) {
  const m = {};
  if (!idx || typeof idx !== 'object') return m;
  for (const [id, v] of Object.entries(idx)) {
    if (!Array.isArray(v)) continue;
    const hex = String(id).toLowerCase();
    const ticker = sanitizeText(v[1], 16) || (hex.slice(0, 6) + '…');
    const name = sanitizeText(v[2], 48);
    const domain = sanitizeText(v[0], 64);
    const precision = Number.isInteger(v[3]) && v[3] >= 0 && v[3] <= 18 ? v[3] : 8;
    m[hex] = { ticker, name, precision, domain, verified: !!v[4], supervised: !!v[5], known: true };
  }
  return m;
}

export function setRegistryForTest(reg, prices) {
  if (reg) REGISTRY = { ...reg };
  if (prices) PRICES = { ...prices };
}

export async function loadMeta({
  endpoints = resolveEndpoints(),
  fetchFn = globalThis.fetch,
} = {}) {
  const nextNet = detectNetwork();
  if (nextNet.isTestnet !== activeIsTestnet) {
    REGISTRY = {};
    PRICES = {};
  }
  activeNet = nextNet;
  activeIsTestnet = nextNet.isTestnet;
  const gen = ++metaGeneration;
  const reqIsTestnet = activeNet.isTestnet;
  const relays = endpoints.relays || [];
  if (!relays.length) return;
  await Promise.allSettled([
    fetchJsonFromEndpoints(relays, '/registry/index.minimal.json', { cache: 'no-store' }, fetchFn)
      .then((idx) => {
        if (gen !== metaGeneration || reqIsTestnet !== activeNet.isTestnet) return;
        REGISTRY = parseRegistry(idx);
      }),
    fetchJsonFromEndpoints(relays, '/prices', { cache: 'no-store' }, fetchFn)
      .then((d) => {
        if (gen !== metaGeneration || reqIsTestnet !== activeNet.isTestnet) return;
        const m = {};
        for (const [t, v] of Object.entries(d || {})) {
          const p = (v && typeof v === 'object') ? v.price : v;
          if (p > 0) m[String(t).toUpperCase()] = p;
        }
        PRICES = m;
      }),
  ]);
}

export function isAssetId(s) {
  return typeof s === 'string' && /^[0-9a-fA-F]{64}$/.test(s.trim());
}

export function assetMeta(hex) {
  if (!hex) return { ticker: '?', name: '', precision: 8, domain: '', verified: false, supervised: false, known: false };
  if (hex === 'BTC') return { ticker: 'BTC', name: activeNet.btcName, precision: 8, domain: 'bitcoin.org', verified: true, supervised: false, known: true };
  const lc = String(hex).toLowerCase();
  const pHex = activeNet.policyHex;
  if (pHex && lc === pHex) return { ticker: activeNet.policyTicker, name: activeNet.policyName, precision: 8, domain: 'sequentia.io', verified: true, supervised: false, known: true };
  return REGISTRY[lc] || { ticker: lc.slice(0, 6) + '…', name: 'Unverified ' + lc.slice(0, 10) + '…', precision: 8, domain: '', verified: false, supervised: false, known: false };
}

export function isAssetVerified(hex) {
  if (!hex) return false;
  if (hex === 'BTC') return true;
  const lc = String(hex).toLowerCase();
  if (activeNet.policyHex && lc === activeNet.policyHex) return true;
  const r = REGISTRY[lc];
  return !!(r && r.verified);
}

export function policyHex() { return activeNet.policyHex; }

export function assetByTicker(ticker, domain = 'sequentia.io') {
  if (!ticker) return null;
  const t = String(ticker).trim();
  if (t.toUpperCase() === 'BTC') return 'BTC';
  const pHex = activeNet.policyHex;
  if (pHex && (t.toUpperCase() === activeNet.policyTicker.toUpperCase() || t.toUpperCase() === 'SEQ' || t.toUpperCase() === 'TSEQ')) {
    if (!domain || domain === 'sequentia.io') return pHex;
  }
  for (const [id, m] of Object.entries(REGISTRY)) {
    if (!m.verified) continue;
    if (m.ticker === t && (!domain || m.domain === domain)) return id;
  }
  return null;
}

// The dollar assets a perpetuals account settles in, in the order they are offered: verified
// registry entries alone, with the six decimals each is issued with. An entry that leaves its
// decimals out reads as eight (parseRegistry) and is not taken. A ticker is not unique, so the
// issuer's domain goes with each.
const SETTLEMENT_TICKERS = ['USDC', 'USDT', 'USDC.e'];
export function settlementAssets() {
  return Object.entries(REGISTRY)
    .filter(([id, m]) => isAssetId(id) && m.verified === true && m.precision === 6 && SETTLEMENT_TICKERS.includes(m.ticker))
    .map(([id, m]) => ({ id: id.toLowerCase(), ticker: m.ticker, precision: m.precision, domain: m.domain }))
    .sort((a, b) => SETTLEMENT_TICKERS.indexOf(a.ticker) - SETTLEMENT_TICKERS.indexOf(b.ticker) || (a.id < b.id ? -1 : 1));
}

// Resolves a URL pair token: exact 64-hex asset id, 'BTC', policy ticker, or a
// VERIFIED registry ticker (never falls back to unverified squatter tickers).
export function resolveAssetToken(token) {
  const t = String(token || '').trim();
  if (!t) return null;
  if (t.toUpperCase() === 'BTC') return 'BTC';
  if (isAssetId(t)) return t.toLowerCase();
  const up = t.toUpperCase();
  const pHex = activeNet.policyHex;
  if (pHex && (up === activeNet.policyTicker.toUpperCase() || up === 'SEQ' || up === 'TSEQ')) return pHex;
  let verifiedOther = null, verifiedCi = null;
  for (const [id, m] of Object.entries(REGISTRY)) {
    if (!m.verified) continue;
    if (m.ticker === t && m.domain === 'sequentia.io') return id;
    if (m.ticker === t && !verifiedOther) verifiedOther = id;
    if (m.ticker.toUpperCase() === up && !verifiedCi) verifiedCi = id;
  }
  return verifiedOther || verifiedCi || null;
}

export function parsePairParam(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const parts = s.split('-');
  if (parts.length !== 2) return null;
  const a = resolveAssetToken(parts[0]);
  const b = resolveAssetToken(parts[1]);
  return a && b && a !== b ? { base: a, quote: b } : null;
}

export function assetUrlToken(hex) {
  if (!hex) return '';
  if (hex === 'BTC') return 'BTC';
  const lc = String(hex).toLowerCase();
  if (activeNet.policyHex && lc === activeNet.policyHex) return activeNet.policyTicker;
  const m = REGISTRY[lc];
  if (!m || !m.verified || !m.ticker || m.ticker.includes('-')) return lc;
  if (resolveAssetToken(m.ticker) !== lc) return lc;
  return m.ticker;
}

export function formatPairParam(base, quote) {
  return assetUrlToken(base) + '-' + assetUrlToken(quote);
}

// SEQUENTIA: whether this asset's issuer can freeze holdings of it by consensus
// rule (Sequentia src/supervision.h).
export function assetSupervised(hex) {
  if (!hex || hex === 'BTC') return false;
  const lc = String(hex).toLowerCase();
  if (activeNet.policyHex && lc === activeNet.policyHex) return false;
  const r = REGISTRY[lc];
  return !!(r && r.supervised);
}

export function supervisionNote(hex) {
  if (!assetSupervised(hex)) return '';
  return 'Supervised asset: its issuer can freeze holdings at ordinary addresses. '
       + 'Funds in a channel, an HTLC or a covenant are out of reach, so a swap in flight cannot be caught halfway, '
       + 'and the issuer can never spend your coins.';
}

export function fmtAtoms(atoms, d) {
  let a = BigInt(atoms); const neg = a < 0n; if (neg) a = -a;
  const base = 10n ** BigInt(d);
  let s = (a / base).toString();
  if (d > 0) { const f = (a % base).toString().padStart(d, '0').replace(/0+$/, ''); if (f) s += '.' + f; }
  return (neg ? '-' : '') + s;
}

export function fmtPrice(p) {
  if (!Number.isFinite(p)) return '·';
  return p.toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
}

// Reference USD price — restricted strictly to verified / canonical policy assets
// so an unverified squatter token named "USDX" is never valued at $1.
export function priceUsd(hex) {
  if (!isAssetVerified(hex)) return null;
  const lc = String(hex || '').toLowerCase();
  const pHex = activeNet.policyHex;
  const t = hex === 'BTC' ? 'BTC' : (pHex && lc === pHex ? 'SEQ' : assetMeta(hex).ticker);
  const up = String(t).toUpperCase();
  const p = PRICES[up] || (up === 'BTC' ? PRICES.TBTC : (up === 'TSEQ' ? PRICES.SEQ : null));
  return p > 0 ? p : null;
}

export function usdFor(hex, atoms) {
  const p = priceUsd(hex);
  if (!(p > 0)) return null;
  const units = Number(BigInt(atoms)) / Math.pow(10, assetMeta(hex).precision || 8);
  return units * p;
}
