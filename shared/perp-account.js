// Opening a perpetuals account and moving its margin: when each is offered, and what is asked of
// the wallet. The requests are those of sequentia-extension/doc/PROVIDER.md, no field more:
//   pledgePerpBtc      { sats }
//   exitPerpAccount    no parameters
//   openPerpAccount    { asset, amount }
//   splicePerpAccount  { direction: 'deposit' | 'withdraw', asset, amount }
// `asset` is a 64-hex id out of the registry's verified entries (shared/meta.js,
// settlementAssets), `amount` a decimal string of whole atoms.
import { amountAtoms } from './market-book.js';
import { E8, MIN_PLEDGE_SATS, portfolioHealth, formatFixed } from './perp-math.js';

// The most one deposit or withdrawal may name, as the wallet's contract has it.
export const MAX_MARGIN_ATOMS = 400_000_000n * 100_000_000n;

// An account the wallet answers for and that nothing was ever put into and no order rests on.
export const isEmptyAccount = (a) => a.settleBalance === 0n && a.realizedPnl === 0n && a.btcPledge == null
  && a.aux.length === 0 && a.positions.length === 0 && (!a.orders || a.orders.length === 0);

// What the page offers: 'open', 'adjust' or null. `kind` is how the account was read ('none',
// 'unserved', 'unread', 'unopened' or 'ready'); only an answer of the wallet leads to an offer.
export function marginAction({ kind, data }, { canOpen = false, canSplice = false } = {}) {
  if (kind === 'unopened' || (kind === 'ready' && isEmptyAccount(data))) return canOpen ? 'open' : null;
  return kind === 'ready' && canSplice ? 'adjust' : null;
}

// A pledge and an exit both need an existing account and an explicit wallet capability.
export function vaultActions({ kind, data }, features, { canPledge, canExit }) {
  if (!features.has('perp-vault') || kind !== 'ready' || isEmptyAccount(data)) return {};
  return {
    canPledge,
    exit: canExit ? { method: 'exitPerpAccount' } : null,
  };
}

// A disconnected visitor can still preview the amount. Only a wallet offering the action
// gets a request, and only the decimal integer number of satoshis goes to it.
export function planPledge({ text, have = null, data = null, canPledge = false }) {
  const locked = data?.btcPledge;
  if (locked) return { why: `${formatFixed(locked.sats, 8)} BTC is pledged already. You can pledge more once it is released.` };
  if (!String(text || '').trim()) return { why: '' };
  let sats;
  try { sats = amountAtoms(text, 8); } catch (e) { return { why: e.message[0].toUpperCase() + e.message.slice(1) + '.' }; }
  if (sats < MIN_PLEDGE_SATS) return { sats, why: `The smallest amount is ${formatFixed(MIN_PLEDGE_SATS, 8)} BTC.` };
  if (sats > 21_000_000n * E8) return { why: 'This amount is too large.' };
  if (have != null && sats > have) return { sats, why: 'This is more BTC than your wallet has.' };
  if (!data || !canPledge) return { sats, why: null };
  return { sats, why: null, method: 'pledgePerpBtc', params: { sats: sats.toString() } };
}

// The assets an account's margin can move in. Bridged USDC settles an account in USDC, and a
// wallet may name either; an account keeps its decimals. One not opened yet takes any of them, those
// that the relay's live `makers` (shared/perp-relay.js) open accounts in first. The wallet finds the
// maker, so an asset none of them names is still offered, and with no makers read the order is as it was.
export function marginAssets(assets, data, makers = null) {
  if (!data || isEmptyAccount(data)) {
    const taken = new Set((makers || []).map((m) => m.settleAsset));
    return [...assets.filter((a) => taken.has(a.id)), ...assets.filter((a) => !taken.has(a.id))];
  }
  const family = (ticker) => ticker.replace(/\.e$/, '');
  return assets.filter((a) => family(a.ticker) === family(data.settleTicker) && 10n ** BigInt(8 - a.precision) === data.settleScale);
}

// The atoms of `asset` the wallet can pay with, or null while its balances are not known.
// An explicit empty `spendable` object means a read snapshot with nothing spendable (0n).
export function walletAtoms({ account, balancesError, btc, spendable, held }, asset) {
  if (!account || balancesError) return null;
  // Pledges lock coins on Bitcoin. spendable.BTC only counts the wallet's Bitcoin ark.
  if (asset === 'BTC') {
    const sats = btc ?? held?.BTC;
    return typeof sats === 'string' && /^\d+$/.test(sats) ? BigInt(sats) : null;
  }
  if (spendable && typeof spendable === 'object' && !Array.isArray(spendable)) {
    try { return BigInt(spendable[asset] ?? 0); } catch { return null; }
  }
  const all = held || {};
  if (!Object.keys(all).length) return null;
  try { return BigInt(all[asset] ?? 0); } catch { return null; }
}

// What a dialog's fields ask for: { amount, after, why, method, params }. `why` says what stands
// in the way ('' while nothing is typed), and only without one is there a `method` to ask for.
// `after` is the margin left to trade with, in 1/1e8 USD, or null when it cannot be counted.
export function planMargin({ action, direction = 'deposit', asset, text, have = null, data = null, feeds = null }) {
  if (!asset) return { why: 'No verified settlement asset is available for this right now.' };
  if (!String(text || '').trim()) return { why: '' };
  let amount;
  try { amount = amountAtoms(text, asset.precision); } catch (e) { return { why: e.message[0].toUpperCase() + e.message.slice(1) + '.' }; }
  const out = { amount, after: null, why: null };
  const withdraw = action === 'adjust' && direction === 'withdraw';
  if (amount > MAX_MARGIN_ATOMS) return { ...out, why: 'This amount is too large.' };
  if (!withdraw && have != null && amount > have) return { ...out, why: `This is more ${asset.ticker} than your wallet has.` };
  if (withdraw && amount > data.settleBalance) return { ...out, why: `Your account holds ${formatFixed(data.settleBalance, asset.precision)} ${asset.ticker}.` };
  if (action === 'open') out.after = amount * 10n ** BigInt(8 - asset.precision);
  else {
    const settleBalance = data.settleBalance + (withdraw ? -amount : amount);
    // With no position and no other collateral nothing has to be priced.
    try { out.after = portfolioHealth({ ...data, settleBalance }, feeds || {}).available; } catch { /* a price is missing */ }
    if (withdraw && out.after == null) return { ...out, why: 'Your margin cannot be counted right now.' };
    if (withdraw && out.after < 0n) return { ...out, why: 'Your positions need this margin. Withdraw less, or reduce them first.' };
  }
  const move = { asset: asset.id, amount: amount.toString() };
  return action === 'open' ? { ...out, method: 'openPerpAccount', params: move } : { ...out, method: 'splicePerpAccount', params: { direction, ...move } };
}
