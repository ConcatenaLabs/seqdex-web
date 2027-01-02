// Relay book client. Each surface reads its own mount; there is no unified
// book by design.
//   LNDEX        -> /seqob-pln  (only offers with lightning.ln_direction 2 or 3)
//   On-chain DEX -> /seqob      (same-chain, covenant, cross-chain BTC)
//   Confidential -> /seqob-conf (markets with pair.confidential == true)
import {
  resolveEndpoints,
  fetchJsonFromEndpoints,
  countDistinctPeerHosts,
  isLoopbackEndpoint,
  MIN_SEQUENTIA_ENDPOINTS,
  MIN_BITCOIN_ENDPOINTS,
} from './endpoints.js';
import {
  VerificationError,
  verifyTransactionBeforeSwap,
  verifyChainTipBeforeSwap,
  verifyBitcoinChainAcrossPeers,
  assertSequentiaAnchorSupremacy,
  isHashHex,
} from './light-verify.js';

export const MOUNT_PATHS = Object.freeze({
  ln: '/seqob-pln',
  chain: '/seqob',
  conf: '/seqob-conf',
  chan: '/seqob-chan', // reserved for the P2P channel-offer book; not deployed, no page reads it
});

export function mountUrls(mount, endpoints = resolveEndpoints()) {
  const suffix = MOUNT_PATHS[mount];
  if (!suffix) throw new Error('unknown relay mount: ' + mount);
  return (endpoints.relays || []).map((base) => (base.endsWith(suffix) ? base : base + suffix));
}

export const MOUNTS = Object.freeze({
  get ln() { return mountUrls('ln')[0] || MOUNT_PATHS.ln; },
  get chain() { return mountUrls('chain')[0] || MOUNT_PATHS.chain; },
  get conf() { return mountUrls('conf')[0] || MOUNT_PATHS.conf; },
  get chan() { return mountUrls('chan')[0] || MOUNT_PATHS.chan; },
});

export async function relayGetJSON(mount, subPath, {
  endpoints = resolveEndpoints(),
  fetchFn = globalThis.fetch,
  signal,
  parse,
} = {}) {
  const bases = mountUrls(mount, endpoints);
  return await fetchJsonFromEndpoints(bases, subPath, { cache: 'no-store', signal }, fetchFn, { parse });
}

export async function markets(mount, opts) {
  const j = await relayGetJSON(mount, '/v1/markets', opts);
  return (j.markets || []).map((m) => ({
    base: m.pair.base_asset, quote: m.pair.quote_asset,
    confidential: !!m.pair.confidential,
    bestBid: m.best_bid, bestAsk: m.best_ask, last: m.last_price,
    nOrders: Number(m.n_orders || 0),
  }));
}

export async function orderbook(mount, base, quote, opts) {
  // The blinded book is a separate namespace on its relay, selected by query.
  const q = mount === 'conf' ? '?confidential=1' : '';
  const j = await relayGetJSON(mount, `/v1/market/${encodeURIComponent(base)}/${encodeURIComponent(quote)}/orderbook${q}`, opts);
  // statuses[i] is offers[i]'s live state: what it can be filled for now.
  return (j.offers || []).map((o, i) => {
    const st = (j.statuses || [])[i];
    return normalizeOffer(st && st.active_amount != null ? { ...o, _active: String(st.active_amount) } : o);
  }).filter(Boolean);
}

// One offer, normalized for display. Prices are quote-atoms per base-unit,
// computed from the authenticated amounts, never from relay summary fields.
function normalizeOffer(o) {
  try {
    const baseAmt = BigInt(o.base_amount);
    if (baseAmt <= 0n) return null;
    const isBid = o.trade_dir === 'TRADE_DIR_BUY';           // maker buys base = a bid
    const quoteAmt = BigInt(isBid ? o.offer_amount : o.want_amount);
    return {
      id: o.offer_id,
      side: isBid ? 'bid' : 'ask',
      baseAtoms: baseAmt,
      quoteAtoms: quoteAmt,
      partial: !!o.allow_partial,
      minFill: BigInt(o.min_fill || 0),
      expiresAt: Number(o.expires_at_unix || 0),
      maker: o.maker_pubkey,
      lnDirection: o.lightning ? Number(o.lightning.ln_direction ?? -1) : null,
      confidential: !!o.confidential,
      covenant: !!o.covenant,
      resting: !!o.resting_leaf,
      raw: o,
    };
  } catch { return null; }
}

// The LNDEX surface: both legs Lightning, nothing else. Offer families by
// ln_direction (seqdex offer.proto LightningTerms.ln_direction; families per
// seqob-crosser/norm.go on seqdex's phase3-pure-ln branch): 0/1 submarine,
// 2/3 pure LN, 4/5 sub-asset. Only the pure family belongs here.
export function pureLnOnly(offers) {
  return offers.filter((o) => o.lnDirection === 2 || o.lnDirection === 3);
}

// The relay sweeps expiry on an interval; between sweeps an expired offer is
// still served, and a ticket on it can only fail.
export function unexpired(offers, nowSec = Math.floor(Date.now() / 1000)) {
  return offers.filter((o) => !o.expiresAt || o.expiresAt > nowSec);
}

// map with at most `limit` calls in flight; order of results is preserved.
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

// The LNDEX market list. /v1/markets on the pure-LN relay counts every offer
// family in n_orders (submarine, pure, sub-asset together), so a market can
// show a count and have nothing this surface will list. Each market's book
// is read once and the list is rebuilt from what is actually pure-LN and
// live: markets with none are dropped, and nOrders becomes the pure-LN count.
// A market whose book cannot be read is dropped too rather than shown with a
// number nobody verified.
export async function pureLnMarkets(mount = 'ln', mkts = null, concurrency = 6) {
  const list = mkts || await markets(mount);
  const scanned = await mapLimit(list, concurrency, async (m) => {
    try {
      const offers = unexpired(pureLnOnly(await orderbook(mount, m.base, m.quote)));
      return { ...m, nOrders: offers.length };
    } catch { return null; }
  });
  return scanned.filter((m) => m && m.nOrders > 0);
}

// price as a display number: quote units per base unit.
export function priceOf(o, basePrec, quotePrec) {
  const b = Number(o.baseAtoms) / Math.pow(10, basePrec);
  const q = Number(o.quoteAtoms) / Math.pow(10, quotePrec);
  if (!(b > 0)) return 0;
  return q / b;
}

// Extracts funding and live partial-fill remainder txids from covenant and pool
// offers, failing closed if any covenant, pool, or remainder entry carries a
// missing or malformed 64-hex txid (never silently downgrading a broken on-chain
// offer to tip-only verification).
export function extractCovenantTxids(offers) {
  const list = Array.isArray(offers) ? offers : (offers ? [offers] : []);
  const txids = [];
  const seen = new Set();
  const addTxid = (txid, label) => {
    if (!isHashHex(txid)) {
      throw new VerificationError('OFFER_TXID_INVALID', `${label} has missing or malformed 64-hex funding txid`);
    }
    const lc = txid.toLowerCase();
    if (!seen.has(lc)) {
      seen.add(lc);
      txids.push(lc);
    }
  };

  const addOutpointOrTxid = (val, label) => {
    if (typeof val === 'string') {
      const head = val.includes(':') ? val.split(':')[0] : val;
      addTxid(head, label);
      return;
    }
    if (val && typeof val === 'object') {
      const t = val.txid ?? val.remainder_txid ?? val.remainderTxid
        ?? (typeof val.outpoint === 'string' ? val.outpoint.split(':')[0] : undefined);
      addTxid(t, label);
      return;
    }
    addTxid(null, label);
  };

  const addRemaindersCollection = (rems, label) => {
    if (rems == null) return;
    if (typeof rems === 'string') {
      addOutpointOrTxid(rems, label);
      return;
    }
    if (rems instanceof Map) {
      for (const [k, v] of rems.entries()) {
        if (v && typeof v === 'object') {
          addOutpointOrTxid(v, label);
        } else if (typeof k === 'string' && (k.includes(':') || isHashHex(k))) {
          addOutpointOrTxid(k, label);
        } else if (typeof v === 'string') {
          addOutpointOrTxid(v, label);
        } else {
          addOutpointOrTxid(k, label);
        }
      }
      return;
    }
    if (Array.isArray(rems)) {
      for (const entry of rems) {
        addOutpointOrTxid(entry, label);
      }
      return;
    }
    if (typeof rems === 'object') {
      if (
        rems.txid !== undefined
        || rems.remainder_txid !== undefined
        || rems.remainderTxid !== undefined
        || rems.outpoint !== undefined
      ) {
        addOutpointOrTxid(rems, label);
        return;
      }
      for (const [k, v] of Object.entries(rems)) {
        if (v && typeof v === 'object') {
          addOutpointOrTxid(v, label);
        } else if (k.includes(':') || isHashHex(k)) {
          addOutpointOrTxid(k, label);
        } else if (typeof v === 'string') {
          addOutpointOrTxid(v, label);
        } else {
          addOutpointOrTxid(k, label);
        }
      }
      return;
    }
    addTxid(null, label);
  };

  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const raw = (item.raw && typeof item.raw === 'object') ? item.raw : item;

    const hasCovenant = Boolean(raw.covenant || raw.Covenant || item.covenant === true);
    if (hasCovenant) {
      const cov = raw.covenant || raw.Covenant;
      if (!cov || typeof cov !== 'object') {
        throw new VerificationError('OFFER_TXID_INVALID', 'Covenant offer is missing covenant outpoint');
      }
      addTxid(cov.covenant_txid ?? cov.covenantTxid, 'Covenant offer');
      const covRem = cov.remainder_txid ?? cov.remainderTxid;
      if (covRem !== undefined && covRem !== null) {
        addOutpointOrTxid(covRem, 'Covenant remainder');
      }
    }

    const hasPool = Boolean(raw.pool || raw.Pool || item.pool === true);
    if (hasPool) {
      const pool = raw.pool || raw.Pool;
      if (!pool || typeof pool !== 'object') {
        throw new VerificationError('OFFER_TXID_INVALID', 'Pool offer is missing pool outpoints');
      }
      addTxid(pool.base_txid ?? pool.baseTxid, 'Pool base coin');
      addTxid(pool.quote_txid ?? pool.quoteTxid, 'Pool quote coin');
      const poolRem = pool.remainder_txid ?? pool.remainderTxid;
      if (poolRem !== undefined && poolRem !== null) {
        addOutpointOrTxid(poolRem, 'Pool remainder');
      }
    }

    const directRem = item.remainder_txid ?? item.remainderTxid ?? raw.remainder_txid ?? raw.remainderTxid;
    if (directRem !== undefined && directRem !== null) {
      addOutpointOrTxid(directRem, 'Offer remainder');
    }
    if (raw.remainders !== undefined && raw.remainders !== null) {
      addRemaindersCollection(raw.remainders, 'Offer remainder');
    }
    if (item !== raw && item.remainders !== undefined && item.remainders !== null) {
      addRemaindersCollection(item.remainders, 'Offer remainder');
    }

    if (!hasCovenant && !hasPool && (item.covenantTxid !== undefined || item.txid !== undefined)) {
      addTxid(item.covenantTxid ?? item.txid, 'Offer');
    }
  }
  return txids;
}

export function shouldVerifyBeforeSwap(endpoints = resolveEndpoints()) {
  if (!endpoints) return false;
  return endpoints.verifyBeforeSwap !== false;
}

export function resolveQuorumPolicy(endpoints, requireFullQuorum = undefined) {
  const seqUrls = endpoints.sequentiaEsplora || [];
  const btcUrls = endpoints.bitcoinEsplora || [];
  const localSeq = Boolean(
    endpoints.quorum?.isLocalSequentia
    ?? endpoints.localEsplora?.sequentia
    ?? (endpoints.isLocalOverride && seqUrls.length > 0 && seqUrls.every(isLoopbackEndpoint)),
  );
  const localBtc = Boolean(
    endpoints.quorum?.isLocalBitcoin
    ?? endpoints.localEsplora?.bitcoin
    ?? (endpoints.isLocalOverride && btcUrls.length > 0 && btcUrls.every(isLoopbackEndpoint)),
  );
  const full = typeof requireFullQuorum === 'boolean' ? requireFullQuorum : Boolean(endpoints.requireFullQuorum);

  const seqHostCount = countDistinctPeerHosts(seqUrls);
  const btcHostCount = countDistinctPeerHosts(btcUrls);

  let minSequentiaPeers = MIN_SEQUENTIA_ENDPOINTS;
  let quorumWarning = null;
  if (localSeq) {
    minSequentiaPeers = 1;
  } else if (!full && seqHostCount >= 1 && seqHostCount < MIN_SEQUENTIA_ENDPOINTS) {
    minSequentiaPeers = seqHostCount;
    quorumWarning = `Verified raw headers against ${seqHostCount} of ${MIN_SEQUENTIA_ENDPOINTS} recommended Sequentia peers — add independent endpoints in Endpoints for full multi-peer quorum.`;
  }

  let minBitcoinPeers = MIN_BITCOIN_ENDPOINTS;
  if (localBtc) {
    minBitcoinPeers = 1;
  } else if (!full && btcHostCount >= 1 && btcHostCount < MIN_BITCOIN_ENDPOINTS) {
    minBitcoinPeers = btcHostCount;
    if (!quorumWarning) {
      quorumWarning = `Verified Bitcoin PoW headers against ${btcHostCount} of ${MIN_BITCOIN_ENDPOINTS} recommended Bitcoin peers — add independent endpoints in Endpoints for full multi-peer quorum.`;
    }
  }

  return {
    localSeq,
    localBtc,
    minSequentiaPeers,
    minBitcoinPeers,
    quorumWarning,
    isTestnet: Boolean(endpoints.isTestnet),
  };
}

export async function verifyOfferOnChain(offer, {
  endpoints = resolveEndpoints(),
  checkpoint = endpoints.bitcoinCheckpoint,
  requireFullQuorum,
  fetchFn = globalThis.fetch,
  minAnchorConfirmations = 1,
  powLimit,
  isTestnet,
  enforceDifficulty = true,
  minChainWork = null,
  posFinalityHeight = null,
  timeoutMs,
} = {}) {
  const policy = resolveQuorumPolicy(endpoints, requireFullQuorum);
  const testnetFlag = typeof isTestnet === 'boolean' ? isTestnet : policy.isTestnet;
  const txids = extractCovenantTxids(offer);

  if (!txids.length) {
    const tip = await verifyChainTipBeforeSwap({
      checkpoint,
      sequentiaEndpoints: endpoints.sequentiaEsplora,
      bitcoinEndpoints: endpoints.bitcoinEsplora,
      localSequentiaOverride: policy.localSeq,
      localBitcoinOverride: policy.localBtc,
      minSequentiaPeers: policy.minSequentiaPeers,
      minBitcoinPeers: policy.minBitcoinPeers,
      minAnchorConfirmations,
      fetchFn,
      powLimit,
      isTestnet: testnetFlag,
      enforceDifficulty,
      minChainWork,
      posFinalityHeight,
      timeoutMs,
    });
    return Object.freeze({ ...tip, quorumWarning: policy.quorumWarning });
  }

  // 1. Fetch and verify Sequentia transaction headers + Merkle proofs FIRST.
  const seqResults = [];
  for (const txid of txids) {
    seqResults.push(await verifyTransactionBeforeSwap({
      txid,
      checkpoint: null,
      verifiedBitcoinChain: null,
      sequentiaEndpoints: endpoints.sequentiaEsplora,
      bitcoinEndpoints: endpoints.bitcoinEsplora,
      localSequentiaOverride: policy.localSeq,
      localBitcoinOverride: policy.localBtc,
      minSequentiaPeers: policy.minSequentiaPeers,
      minBitcoinPeers: policy.minBitcoinPeers,
      minAnchorConfirmations,
      fetchFn,
      powLimit,
      isTestnet: testnetFlag,
      enforceDifficulty,
      minChainWork,
      posFinalityHeight,
      timeoutMs,
    }));
  }

  // 2. Verify the Bitcoin PoW header chain from checkpoint ONCE (using incremental cache),
  //    then check Bitcoin anchoring supremacy on each verified Sequentia header.
  let verifiedBitcoinChain = null;
  if (checkpoint != null) {
    const btcQuorum = await verifyBitcoinChainAcrossPeers({
      checkpoint,
      bitcoinEndpoints: endpoints.bitcoinEsplora,
      localOverride: policy.localBtc,
      minQuorum: policy.minBitcoinPeers,
      fetchFn,
      powLimit,
      isTestnet: testnetFlag,
      enforceDifficulty,
      minChainWork,
      timeoutMs,
    });
    verifiedBitcoinChain = btcQuorum.value;
  }

  const results = seqResults.map((seqRes) => {
    const anchorVerdict = verifiedBitcoinChain
      ? assertSequentiaAnchorSupremacy(seqRes.sequentiaHeader, verifiedBitcoinChain, { minAnchorConfirmations })
      : null;
    return Object.freeze({
      ...seqRes,
      bitcoinChain: verifiedBitcoinChain,
      anchorVerdict,
    });
  });

  return Object.freeze({
    ...results[0],
    allTransactions: Object.freeze(results),
    quorumWarning: policy.quorumWarning,
  });
}

export async function verifyPreSwapQuorum({
  offers = [],
  endpoints = resolveEndpoints(),
  checkpoint = endpoints.bitcoinCheckpoint,
  requireFullQuorum,
  fetchFn = globalThis.fetch,
  minAnchorConfirmations = 1,
  powLimit,
  isTestnet,
  enforceDifficulty = true,
  minChainWork = null,
  posFinalityHeight = null,
  timeoutMs,
} = {}) {
  const policy = resolveQuorumPolicy(endpoints, requireFullQuorum);
  const testnetFlag = typeof isTestnet === 'boolean' ? isTestnet : policy.isTestnet;
  const txids = extractCovenantTxids(offers);

  if (!txids.length) {
    // `verifyChainTipBeforeSwap` fetches Sequentia common tip & raw header FIRST,
    // then verifies the Bitcoin PoW header chain from checkpoint ONCE.
    const tip = await verifyChainTipBeforeSwap({
      checkpoint,
      sequentiaEndpoints: endpoints.sequentiaEsplora,
      bitcoinEndpoints: endpoints.bitcoinEsplora,
      localSequentiaOverride: policy.localSeq,
      localBitcoinOverride: policy.localBtc,
      minSequentiaPeers: policy.minSequentiaPeers,
      minBitcoinPeers: policy.minBitcoinPeers,
      minAnchorConfirmations,
      fetchFn,
      powLimit,
      isTestnet: testnetFlag,
      enforceDifficulty,
      minChainWork,
      posFinalityHeight,
      timeoutMs,
    });
    return Object.freeze({
      mode: 'tip',
      tip,
      transactions: Object.freeze([]),
      quorumWarning: policy.quorumWarning,
    });
  }

  // 1. Fetch and verify Sequentia transaction headers + Merkle proofs FIRST.
  const seqResults = [];
  for (const txid of txids) {
    seqResults.push(await verifyTransactionBeforeSwap({
      txid,
      checkpoint: null,
      verifiedBitcoinChain: null,
      sequentiaEndpoints: endpoints.sequentiaEsplora,
      bitcoinEndpoints: endpoints.bitcoinEsplora,
      localSequentiaOverride: policy.localSeq,
      localBitcoinOverride: policy.localBtc,
      minSequentiaPeers: policy.minSequentiaPeers,
      minBitcoinPeers: policy.minBitcoinPeers,
      minAnchorConfirmations,
      fetchFn,
      powLimit,
      isTestnet: testnetFlag,
      enforceDifficulty,
      minChainWork,
      posFinalityHeight,
      timeoutMs,
    }));
  }

  // 2. Verify the Bitcoin PoW header chain from checkpoint ONCE (using incremental cache),
  //    then check Bitcoin anchoring supremacy on each verified Sequentia header.
  let verifiedBitcoinChain = null;
  if (checkpoint != null) {
    const btcQuorum = await verifyBitcoinChainAcrossPeers({
      checkpoint,
      bitcoinEndpoints: endpoints.bitcoinEsplora,
      localOverride: policy.localBtc,
      minQuorum: policy.minBitcoinPeers,
      fetchFn,
      powLimit,
      isTestnet: testnetFlag,
      enforceDifficulty,
      minChainWork,
      timeoutMs,
    });
    verifiedBitcoinChain = btcQuorum.value;
  }

  const verified = seqResults.map((seqRes) => {
    const anchorVerdict = verifiedBitcoinChain
      ? assertSequentiaAnchorSupremacy(seqRes.sequentiaHeader, verifiedBitcoinChain, { minAnchorConfirmations })
      : null;
    return Object.freeze({
      ...seqRes,
      bitcoinChain: verifiedBitcoinChain,
      anchorVerdict,
    });
  });

  return Object.freeze({
    mode: 'transactions',
    tip: null,
    transactions: Object.freeze(verified),
    quorumWarning: policy.quorumWarning,
  });
}
