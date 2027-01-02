// A stand-in for the browser extension's `window.sequentia`, already connected to this site. It
// answers the site's reads from the fixtures and refuses everything else aloud, so no check can
// place an order or ask for an approval without saying so.
import { ADDRESS, perpAccount, wallet } from './fixtures.mjs';

const ACCOUNT = { address: ADDRESS };
const USER = {
  getAccounts: { accounts: [ACCOUNT] },
  getBalances: wallet.balances,
  getOrders: wallet.orders,
};
const DEVELOPER = {
  lnChannels: wallet.channels,
  getLeafOperator: wallet.operator,
  getLeafBalances: wallet.leaves,
  getLeafTakes: { takes: [] },
  getLeafOrders: { orders: [] },
  getRestingOrders: { orders: [] },
};
// What a wallet that offers perpetuals answers. Its requests that ask for an approval are
// kept in `window.perpRequests`, for a check to read, and answered as if approved.
const PERPS = {
  getPerpAccount: perpAccount,
  openPerpAccount: { txid: 'd1'.repeat(32) },
  splicePerpAccount: { txid: 'd2'.repeat(32) },
  placePerpOrder: { filled: '100000000' },
  cancelPerpOrder: {},
  pledgePerpBtc: { txid: 'd3'.repeat(32) },
  exitPerpAccount: { txid: 'd4'.repeat(32) },
};

function install({ answers, refusals, then }) {
  window.perpRequests = [];
  // A check may change what the wallet answers from here on.
  window.walletAnswers = answers;
  window.sequentia = {
    isSequentia: true,
    on() {},
    async request({ method, params }) {
      if (/^(open|splice|place|cancel|pledge|exit)Perp/.test(method) && Object.hasOwn(answers, method)) window.perpRequests.push({ method, params: structuredClone(params) });
      if (Object.hasOwn(refusals, method)) throw new Error(refusals[method]);
      if (Object.hasOwn(answers, method)) {
        // An answer that depends on the request's `asset` is written { byAsset: { <asset>: answer } }.
        const a = answers[method], answer = a && a.byAsset ? a.byAsset[params.asset] : a;
        Object.assign(answers, then[method]);
        if (answer !== undefined) return structuredClone(answer);
      }
      console.error('[wallet stand-in] unexpected request: ' + method);
      throw new Error('not served: ' + method);
    },
  };
}

// wallet: 'user', 'developer', or 'perps' for a wallet in user mode that offers perpetuals; or
// { mode, answers, without, refusals, then }: one of those with `answers` of its own, `without`
// the methods named, one that fails the methods of `refusals` with the words given, and one that
// answers as `then[method]` says once that method was approved.
export function connectedWallet(page, wallet) {
  const { mode, features = mode === 'perps' ? ['perp-vault'] : [], answers: own = {}, without = [], refusals = {}, then = {} } = typeof wallet === 'string' ? { mode: wallet } : wallet;
  const answers = { ...USER, ...(mode === 'developer' ? DEVELOPER : {}), ...(mode === 'perps' ? PERPS : {}), getWalletMode: { mode: mode === 'perps' ? 'user' : mode }, ...own };
  for (const method of without) delete answers[method];
  answers.getCapabilities = {
    provider: 'sequentia-wallet-extension', version: 'e2e', network: 'sequentia-testnet',
    methods: [...Object.keys(answers), 'connect', 'placeOrder', 'cancelOrder'],
    features: ['balances-total', 'order-no-rest', 'order-post-only', ...features],
    events: ['accountsChanged', 'disconnect', 'modeChanged'],
  };
  return page.addInitScript(install, { answers, refusals, then });
}
