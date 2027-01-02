# SeqDEX site

The standalone SeqDEX website for the Sequentia testnet, live at
https://sequentiatestnet.com/dex/. Non-custodial by construction: it has no
wallet of its own and drives everything through the wallet you connect: the
Sequentia web wallet open in another tab, Ambra mobile (or any wallet on a phone that
pairs the same way) paired by a QR code, Ambra browser (repo `sequentia-extension`,
`window.sequentia`), or your own Sequentia Core, Lightning node and leaf wallet
through the [`sequentia-connect`](https://github.com/ConcatenaLabs/sequentia-connect)
daemon on your computer, which asks you in its terminal before anything is signed.
Each wallet asks you in its own window or screen. The connect button lets you choose;
DESIGN.md, "Wallets", describes the interface all of them speak, and the extension's
`doc/PAIRING.md` how it travels to a wallet in another tab or on a phone.

The site has two views, and follows the wallet's mode to choose between them.

**The default view** is a trading terminal. **Markets** (`index.html`) shows the
Bitfinex-style grouped Tickers panel: every market trades both ways (`rowsOfTicker`),
grouped by base asset under `Any` (BTC first, then verified active assets by volume,
followed by active bridged/unverified assets with trust and supervision badges), or
filtered by any anchor via quick chips (`Any · USDX · BTC · tSEQ · EURX`) and the
`Priced in` asset chooser to show every pair trading against that asset. Columns are
sortable, search is debounced, zero-activity markets fold behind a toggle, and headline
24h totals deduplicate by underlying market.
**A pair** (`market.html?pair=tSEQ-USDX`) features a horizontal Market Header with a
`/` pair switcher, a 4-column desktop terminal (`Tickers | Chart | Order Book & Trades | Order Ticket`,
with the compact Tickers sidebar collapsing to a drawer on narrower screens),
price-impact and slippage previews for market orders, view-accurate limit previews with
lock expiry, and a blotter (`Open orders | Balances | Trades | Order history`).
**Portfolio** (`portfolio.html`) displays KPI cards (`Total Value`, `Available`,
`In Open Orders`, `Arriving`), a Top-5 + `Other` allocation rollup, deepest-liquid-market
`Trade` routing, and trade history CSV export.

**The developer view**, shown while the wallet is in developer mode, adds one room
per way of settling, each with its own book, unmerged:

- **LNDEX**: pure Lightning swaps; both legs of every trade run through
  Lightning channels (maker's and taker's), including cross-chain BTC.
- **On-chain DEX**: atomic on-chain settlement, covenant resting orders,
  cross-chain BTC over on-chain contracts, OpenAMP restricted assets.
- **Confidential DEX**: blinded transactions, Sequentia assets only.
- **Channel marketplace**: per-asset channel state and inbound liquidity
  for LNDEX traders.
- **Leaves room**: on-chain orders filled from leaves held in an operator's tree,
  and orders placed on the chain from them (DESIGN.md, "Leaves room").
- **Pools room**: the makers' pools of the on-chain book, each side at what its coin
  holds above its reserve, and the clearing rounds at their one price (DESIGN.md,
  "Pools room").

`?view=developer` or `?view=default` on any page sets the view for this browser
whatever the wallet's mode; `?view=wallet` follows the wallet again.

The web wallet ([`sequentia-web-wallet`](https://github.com/ConcatenaLabs/sequentia-web-wallet))
carries the trading composer; this site is the market-first venue that reads the
same relays.

Architecture and settlement designs: [DESIGN.md](DESIGN.md).
Wallet protocol: [`sequentia-extension/doc/PROVIDER.md`](https://github.com/ConcatenaLabs/sequentia-extension/blob/master/doc/PROVIDER.md).

Static ES modules, no bundler, no framework. Serve the directory as-is with
nothing to build; on the testnet server Caddy serves it at `/dex/` via
`handle_path /dex/*` and `file_server` from a directory readable by the web
server user.

## Tests

Unit tests: `node --test` runs `test/*.test.mjs`, covering the default view's
merged book and pair orientation (`shared/market-book.js`), the Tickers panel
(`shared/tickers.js`), charts and indicators (`shared/chart.js`,
`shared/indicators.js`), the leaves and pools rooms (`shared/leaf-room.js`,
`shared/pool-room.js`), wallet connectors and pairing (`shared/connectors.js`,
`shared/provider.js`, with real NIP-44 encryption over an in-memory relay in
`test/pairing.test.mjs`), multi-endpoint resolution and URL validation
(`shared/endpoints.js`), client-side raw Sequentia header anchor, Bitcoin PoW,
Merkle proof, and multi-peer unanimity verification (`shared/light-verify.js`),
the `SEQDEX1` checks of the developer rooms (`shared/seqdex1-diagnostics.js`), the live
perpetuals relay, on answers recorded from `seqobd` (`shared/perp-relay.js`),
and order status copy (`shared/order-words.js`, `shared/status-line.js`). CI runs
them on every pull request and on `master` (`.github/workflows/tests.yml`).

End-to-end drivers in sibling repositories serve this checkout as the site:

- `sequentia-extension`: `test/market/drive.mjs` (default view),
  `test/leaf-room/drive.mjs` (leaves room), and `test/resting/drive.mjs`
  (orders resting in an operator's tree across both views), each with the
  extension and a relay on a private chain.
- `sequentia-connect`: `test/regtest/site-drive.mjs` (default view through the
  daemon with two Core wallets and two daemons placing and taking a limit
  order).
- `sequentia-web-wallet`: `tooling/seqdex-bridge-drive.mjs` (default view
  through the web wallet on the live testnet, both served by
  `tooling/live-proxy.mjs --dex <this checkout>`).

## Running locally

The relays, the asset registry and the prices answer only their own
origin (`https://sequentiatestnet.com`), so a copy served from elsewhere reads them
through a proxy that serves the checkout at `/dex/` and passes every other path to the
box under its own name. The extension repository's stand-in box does this in its
upstream mode (`test/market/box.mjs`, `upstream`); Chromium reaches it as the real host
with `--host-resolver-rules="MAP sequentiatestnet.com 127.0.0.1:<port>"` and
`--ignore-certificate-errors`. Wallet features need a wallet: the extension, a running
`sequentia-connect` that allows the site's origin, a paired phone, or the web wallet on
the same origin; the web wallet's `tooling/live-proxy.mjs --dex <this checkout>` serves
both at one origin in front of the testnet.
