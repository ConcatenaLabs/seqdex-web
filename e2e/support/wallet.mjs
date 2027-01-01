// A stand-in for the browser extension's `window.sequentia`, already connected to this site. It
// answers the site's reads from the fixtures and refuses everything else aloud, so no check can
// place an order or ask for an approval without saying so.
import { ADDRESS, wallet } from './fixtures.mjs';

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

function install({ answers }) {
  window.sequentia = {
    isSequentia: true,
    on() {},
    async request({ method }) {
      if (Object.hasOwn(answers, method)) return structuredClone(answers[method]);
      console.error('[wallet stand-in] unexpected request: ' + method);
      throw new Error('not served: ' + method);
    },
  };
}

// mode: 'user' or 'developer'.
export function connectedWallet(page, mode) {
  const answers = { ...USER, ...(mode === 'developer' ? DEVELOPER : {}), getWalletMode: { mode } };
  answers.getCapabilities = {
    provider: 'sequentia-wallet-extension', version: 'e2e', network: 'sequentia-testnet',
    methods: [...Object.keys(answers), 'connect', 'placeOrder', 'cancelOrder'],
    features: ['balances-total', 'order-no-rest', 'order-post-only'],
    events: ['accountsChanged', 'disconnect', 'modeChanged'],
  };
  return page.addInitScript(install, { answers });
}
