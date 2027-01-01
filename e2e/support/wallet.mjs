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
  placePerpOrder: { filled: '100000000' },
  cancelPerpOrder: {},
  pledgePerpBtc: {},
  exitPerpAccount: {},
};

function install({ answers }) {
  window.perpRequests = [];
  window.sequentia = {
    isSequentia: true,
    on() {},
    async request({ method, params }) {
      if (/^(place|cancel|pledge|exit)Perp/.test(method) && Object.hasOwn(answers, method)) window.perpRequests.push({ method, params: structuredClone(params) });
      if (Object.hasOwn(answers, method)) return structuredClone(answers[method]);
      console.error('[wallet stand-in] unexpected request: ' + method);
      throw new Error('not served: ' + method);
    },
  };
}

// mode: 'user', 'developer', or 'perps' for a wallet in user mode that offers perpetuals.
export function connectedWallet(page, mode) {
  const answers = { ...USER, ...(mode === 'developer' ? DEVELOPER : {}), ...(mode === 'perps' ? PERPS : {}), getWalletMode: { mode: mode === 'perps' ? 'user' : mode } };
  answers.getCapabilities = {
    provider: 'sequentia-wallet-extension', version: 'e2e', network: 'sequentia-testnet',
    methods: [...Object.keys(answers), 'connect', 'placeOrder', 'cancelOrder'],
    features: ['balances-total', 'order-no-rest', 'order-post-only'],
    events: ['accountsChanged', 'disconnect', 'modeChanged'],
  };
  return page.addInitScript(install, { answers });
}
