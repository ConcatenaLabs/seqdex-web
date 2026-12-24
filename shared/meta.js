// Asset metadata (registry) + prices + network config. Display-only mirrors of
// the wallet's rules: user-facing names come from the registry, tickers and names
// are untrusted text sanitized and clamped by the UI, and precision defaults are
// never guessed for real sends (the wallet enforces that side).

const TESTNET_POLICY_HEX = 'c8eccacf0953e1931cd31e434d8319101cc36e6c38b0e2104d8687552fae3e40';

// Strips Unicode bidirectional overrides, zero-width / invisible characters, and
// ASCII/C1 control codes from untrusted registry strings before clamping.
const UNSAFE_CHARS = /[\u0000-\u001F\u007F-\u009F\u00AD\u034F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2069\uFEFF]/g;

export function sanitizeText(s, maxLen = 48) {
  if (typeof s !== 'string') return '';
  let out = s;
  try { out = out.normalize('NFKC'); } catch { /* ignore */ }
  out = out.replace(UNSAFE_CHARS, '').replace(/\s+/g, ' ').trim();
  return out.slice(0, maxLen);
}

export function detectNetwork(loc = globalThis.location, override = globalThis.SEQ_NET_CONFIG) {
  const host = (loc && typeof loc.hostname === 'string' ? loc.hostname : '').toLowerCase();
  const isTestnet = override && typeof override.isTestnet === 'boolean'
    ? override.isTestnet
    : (!host || host.includes('testnet') || host === 'localhost' || host === '127.0.0.1' || host.endsWith('.test'));
  const origin = (loc && typeof loc.origin === 'string' && /^https?:/.test(loc.origin)) ? loc.origin : '';
  const sameOriginHost = host.includes('sequentiatestnet.com') || host.includes('sequentia.io') || host === 'localhost' || host === '127.0.0.1';
  const base = (override && override.base)
    || (sameOriginHost && origin ? origin : (isTestnet ? 'https://sequentiatestnet.com' : (origin || 'https://sequentia.io')));
  return Object.freeze({
    isTestnet,
    base,
    policyHex: (override && override.policyHex) || TESTNET_POLICY_HEX,
    policyTicker: (override && override.policyTicker) || (isTestnet ? 'tSEQ' : 'SEQ'),
    policyName: (override && override.policyName) || 'Sequence',
    btcName: (override && override.btcName) || (isTestnet ? 'Bitcoin testnet4' : 'Bitcoin'),
    networkLabel: (override && override.networkLabel) || (isTestnet ? 'Sequentia testnet' : 'Sequentia'),
    explorerUrl: (override && override.explorerUrl) || '/explorer/',
    faucetUrl: (override && 'faucetUrl' in override) ? override.faucetUrl : (isTestnet ? '/faucet' : null),
    downloadsUrl: (override && override.downloadsUrl) || (base + '/download/'),
  });
}

export const NET = detectNetwork();
export const BASE = NET.base;

const POLICY_HEX = NET.policyHex;

let REGISTRY = {};
let PRICES = {};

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

export async function loadMeta() {
  await Promise.allSettled([
    fetch(BASE + '/registry/index.minimal.json', { cache: 'no-store' }).then((r) => r.json()).then((idx) => {
      REGISTRY = parseRegistry(idx);
    }),
    fetch(BASE + '/prices', { cache: 'no-store' }).then((r) => r.json()).then((d) => {
      const m = {};
      for (const [t, v] of Object.entries(d)) {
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
  if (hex === 'BTC') return { ticker: 'BTC', name: NET.btcName, precision: 8, domain: 'bitcoin.org', verified: true, supervised: false, known: true };
  const lc = String(hex).toLowerCase();
  if (lc === POLICY_HEX) return { ticker: NET.policyTicker, name: NET.policyName, precision: 8, domain: 'sequentia.io', verified: true, supervised: false, known: true };
  // No baked-in table of ids: a stale one names the wrong asset, which is
  // worse than a truncated id while the registry is still loading.
  return REGISTRY[lc] || { ticker: lc.slice(0, 6) + '…', name: 'Unverified ' + lc.slice(0, 10) + '…', precision: 8, domain: '', verified: false, supervised: false, known: false };
}

export function isAssetVerified(hex) {
  if (!hex) return false;
  if (hex === 'BTC' || String(hex).toLowerCase() === POLICY_HEX) return true;
  const r = REGISTRY[String(hex).toLowerCase()];
  return !!(r && r.verified);
}

export function policyHex() { return POLICY_HEX; }

// Id-by-ticker resolution for fixed catalogs (channel marketplace). Pinned to
// the sequentia.io issuer domain so a squatter ticker on another domain cannot
// hijack a catalog slot.
export function assetByTicker(ticker, domain = 'sequentia.io') {
  if (!ticker) return null;
  const t = String(ticker).trim();
  if (t.toUpperCase() === 'BTC') return 'BTC';
  if (t.toUpperCase() === NET.policyTicker.toUpperCase() || t.toUpperCase() === 'SEQ' || t.toUpperCase() === 'TSEQ') {
    if (!domain || domain === 'sequentia.io') return POLICY_HEX;
  }
  for (const [id, m] of Object.entries(REGISTRY)) {
    if (m.ticker === t && (!domain || m.domain === domain)) return id;
  }
  return null;
}

// Resolves a URL pair token (exact 64-hex asset id, 'BTC', policy ticker, or
// registry ticker preferring verified sequentia.io issuers).
export function resolveAssetToken(token) {
  const t = String(token || '').trim();
  if (!t) return null;
  if (t.toUpperCase() === 'BTC') return 'BTC';
  if (isAssetId(t)) return t.toLowerCase();
  const up = t.toUpperCase();
  if (up === NET.policyTicker.toUpperCase() || up === 'SEQ' || up === 'TSEQ') return POLICY_HEX;
  let verifiedOther = null, verifiedCi = null, unverifiedExact = null, unverifiedCi = null;
  for (const [id, m] of Object.entries(REGISTRY)) {
    if (m.verified && m.ticker === t && m.domain === 'sequentia.io') return id;
    if (m.verified && m.ticker === t && !verifiedOther) verifiedOther = id;
    if (m.verified && m.ticker.toUpperCase() === up && !verifiedCi) verifiedCi = id;
    if (m.ticker === t && !unverifiedExact) unverifiedExact = id;
    if (m.ticker.toUpperCase() === up && !unverifiedCi) unverifiedCi = id;
  }
  return verifiedOther || verifiedCi || unverifiedExact || unverifiedCi || null;
}

// Parses a `?pair=` query parameter supporting both verified tickers
// (`BTC-USDX`, `tSEQ-USDX`) and exact 64-hex asset ids (`<hex64>-USDX`,
// `<hex64>-<hex64>`) so unverified pairs never silently open the wrong market.
export function parsePairParam(raw) {
  const s = String(raw || '').trim();
  if (!s) return null;
  const parts = s.split('-');
  if (parts.length !== 2) return null;
  const a = resolveAssetToken(parts[0]);
  const b = resolveAssetToken(parts[1]);
  return a && b && a !== b ? { base: a, quote: b } : null;
}

// Encodes an asset for `?pair=` URLs: uses clean ticker only when verified and
// unambiguous, otherwise exact 64-hex asset id.
export function assetUrlToken(hex) {
  if (!hex) return '';
  if (hex === 'BTC') return 'BTC';
  const lc = String(hex).toLowerCase();
  if (lc === POLICY_HEX) return NET.policyTicker;
  const m = REGISTRY[lc];
  if (!m || !m.verified || !m.ticker || m.ticker.includes('-')) return lc;
  // Ensure ticker resolves unambiguously back to this exact asset id.
  if (resolveAssetToken(m.ticker) !== lc) return lc;
  return m.ticker;
}

export function formatPairParam(base, quote) {
  return assetUrlToken(base) + '-' + assetUrlToken(quote);
}

// SEQUENTIA: whether this asset's issuer can freeze holdings of it by consensus
// rule (Sequentia src/supervision.h). Part of the asset's identity, committed in
// its id, so it can never be added or removed later.
export function assetSupervised(hex) {
  if (!hex || hex === 'BTC' || String(hex).toLowerCase() === POLICY_HEX) return false;
  const r = REGISTRY[String(hex).toLowerCase()];
  return !!(r && r.supervised);
}

// One sentence for a tooltip or a badge, wherever a market names an asset.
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

// Locale-free price formatting, up to 8 decimals, trailing zeros dropped.
export function fmtPrice(p) {
  if (!Number.isFinite(p)) return '·';
  return p.toFixed(8).replace(/0+$/, '').replace(/\.$/, '');
}

// The price of one whole unit of an asset in the reference currency, or null.
export function priceUsd(hex) {
  const lc = String(hex || '').toLowerCase();
  const t = hex === 'BTC' ? 'BTC' : (lc === POLICY_HEX ? 'SEQ' : assetMeta(hex).ticker);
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
