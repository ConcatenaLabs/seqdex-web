// Multi-endpoint network configuration and strict URL validation.
// - Uses ONLY verified live default endpoints (never unowned placeholder domains).
// - Strictly rejects unauthenticated URL query parameter overrides; endpoints,
//   network selection, and checkpoints come only from explicit user localStorage
//   settings, window configuration (`SEQ_ENDPOINTS` / `SEQ_NET_CONFIG`), or programmatic opts.
// - Enforces canonical hostname normalization & distinct hostnames for non-loopback peers.
// - Detects user-configured local loopback Esplora endpoints (`http://127.0.0.1` / `http://localhost`)
//   as `isLocalEsplora: true` (`quorum = 1`) regardless of wallet connector, without
//   synthesizing non-existent `:7419/api` routes on `sequentia-connect`.

export const ENDPOINTS_STORAGE_KEY = 'seqdex.endpoints';
export const CONNECTOR_STORAGE_KEY = 'seqdex.connector';
export const LOCAL_URL_STORAGE_KEY = 'seqdex.local.url';
export const LOCAL_DEFAULT_DAEMON_URL = 'http://127.0.0.1:7419';

export const MIN_SEQUENTIA_ENDPOINTS = 3;
export const MIN_BITCOIN_ENDPOINTS = 2;
export const DEFAULT_FETCH_TIMEOUT_MS = 10_000;

export const DEFAULT_ENDPOINTS = Object.freeze({
  testnet: Object.freeze({
    sequentiaEsplora: Object.freeze([
      'https://sequentiatestnet.com/api',
    ]),
    bitcoinEsplora: Object.freeze([
      'https://mempool.space/testnet4/api',
      'https://sequentiatestnet.com/testnet4/api',
    ]),
    relays: Object.freeze([
      'https://sequentiatestnet.com',
    ]),
  }),
  mainnet: Object.freeze({
    sequentiaEsplora: Object.freeze([
      'https://sequentia.io/api',
    ]),
    bitcoinEsplora: Object.freeze([
      'https://mempool.space/api',
      'https://blockstream.info/api',
    ]),
    relays: Object.freeze([
      'https://sequentia.io',
    ]),
  }),
});

export function normalizeHostname(hostname) {
  if (typeof hostname !== 'string') return '';
  return hostname.toLowerCase().replace(/\.+$/, '');
}

export function isLoopbackHostname(hostname) {
  const h = normalizeHostname(hostname);
  return h === '127.0.0.1' || h === 'localhost';
}

// Decodes RFC 3986 unreserved percent-encoded octets (%41-%5A, %61-%7A, %30-%39,
// '-', '.', '_', '~') so `/%61pi` normalizes to `/api`, while rejecting encoded
// path separators (`%2f`), null/control bytes, or malformed escapes.
function normalizePathname(pathname) {
  if (typeof pathname !== 'string' || !pathname) return '';
  if (/%2f|%5c|%00/i.test(pathname)) return null;
  let decoded = '';
  for (let i = 0; i < pathname.length; i++) {
    if (pathname[i] === '%') {
      const hex = pathname.slice(i + 1, i + 3);
      if (!/^[0-9a-fA-F]{2}$/.test(hex)) return null;
      const code = parseInt(hex, 16);
      if (code <= 0x20 || code === 0x7f) return null;
      const isUnreserved = (code >= 0x41 && code <= 0x5a)
        || (code >= 0x61 && code <= 0x7a)
        || (code >= 0x30 && code <= 0x39)
        || code === 0x2d || code === 0x2e || code === 0x5f || code === 0x7e;
      decoded += isUnreserved ? String.fromCharCode(code) : '%' + hex.toUpperCase();
      i += 2;
    } else {
      decoded += pathname[i];
    }
  }
  const collapsed = decoded.replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  if (collapsed.split('/').some((seg) => seg === '..' || seg === '.')) return null;
  return collapsed;
}

// Validates and normalizes an endpoint base URL.
// Permits only `https://` on valid hosts, or `http://127.0.0.1` / `http://localhost`
// for local loopback. Strips trailing FQDN dots on hostnames, collapses duplicate slashes
// and unreserved percent-escapes, and rejects `javascript:`, `data:`, non-loopback `http://`,
// embedded credentials, query strings, fragments, and malformed URLs.
export function validateEndpointUrl(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 512) return null;
  if (/[\u0000-\u0020\u007F]/.test(trimmed)) return null;
  let u;
  try {
    u = new URL(trimmed);
  } catch {
    return null;
  }
  if (u.username || u.password || u.search || u.hash) return null;
  const host = normalizeHostname(u.hostname);
  if (!host || /^\.+$/.test(host) || host.includes('..')) return null;

  if (u.protocol === 'https:') {
    // valid HTTPS host
  } else if (u.protocol === 'http:') {
    if (!isLoopbackHostname(host)) return null;
  } else {
    return null;
  }

  const cleanPath = normalizePathname(u.pathname);
  if (cleanPath === null) return null;

  const defaultPort = (u.protocol === 'https:' && u.port === '443') || (u.protocol === 'http:' && u.port === '80');
  const portPart = u.port && !defaultPort ? `:${u.port}` : '';
  return `${u.protocol}//${host}${portPart}${cleanPath}`;
}

export function canonicalPeerHost(raw) {
  const valid = validateEndpointUrl(raw);
  if (!valid) return null;
  try {
    return normalizeHostname(new URL(valid).hostname);
  } catch {
    return null;
  }
}

export function isLoopbackEndpoint(raw) {
  const host = canonicalPeerHost(raw);
  return host ? isLoopbackHostname(host) : false;
}

export function countDistinctPeerHosts(urls) {
  const hosts = new Set();
  for (const raw of urls || []) {
    const h = canonicalPeerHost(raw);
    if (h) hosts.add(h);
  }
  return hosts.size;
}

export function splitEndpointInput(input) {
  if (Array.isArray(input)) {
    return input.map((v) => (typeof v === 'string' ? v.trim() : String(v ?? ''))).filter((v) => v.length > 0);
  }
  if (typeof input === 'string') {
    return input.split(/[\r\n,]+/).map((s) => s.trim()).filter(Boolean);
  }
  return [];
}

export function parseEndpointList(input, {
  requireLoopback = false,
  enforceDistinctNonLoopbackHosts = false,
} = {}) {
  const rawItems = splitEndpointInput(input);
  const urls = [];
  const invalid = [];
  const duplicateHosts = [];
  const seenUrls = new Set();
  const seenRemoteHosts = new Set();

  for (const item of rawItems) {
    const normalized = validateEndpointUrl(item);
    if (!normalized || (requireLoopback && !isLoopbackEndpoint(normalized))) {
      invalid.push(item);
      continue;
    }
    if (seenUrls.has(normalized)) continue;

    const host = canonicalPeerHost(normalized);
    const isLoop = host ? isLoopbackHostname(host) : false;
    if (enforceDistinctNonLoopbackHosts && !isLoop && host) {
      if (seenRemoteHosts.has(host)) {
        duplicateHosts.push(host);
        continue;
      }
      seenRemoteHosts.add(host);
    }

    seenUrls.add(normalized);
    urls.push(normalized);
  }
  return { urls, invalid, duplicateHosts };
}

export function validateCheckpoint(cp) {
  if (cp == null) return null;
  if (typeof cp === 'string') {
    const s = cp.trim();
    if (!s) return null;
    const m = s.match(/^(\d+):([0-9a-fA-F]{64})$/);
    if (!m) return undefined;
    const height = Number(m[1]);
    if (!Number.isSafeInteger(height) || height < 0) return undefined;
    return Object.freeze({ height, hash: m[2].toLowerCase() });
  }
  if (typeof cp === 'object') {
    const hRaw = cp.height;
    const hashRaw = typeof cp.hash === 'string' ? cp.hash.trim() : '';
    if ((hRaw === '' || hRaw == null) && !hashRaw) return null;
    const height = typeof hRaw === 'number' ? hRaw : (typeof hRaw === 'string' && /^\d+$/.test(hRaw.trim()) ? Number(hRaw.trim()) : NaN);
    if (!Number.isSafeInteger(height) || height < 0) return undefined;
    if (!/^[0-9a-fA-F]{64}$/.test(hashRaw)) return undefined;
    const out = { height, hash: hashRaw.toLowerCase() };
    if (cp.bits != null) {
      const bits = typeof cp.bits === 'number'
        ? cp.bits
        : (typeof cp.bits === 'string' && /^(?:0x[0-9a-fA-F]+|\d+)$/.test(cp.bits.trim()) ? Number(cp.bits.trim()) : NaN);
      if (!Number.isInteger(bits) || bits <= 0 || bits > 0xffffffff) return undefined;
      out.bits = bits;
    }
    return Object.freeze(out);
  }
  return undefined;
}

function safeGetItem(storage, key) {
  try {
    return storage && typeof storage.getItem === 'function' ? storage.getItem(key) : null;
  } catch {
    return null;
  }
}

export function readStoredEndpoints(storage = globalThis.localStorage) {
  const raw = safeGetItem(storage, ENDPOINTS_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

const PROFILE_KEYS = [
  'sequentiaEsplora',
  'bitcoinEsplora',
  'relays',
  'localSequentiaEsplora',
  'localBitcoinEsplora',
  'localRelays',
  'bitcoinCheckpoint',
  'verifyBeforeSwap',
  'requireFullQuorum',
];

// Extracts the saved settings profile for the requested network ('testnet' | 'mainnet' | boolean),
// keeping testnet and mainnet endpoints and Bitcoin checkpoints strictly isolated.
export function readStoredProfile(isTestnetOrName, storage = globalThis.localStorage, rawStored = undefined) {
  const stored = rawStored !== undefined ? rawStored : readStoredEndpoints(storage);
  if (!stored || typeof stored !== 'object') return null;
  const wantTestnet = typeof isTestnetOrName === 'boolean'
    ? isTestnetOrName
    : isTestnetOrName !== 'mainnet';
  const netKey = wantTestnet ? 'testnet' : 'mainnet';

  if (stored.profiles && typeof stored.profiles === 'object') {
    const p = stored.profiles[netKey];
    return p && typeof p === 'object' && !Array.isArray(p) ? p : null;
  }

  // Legacy flat-object migration: if the flat object explicitly named a network, restrict
  // its fields strictly to that network; if it had no network tag, treat it as overrides
  // for the resolved active network.
  if (typeof stored.isTestnet === 'boolean') {
    if (stored.isTestnet !== wantTestnet) return null;
  } else if (stored.network === 'mainnet' || stored.network === 'testnet') {
    if ((stored.network === 'testnet') !== wantTestnet) return null;
  } else if (stored.activeNetwork === 'mainnet' || stored.activeNetwork === 'testnet') {
    if ((stored.activeNetwork === 'testnet') !== wantTestnet) return null;
  }

  const extracted = {};
  let hasAny = false;
  for (const k of PROFILE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(stored, k)) {
      extracted[k] = stored[k];
      hasAny = true;
    }
  }
  return hasAny ? extracted : null;
}

function resolveCategoryList(key, sources, defaults, { enforceDistinctNonLoopbackHosts = false } = {}) {
  for (const src of sources) {
    if (!src || typeof src !== 'object') continue;
    if (Object.prototype.hasOwnProperty.call(src, key) && src[key] != null) {
      const parsed = parseEndpointList(src[key], { enforceDistinctNonLoopbackHosts });
      return {
        urls: parsed.urls,
        invalid: parsed.invalid,
        duplicateHosts: parsed.duplicateHosts,
        custom: true,
      };
    }
  }
  return {
    urls: [...defaults],
    invalid: [],
    duplicateHosts: [],
    custom: false,
  };
}

export function detectIsTestnet({
  isTestnet,
  stored,
  windowConfig,
  netOverride,
  loc,
} = {}) {
  if (typeof isTestnet === 'boolean') return isTestnet;
  if (stored && (stored.activeNetwork === 'testnet' || stored.activeNetwork === 'mainnet')) {
    return stored.activeNetwork === 'testnet';
  }
  if (stored && typeof stored.isTestnet === 'boolean') return stored.isTestnet;
  if (stored && (stored.network === 'testnet' || stored.network === 'mainnet')) return stored.network === 'testnet';
  if (windowConfig && typeof windowConfig.isTestnet === 'boolean') return windowConfig.isTestnet;
  if (netOverride && typeof netOverride.isTestnet === 'boolean') return netOverride.isTestnet;
  const host = normalizeHostname(loc && typeof loc.hostname === 'string' ? loc.hostname : '');
  return !host || host.includes('testnet') || host === 'localhost' || host === '127.0.0.1' || host.endsWith('.test');
}

// Resolves the active multi-endpoint configuration.
// - Ignores unauthenticated URL query parameters completely.
// - Keeps testnet and mainnet saved profiles strictly isolated so switching
//   networks never carries over endpoints or Bitcoin checkpoints.
// - Preserves sequential failover order across configured `relays`.
// - Detects any user-configured loopback Esplora endpoint (`http://127.0.0.1` / `http://localhost`)
//   as `isLocalEsplora` (`quorum = 1`) with automatic precedence over remote peers,
//   regardless of which wallet connector is active (and never synthesizes `:7419/api`).
export function resolveEndpoints(opts = {}) {
  const loc = 'loc' in opts ? opts.loc : globalThis.location;
  const storage = 'storage' in opts ? opts.storage : globalThis.localStorage;
  const windowConfig = 'windowConfig' in opts ? opts.windowConfig : globalThis.SEQ_ENDPOINTS;
  const netOverride = 'netOverride' in opts ? opts.netOverride : globalThis.SEQ_NET_CONFIG;

  const rawStored = readStoredEndpoints(storage);
  const isTestnet = detectIsTestnet({
    isTestnet: opts.isTestnet,
    stored: rawStored,
    windowConfig,
    netOverride,
    loc,
  });
  const stored = readStoredProfile(isTestnet, storage, rawStored);

  const defaults = isTestnet ? DEFAULT_ENDPOINTS.testnet : DEFAULT_ENDPOINTS.mainnet;

  const legacyNetSource = (netOverride && typeof netOverride === 'object' && netOverride.base)
    ? { relays: [netOverride.base] }
    : null;

  const directSource = {};
  for (const k of ['sequentiaEsplora', 'bitcoinEsplora', 'relays']) {
    if (Object.prototype.hasOwnProperty.call(opts, k) && opts[k] != null) {
      directSource[k] = opts[k];
    }
  }

  // Only honor windowConfig endpoints if windowConfig does not explicitly target the opposite network.
  const winMatchesNet = !windowConfig || typeof windowConfig.isTestnet !== 'boolean' || windowConfig.isTestnet === isTestnet;
  const effectiveWin = winMatchesNet ? windowConfig : null;

  const sources = [directSource, stored, effectiveWin, legacyNetSource];

  const seqResolved = resolveCategoryList('sequentiaEsplora', sources, defaults.sequentiaEsplora, {
    enforceDistinctNonLoopbackHosts: true,
  });
  const btcResolved = resolveCategoryList('bitcoinEsplora', sources, defaults.bitcoinEsplora, {
    enforceDistinctNonLoopbackHosts: true,
  });
  const relayResolved = resolveCategoryList('relays', sources, defaults.relays);

  // Explicit loopback overrides or loopback entries inside `sequentiaEsplora` / `bitcoinEsplora`
  // take precedence over remote peers regardless of wallet connector.
  const explicitLocalSeq = parseEndpointList(
    opts.localSequentiaEsplora ?? stored?.localSequentiaEsplora ?? effectiveWin?.localSequentiaEsplora ?? [],
    { requireLoopback: true },
  ).urls;
  const loopbackSeqInList = seqResolved.urls.filter(isLoopbackEndpoint);
  const localSeqUrls = explicitLocalSeq.length ? explicitLocalSeq : loopbackSeqInList;
  const isLocalSeq = localSeqUrls.length > 0;
  const effectiveSeqUrls = isLocalSeq ? localSeqUrls : seqResolved.urls;

  const explicitLocalBtc = parseEndpointList(
    opts.localBitcoinEsplora ?? stored?.localBitcoinEsplora ?? effectiveWin?.localBitcoinEsplora ?? [],
    { requireLoopback: true },
  ).urls;
  const loopbackBtcInList = btcResolved.urls.filter(isLoopbackEndpoint);
  const localBtcUrls = explicitLocalBtc.length ? explicitLocalBtc : loopbackBtcInList;
  const isLocalBtc = localBtcUrls.length > 0;
  const effectiveBtcUrls = isLocalBtc ? localBtcUrls : btcResolved.urls;

  // Unlike Esplora quorum (where loopback replaces remote peers), `relays` uses
  // sequential failover, so preserve the user's full configured `relayResolved.urls` order.
  const explicitLocalRelays = parseEndpointList(
    opts.localRelays ?? stored?.localRelays ?? effectiveWin?.localRelays ?? [],
    { requireLoopback: true },
  ).urls;
  let effectiveRelays = [...relayResolved.urls];
  if (explicitLocalRelays.length) {
    if (relayResolved.custom) {
      const merged = [...explicitLocalRelays];
      for (const u of effectiveRelays) if (!merged.includes(u)) merged.push(u);
      effectiveRelays = merged;
    } else {
      effectiveRelays = [...explicitLocalRelays];
    }
  } else if (!relayResolved.custom && loc && typeof loc.origin === 'string') {
    // If hosted on a local loopback server/proxy with no custom relay settings,
    // try the local origin first and fail over sequentially to the default relays.
    const locOrigin = validateEndpointUrl(loc.origin);
    if (locOrigin && isLoopbackEndpoint(locOrigin) && !effectiveRelays.includes(locOrigin)) {
      effectiveRelays = [locOrigin, ...effectiveRelays];
    }
  }

  const localConnectorActive = typeof opts.localConnectorActive === 'boolean'
    ? opts.localConnectorActive
    : safeGetItem(storage, CONNECTOR_STORAGE_KEY) === 'local';
  const storedLocalUrl = validateEndpointUrl(opts.localDaemonUrl ?? safeGetItem(storage, LOCAL_URL_STORAGE_KEY) ?? '');
  const localDaemonUrl = localConnectorActive
    ? ((storedLocalUrl && isLoopbackEndpoint(storedLocalUrl)) ? storedLocalUrl : LOCAL_DEFAULT_DAEMON_URL)
    : null;

  let bitcoinCheckpoint = null;
  for (const src of [opts, stored, effectiveWin]) {
    if (src && src.bitcoinCheckpoint != null) {
      const cp = validateCheckpoint(src.bitcoinCheckpoint);
      if (cp) { bitcoinCheckpoint = cp; break; }
    }
  }

  // Pre-swap client-side header & Merkle verification is ON by default.
  let verifyBeforeSwap = true;
  for (const src of [opts, stored, effectiveWin]) {
    if (src && typeof src.verifyBeforeSwap === 'boolean') {
      verifyBeforeSwap = src.verifyBeforeSwap;
      break;
    }
  }

  let requireFullQuorum = false;
  for (const src of [opts, stored, effectiveWin]) {
    if (src && typeof src.requireFullQuorum === 'boolean') {
      requireFullQuorum = src.requireFullQuorum;
      break;
    }
  }

  const isLocalEsplora = isLocalSeq || isLocalBtc;

  return Object.freeze({
    isTestnet,
    isLocalEsplora,
    isLocalOverride: isLocalEsplora,
    localEsplora: Object.freeze({
      sequentia: isLocalSeq,
      bitcoin: isLocalBtc,
    }),
    localConnectorActive,
    localDaemonUrl,
    sequentiaEsplora: Object.freeze(effectiveSeqUrls),
    bitcoinEsplora: Object.freeze(effectiveBtcUrls),
    relays: Object.freeze(effectiveRelays),
    bitcoinCheckpoint,
    verifyBeforeSwap,
    requireFullQuorum,
    hasCustom: Object.freeze({
      sequentiaEsplora: seqResolved.custom || explicitLocalSeq.length > 0,
      bitcoinEsplora: btcResolved.custom || explicitLocalBtc.length > 0,
      relays: relayResolved.custom || explicitLocalRelays.length > 0,
    }),
    invalid: Object.freeze({
      sequentiaEsplora: Object.freeze(seqResolved.invalid),
      bitcoinEsplora: Object.freeze(btcResolved.invalid),
      relays: Object.freeze(relayResolved.invalid),
    }),
    quorum: Object.freeze({
      sequentia: isLocalSeq ? 1 : MIN_SEQUENTIA_ENDPOINTS,
      bitcoin: isLocalBtc ? 1 : MIN_BITCOIN_ENDPOINTS,
      isLocalSequentia: isLocalSeq,
      isLocalBitcoin: isLocalBtc,
      isLocalOverride: isLocalSeq && isLocalBtc,
    }),
  });
}

const listeners = new Set();
export function onEndpointsChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function notifyEndpointsChanged() {
  const current = resolveEndpoints();
  for (const fn of [...listeners]) {
    try { fn(current); } catch { /* ignore listener failure */ }
  }
}

export function saveEndpointSettings(next, {
  storage = globalThis.localStorage,
  requireQuorumCounts = false,
  loc = globalThis.location,
} = {}) {
  if (!next || typeof next !== 'object') throw new Error('Invalid endpoint settings object');

  const rawExisting = readStoredEndpoints(storage);
  let targetIsTestnet;
  if (typeof next.isTestnet === 'boolean') {
    targetIsTestnet = next.isTestnet;
  } else if (next.network === 'testnet' || next.network === 'mainnet') {
    targetIsTestnet = next.network === 'testnet';
  } else {
    targetIsTestnet = detectIsTestnet({ stored: rawExisting, loc });
  }
  const netKey = targetIsTestnet ? 'testnet' : 'mainnet';
  const otherKey = targetIsTestnet ? 'mainnet' : 'testnet';

  const prevSame = readStoredProfile(netKey, storage, rawExisting);
  const prevOther = readStoredProfile(otherKey, storage, rawExisting);
  const profile = prevSame ? { ...prevSame } : {};

  const checkCategory = (key, label, minRemoteCount, enforceDistinctHosts) => {
    if (!(key in next)) return;
    if (next[key] == null) {
      delete profile[key];
      return;
    }
    const rawItems = splitEndpointInput(next[key]);
    if (!rawItems.length) {
      throw new Error(`${label}: enter at least one valid endpoint URL`);
    }
    const { urls, invalid, duplicateHosts } = parseEndpointList(rawItems, {
      enforceDistinctNonLoopbackHosts: enforceDistinctHosts,
    });
    if (invalid.length) {
      throw new Error(`${label}: invalid URL "${invalid[0]}" (use https://, or http://127.0.0.1 / http://localhost)`);
    }
    if (enforceDistinctHosts && duplicateHosts.length) {
      throw new Error(`${label}: duplicate peer hostname "${duplicateHosts[0]}" (independent peers must use distinct hostnames)`);
    }
    const hasLoopback = urls.some(isLoopbackEndpoint);
    const distinctHosts = countDistinctPeerHosts(urls);
    if (requireQuorumCounts && !hasLoopback && distinctHosts < minRemoteCount) {
      throw new Error(`${label}: configure at least ${minRemoteCount} independent hostnames (or a 127.0.0.1 / localhost loopback endpoint)`);
    }
    profile[key] = urls;
  };

  checkCategory('sequentiaEsplora', 'Sequentia Esplora endpoints', MIN_SEQUENTIA_ENDPOINTS, true);
  checkCategory('bitcoinEsplora', 'Bitcoin Esplora endpoints', MIN_BITCOIN_ENDPOINTS, true);
  checkCategory('relays', 'Order-book endpoints', 1, false);

  for (const [key, label] of [
    ['localSequentiaEsplora', 'Local Sequentia loopback endpoint'],
    ['localBitcoinEsplora', 'Local Bitcoin loopback endpoint'],
    ['localRelays', 'Local order-book loopback endpoint'],
  ]) {
    if (key in next) {
      if (next[key] == null) {
        delete profile[key];
      } else {
        const items = splitEndpointInput(next[key]);
        if (items.length) {
          const { urls, invalid } = parseEndpointList(items, { requireLoopback: true });
          if (invalid.length) {
            throw new Error(`${label}: "${invalid[0]}" must use http://127.0.0.1 or http://localhost`);
          }
          profile[key] = urls;
        } else {
          delete profile[key];
        }
      }
    }
  }

  if ('bitcoinCheckpoint' in next) {
    if (next.bitcoinCheckpoint == null) {
      delete profile.bitcoinCheckpoint;
    } else {
      const cp = validateCheckpoint(next.bitcoinCheckpoint);
      if (cp === undefined) {
        throw new Error('Bitcoin checkpoint requires a non-negative block height and a 64-character hex block hash');
      }
      if (cp) profile.bitcoinCheckpoint = cp;
      else delete profile.bitcoinCheckpoint;
    }
  }

  if (typeof next.verifyBeforeSwap === 'boolean') {
    profile.verifyBeforeSwap = next.verifyBeforeSwap;
  }
  if (typeof next.requireFullQuorum === 'boolean') {
    profile.requireFullQuorum = next.requireFullQuorum;
  }

  if (!storage || typeof storage.setItem !== 'function') {
    throw new Error('Browser localStorage is unavailable');
  }

  const profiles = {};
  if (prevOther && Object.keys(prevOther).length > 0) {
    profiles[otherKey] = prevOther;
  }
  if (Object.keys(profile).length > 0) {
    profiles[netKey] = profile;
  }

  const envelope = {
    activeNetwork: netKey,
    profiles,
  };
  storage.setItem(ENDPOINTS_STORAGE_KEY, JSON.stringify(envelope));
  notifyEndpointsChanged();
  return resolveEndpoints({ storage, loc });
}

export function resetEndpointSettings({
  storage = globalThis.localStorage,
  network = null,
} = {}) {
  if (storage && typeof storage.removeItem === 'function') {
    if (network === 'testnet' || network === 'mainnet') {
      const rawExisting = readStoredEndpoints(storage);
      const otherKey = network === 'testnet' ? 'mainnet' : 'testnet';
      const otherProfile = readStoredProfile(otherKey, storage, rawExisting);
      if (otherProfile && Object.keys(otherProfile).length > 0) {
        storage.setItem(ENDPOINTS_STORAGE_KEY, JSON.stringify({
          activeNetwork: network,
          profiles: { [otherKey]: otherProfile },
        }));
      } else {
        storage.removeItem(ENDPOINTS_STORAGE_KEY);
      }
    } else {
      storage.removeItem(ENDPOINTS_STORAGE_KEY);
    }
  }
  notifyEndpointsChanged();
  return resolveEndpoints({ storage });
}

export function withTimeoutSignal(init = {}, timeoutMs = DEFAULT_FETCH_TIMEOUT_MS) {
  if (init && init.signal) return init;
  if (!(timeoutMs > 0) || typeof AbortSignal === 'undefined' || typeof AbortSignal.timeout !== 'function') {
    return init || {};
  }
  return { ...(init || {}), signal: AbortSignal.timeout(timeoutMs) };
}

// Fetches `subPath` sequentially across the configured `endpoints` list ONLY
// (zero fallback to unconfigured origins), with a 10s per-request timeout.
export async function fetchFromEndpoints(
  endpoints,
  subPath = '',
  init = { cache: 'no-store' },
  fetchFn = globalThis.fetch,
  { timeoutMs = DEFAULT_FETCH_TIMEOUT_MS } = {},
) {
  const list = Array.isArray(endpoints) ? endpoints : [];
  if (!list.length) throw new Error('No valid endpoint configured');
  let lastErr = null;
  for (const base of list) {
    const valid = validateEndpointUrl(base);
    if (!valid) {
      lastErr = new Error('Invalid endpoint URL');
      continue;
    }
    const url = subPath ? (valid + (subPath.startsWith('/') ? subPath : '/' + subPath)) : valid;
    try {
      const resp = await fetchFn(url, withTimeoutSignal(init, timeoutMs));
      if (!resp.ok) {
        lastErr = new Error('HTTP ' + resp.status);
        continue;
      }
      return resp;
    } catch (e) {
      lastErr = e instanceof Error ? e : new Error(String(e));
    }
  }
  throw lastErr || new Error('All configured endpoints failed');
}

// Fetches and parses JSON across `endpoints`, validating Content-Type and JSON syntax
// inside the failover loop so an HTTP 200 HTML gateway/error page fails over cleanly.
// The error thrown has `status` 404 only when every endpoint asked answered 404: one that is down
// or overloaded may well serve the path, and a 404 from the next one does not speak for it.
// `parse` reads a response's body.
export async function fetchJsonFromEndpoints(
  endpoints,
  subPath = '',
  init = { cache: 'no-store' },
  fetchFn = globalThis.fetch,
  { timeoutMs = DEFAULT_FETCH_TIMEOUT_MS, parse = (resp) => resp.json() } = {},
) {
  const list = Array.isArray(endpoints) ? endpoints : [];
  if (!list.length) throw new Error('No valid endpoint configured');
  let invalid = null, missing = null, failed = null;
  for (const base of list) {
    const valid = validateEndpointUrl(base);
    if (!valid) {
      invalid = new Error('Invalid endpoint URL');
      continue;
    }
    const url = subPath ? (valid + (subPath.startsWith('/') ? subPath : '/' + subPath)) : valid;
    try {
      const resp = await fetchFn(url, withTimeoutSignal(init, timeoutMs));
      if (!resp.ok) {
        const e = Object.assign(new Error('HTTP ' + resp.status), { status: resp.status });
        if (resp.status === 404) missing = e; else failed = e;
        continue;
      }
      if (resp.headers && typeof resp.headers.get === 'function') {
        const ct = (resp.headers.get('content-type') || '').toLowerCase();
        if (ct && (ct.includes('text/html') || ct.includes('application/xhtml'))) {
          failed = new Error('Unexpected HTML content-type from JSON endpoint');
          continue;
        }
      }
      const parsed = await parse(resp);
      if (parsed === null || typeof parsed !== 'object') {
        failed = new Error('Invalid JSON payload from endpoint');
        continue;
      }
      return parsed;
    } catch (e) {
      failed = e instanceof Error ? e : new Error(String(e));
    }
  }
  throw failed || missing || invalid || new Error('All configured endpoints failed');
}
