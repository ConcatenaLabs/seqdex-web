# SeqDEX site: architecture

The standalone SeqDEX website. It has no wallet of its own: every key
operation goes through the wallet the person connects, behind one interface
(see "Wallets" below): the Sequentia web wallet in another tab of this origin, a
wallet on a phone paired by a QR code (Ambra mobile), Ambra browser (the extension,
repo `sequentia-extension`, `window.sequentia`), or the person's own Sequentia
Core, Lightning node and leaf wallet through the `sequentia-connect` daemon on
their computer (repo `sequentia-connect`). All speak the same protocol:
[`sequentia-extension/doc/PROVIDER.md`](https://github.com/ConcatenaLabs/sequentia-extension/blob/master/doc/PROVIDER.md).
The site has two views. The default view is one market per pair, its book merged
from the orders the wallet can settle in one step, and the wallet chooses how each
trade settles; it names no rail. The developer view, shown while the wallet is in
developer mode, adds one room per way of settling, each with its own book, never
merged, colour-coded so the user always knows which settlement world they are in.

## The default view: markets, a pair, perpetuals, the portfolio (accent: neutral blue)

Four pages, a trading terminal on Sequentia's market data. They are what every visitor
sees unless the wallet is in developer mode or the site's override says otherwise
(`?view=developer|default|wallet`, kept in the browser). Their words are in the
default-mode contract (`sequentia-web-wallet/docs/DEFAULT_MODE.md`, "SeqDEX").

- **Markets** (`index.html`, `js/markets-page.js`): the Bitfinex-style grouped Tickers
  panel (`js/tickers-panel.js` on `shared/tickers.js`), from the relay's one answer for
  every market (`/seqob/v1/tickers`). Every market trades both ways and produces two
  directional rows (`rowsOfTicker`). Under `Any` (default), markets are grouped by base
  asset (BTC first, then verified active assets by 24h volume, then active unverified
  assets by 24h volume, with verified active counterparties ranked ahead of unverified
  active ones so active ticker squatters cannot outrank verified active assets); picking any asset via quick-filter
  chips (`Any · USDX · BTC · tSEQ · EURX`) or the `Priced in` asset chooser (`openPicker`)
  shows every pair trading against that asset, priced in it. All active markets (including
  bridged and unverified assets, with trust and supervision badges) are shown by default;
  only zero-activity markets fold behind a toggle, while headline `Active Markets`,
  `24h Volume`, and `24h Trades` totals deduplicate by underlying market so volume and
  trade counts are never double-counted. Columns are sortable, search is debounced across
  ticker/name/issuer/asset ID, and rows are semantic `<a href>` links updated in place on
  15s polls (with group-aware pagination above 200 rows).
- **A pair** (`market.html?pair=tSEQ-USDX`, `js/market-page.js`): a full-width
  horizontal Market Header strip (pair switcher with `/` shortcut, `⇄` direction flip,
  live price + `$USD`, 24h metrics, verified issuer and `Supervised` badges) over a
  4-column desktop workspace (`Tickers | Chart | Order Book & Trades | Order Ticket`, with
  the compact Bitfinex-style Tickers sidebar collapsing into a drawer on narrower screens)
  and bottom blotter (`Open orders | Balances | Trades | Order history`, defaulting to
  `This market only`). Clicking any row in Tickers opens that pair in the chosen direction.
  Wire orientation (`orient` / `orientWire`) keeps BTC as quote for
  wallet and `/seqob-pln` settlement, while display orientation (`orientDisplay`) and
  view-oriented limit/market estimates (`estimateLimitOrder`, `estimateMarketImpact`)
  compute strictly in the shown base and quote. `?pair=` accepts both verified tickers
  and exact 64-hex asset IDs so unverified pairs always open the right market.
- **The book.** Only orders the wallet settles in one step, merged
  (`shared/market-book.js`): between two Sequentia assets, covenant orders on the chain
  read both ways round (an order selling the quote for the base, listed on the reversed
  market, is a bid); orders resting as leaves in an operator's tree (offer member
  `resting_leaf`, each at its relay's live size, `statuses[i].active_amount`) in developer
  view or when the connected wallet explicitly advertises `market-resting-leaves` (left
  out in default user view and when disconnected so visitors are not quoted orders the
  wallet will not take); and the two sides of a maker's pool (offer member `pool`), the
  ask at the pool's ask and the bid at its bid, each at what its coin holds above its
  reserve, once the wallet settles a pool's fill (its provider lists `dexFillPool`);
  against BTC, the pure-Lightning quotes on `/seqob-pln` (`ln_direction` 2 or 3).
  Interactive, cross-chain on-chain and confidential offers stay in the rooms. After a
  partial fill the relay keeps listing a covenant order at the amount it was signed with;
  the book reads what the order holds from the relay's fill records (the order rests again
  at the fill's output 2k+1). Levels are grouped by price, with their running depth.
- **Prices and the chart.** A price is the last trade, in the quote's own units; the
  book's spread bar shows the last price (`≈ $USD`) alongside `Spread <amount> (<percent>)`.
  Totals are in the reference currency (or quote asset when unpriced). Clicking any order
  book row switches to Limit and fills the price. The chart (`shared/chart.js`) shows
  traded candles or a step line across explicit intervals (`15m`, `1H`, `4H`, `1D`, `1W`),
  with volume, colored indicator readouts (`shared/indicators.js`), or book depth.
- **Trading.** `placeOrder` with the type, side, amount and, for a limit order, the
  price; the wallet reads the book itself, picks the orders, settles each, and rests
  what a limit order does not fill. Market orders preview **Est. Avg Price**, **Price
  Impact %**, **Worst Price**, reference-price deviation warnings against `/prices`, a
  confirmation guard above 5% impact, and an optional max-slippage cap when the wallet
  supports `order-no-rest`. Limit orders surface lock expiry directly on the ticket and
  preview immediate fills and resting amounts strictly in the displayed pair orientation.
- **Open orders & balances** (`js/orders-view.js`, on the pair's page and the portfolio):
  `getOrders`, polled. Open orders show fill progress and cancel controls once their lock
  has elapsed; Balances shows available, in-order, and arriving figures; Trades show
  settlement state (`Sending`, `Sent`, `Received`, `Settled`); Order history lists
  completed or cancelled orders.
- **Perpetuals** (`perpetuals.html`, `js/perpetuals-page.js`): `Tickers | Chart | Order Book &
  Trades | Order Ticket` in the same four columns, for the 25 markets of `shared/perp-catalog.js`
  in four classes, `?market=ETH-USD` or `?market=ETH-BTC`. `Priced in: USD | BTC` shows any
  market but BTC itself against BTC. The book and the order combine the market and BTC,
  and the two fills pay one fee of 2 bps. The header badge reads `Session open`,
  `Market closed (collar)` or `Market halted`. The ticket carries the account's margin health,
  `Pledge BTC` and `Exit to wallet`. Each action requires an open account and a wallet that
  lists both `perp-vault` and the method. The wallet asks for approval once per request.
  Above those, `Open account` shows while the wallet answers that there is no
  account or one nothing was ever put into, and `Adjust margin` (deposit or withdraw) while there
  is one; neither shows after a failed read or for a wallet that does not list the method. Both
  take only the verified USDC, USDT or USDC.e of the registry, with six decimals
  (`settlementAssets`, `shared/meta.js`); with none there, nothing can be sent. The rules and the
  requests are in `shared/perp-account.js`. Every figure that is counted is a `BigInt` (`shared/perp-math.js`); a
  float only draws. Its styles are the `.pp-` rules at the end of `shared/terminal.css`.
- **Portfolio** (`portfolio.html`, `js/portfolio-page.js`): disconnected visitors see a
  single Connect Portfolio hero card; connected visitors see four KPI cards (`Total Value`,
  `Available`, `In Open Orders`, `Arriving`), a Top-5 + `Other` allocation rollup, an
  assets table with `Hide small balances (< $1)` and deepest-liquid-market `Trade` routing,
  plus orders, trades, and CSV export. In the developer view, a wallet that lists
  `getFeeCreditStatus` adds one card: its fee credit for the asset chosen, available and locked.
- **Phone.** Compact sticky pair header with `Chart | Order Book | Trades` segmented tabs
  above the fold, available balance above the sticky Buy/Sell bar, and a bottom-sheet
  ticket with a close header.
- **No rail on the page.** No word of a room, rail, operator, covenant or atom; the
  extension's `test/market/drive.mjs` reads the page's words in user mode.

## The developer view's surfaces

On a pair's page the developer view adds the routes by name: above the book, "Settles
in one step" (the merged book, with resting leaf levels badged) and one chip per route of it (on-chain
covenant, resting leaf, pools; Lightning against BTC), each showing that route's own
book alone, with its count of orders; and a Route column on recent trades (the relay's
`rail` of each). The rooms below keep the routes the one-step book leaves out, each with
its own book, never merged.

### 1. LNDEX (accent: violet)
Pure Lightning swaps only. No submarine or mixed rails: **both legs of every
trade travel over Lightning channels, and both maker and taker need live
channels with capacity in the right directions** before an order can be
placed or filled. Cross-chain with BTC is native here (asset over Sequentia
Lightning against BTC over testnet4 Lightning), plus asset-to-asset trades
with both legs on Sequentia Lightning.

- Book: the `/seqob-pln` relay (:9965). LNDEX shows only offers whose
  `lightning.ln_direction` is 2 or 3 (the two pure-Lightning directions). The
  same relay also carries submarine offers (`ln_direction` 0 and 1) and
  sub-asset offers (4 and 5); those are filtered out here by definition of
  the surface (`shared/book.js`, `pureLnOnly`). The relay's per-market
  counts (`/v1/markets`, `n_orders`) add all three families together, so the
  LNDEX market list is not taken from them: each market's book is read once
  (`pureLnMarkets`), markets with no live pure-Lightning offer are dropped,
  and the count shown is the pure-Lightning one. The index tile uses the
  same scan.
- Settlement: hold-invoice pairs. The site sends `dexSwapLn` (fill one
  order), `dexMarketOrder` or `dexPlaceLimit` (the wallet walks the book and
  rests the remainder) and polls `dexJobResult`; the wallet creates and pays
  the invoices on the user's own hosted SeqLN nodes (device co-signed,
  non-custodial) behind one approval. Instant and final when it settles:
  nothing on-chain, no Bitcoin-reorg risk. The extension also broadcasts a
  `dexProgress` event (`{ text, job }`) to every connected page for every
  job it runs; the site paints a tick only for a job it started itself,
  into that ticket's status line, and stops the moment the job's result is
  in, so another tab's progress never overwrites an outcome here.
- Prerequisite surfaced in the UI: per-asset channel state (spendable and
  receivable) from the wallet. A user without inbound liquidity for the
  asset they are buying is routed to the Channels page.

### 2. On-chain DEX (accent: gold)
On-chain settlement on Sequentia, with cross-chain BTC via on-chain HTLCs,
and OpenAMP restricted assets.

- Book: the `/seqob` relay (:9955): same-chain interactive offers
  (`SameChainTerms`), funded covenant resting orders (`CovenantTerms`,
  oversell-impossible, maker can be offline), and cross-chain offers
  (`CrossChainTerms`, `quote_asset == 'BTC'`).
- Settlement is delegated whole to the wallet: the site sends
  `dexFillOnchain` (`mount: 'chain'`) with the order id and size, the wallet
  recomputes the fill from the relay, composes and signs the swap PSET (or
  the covenant FILL spend) and shows one approval. The site never sees UTXOs
  or PSETs. Cross-chain (BTC-quoted) rows are listed, but the wallet refuses
  to fill them yet (`dexFillOnchain` rejects cross-chain offers).
- OpenAMP: restricted-asset legs settle as enclave transfers (policy-server
  co-signed) coordinated with the on-chain counterleg; the wallet's
  never-blind-sign rule applies unchanged.

### 3. Confidential DEX (accent: teal)
Blinded Sequentia transactions only; no BTC anywhere (Bitcoin has no
confidential transactions, so a cross leg would unblind the trade).

- The relay protocol anticipated this surface: `pair.confidential` exists on
  every market, and `SameChainTerms.maker_blinding_pub` lets the taker blind
  the maker's output. Confidential markets are the same pairs with
  `confidential: true`.
- Book: a dedicated relay mount `/seqob-conf` (same `seqobd` binary, new
  instance) so confidential and transparent books never mix.
- Settlement: same-chain interactive settlement with confidential
  (`tsqb1…`) addresses and blinded PSETs, via `dexFillOnchain` with
  `mount: 'conf'`. The wallet signs blinded PSETs today; decoding them for
  the approval screen is a wallet-side follow-up.

### 4. Channels marketplace (accent: violet, serves the LNDEX)
Inbound liquidity for LNDEX traders: you cannot RECEIVE an asset over
Lightning without inbound capacity in that asset.

- Phase one (working now): the LSP sells JIT inbound liquidity. The page
  reads the user's per-asset channel state from the wallet and lets them
  request inbound capacity (`lnRequestInbound`), which provisions or tops up
  a channel toward the user's own hosted node.
- Phase two (planned; the `/seqob-chan` relay mount is not yet deployed and
  no page reads it): a P2P channel-offer book: sellers post priced offers
  (asset, capacity, fee, minimum duration); a buyer pays over Lightning or
  on-chain and the seller's node opens the channel.

### 5. Leaves room (developer mode; accent: lime)
On-chain orders filled from leaves, and orders placed on the chain from them.
A leaf is a coin held in an operator's tree off the chain; the site's copy
speaks only of leaves, rounds and the operator (this checkout is served as the
site, its documents with it). The room
exists only while the wallet says it is in developer mode (`getWalletMode`,
then `modeChanged`): its page draws nothing of itself otherwise, and its link
in the navigation and its tile on the index page are added by script only in
developer mode, so no public page names it.

- Book: the on-chain relay (`/seqob`), covenant orders and orders resting as
  leaves in an operator's tree, in the pairs the operator the wallet joined serves
  both assets of. A resting order is shown with its operator (key and URL), its order
  id and its locator: the coin it rests at now and what that coin holds, which the
  relay moves at every fill; and its fill records (taker `operator_tree`, keyed by
  the operator's transfer id, final with the round the order rests on). Only one of
  the joined operator is offered a Fill button (`getLeafOperator`, which
  also names the operator: its key, its server, its forfeit window and each
  asset's fees). Each order is joined with the pair's fill records
  (`/v1/market/{base}/{quote}/fills`, `shared/leaf-room.js`).
- Settlement: the wallet's `takeOrder`, handed the relay's offer. The wallet's
  leaf library finds the order on its own node and prices the fill by the
  covenant's arithmetic; the operator's round spends the order, pays the maker
  on the chain and pays the taker a leaf. The wallet hands the take's forfeits
  over by itself within the operator's window, and takes the leaf once the round
  is final.
- States of a fill, from the wallet (`getLeafTakes`, `leafTake`) and the
  relay's record of the round: submitted, round built, forfeits handed over, in
  a round (in a block), final (the block certified and its Bitcoin anchor
  buried), undone (the block left the chain; it counts again once mined again),
  voided (the forfeits did not come in time; the coins are the taker's again).
- What is not offered: the relay keeps listing an order filled whole until the
  fill is final (held from its own matching), and lists the rest of an order
  filled in part at its new outpoint as soon as the fill is in a block. The
  room offers an order only when no fill in a block holds it, and shows the
  reason in the row otherwise: "filled whole … not final" or "rests again after
  a fill … not final". The operator's round would refuse both in any case (it
  takes an order only once its transaction is final).
- Placing: `placeOrderFromLeaves` with the amount sold, the amount wanted for
  all of it (the room reduces the two to the covenant's rate), the smallest
  fill and the refund time. The order rests on the chain with its maker
  offline once its round is final; the wallet lists it on the relay itself, and
  the room shows where it rests, its listing and its fills (`getLeafOrders`).
  Fees are paid in the asset each operation moves (the asset sold for a
  placement, the asset paid for a take), as the operator's schedule asks.
- Values: atoms, with the reference currency where a price is known.

### 6. Pools room (developer mode; accent: gold)
The makers' pools of the on-chain book and the clearing rounds, read only
(`pools.html`, `js/pools-room.js`, joined in `shared/pool-room.js`). Like the
leaves room it exists only while the wallet says it is in developer mode, and its
link and tile are added by script then.

- Pools: a pool (offer member `pool`, the template seqdex/pool) is a maker's two
  coins, one of each asset, which anyone fills on the chain at its quotes and only
  the maker's key withdraws. It lists two offers on `/seqob`, its ask (base for
  quote) and its bid (quote for base, on the reversed market), each at what its own
  coin holds above that coin's reserve (`statuses[i].active_amount`). The room shows
  each pool once: its ask and bid, what each side holds above its reserve, its
  reserves and minimum lot, the coins it rests at and its maker's key.
- Clearing rounds: `/seqob/v1/rounds`, each round at the one price its last output
  publishes, with the round orders it filled (offer member `round_order`), the pools
  it moved, and where it stands: in a block, final (certified, its Bitcoin anchor
  buried), or undone by a Bitcoin reorganisation, in which case the orders and the
  pools are listed again where they rested before.
- The room places nothing: a round order is filled only in a round its clearer
  signs, and a pool by the pool's own fill.

## What the site is

Static ES modules, no bundler, no framework (house style). Served at
`https://sequentiatestnet.com/dex/`. Pages: `index.html`, `market.html`,
`perpetuals.html` and `portfolio.html` (the default view), and in
the developer view `rooms.html` (the room chooser), `lndex.html`,
`onchain.html`, `confidential.html`, `channels.html`, and the developer-mode
`leaves.html` and `pools.html`, over a
shared core (`shared/`): provider glue, asset metadata (registry + prices),
relay book client, UI tokens.

The wallet drives everything sensitive. The site builds and displays;
the wallet signs, pays, and holds keys. With no wallet there, the site runs
read-only and says how to get one.

The markets, a pair, perpetuals and the portfolio are one page (`js/shell.js`): `index.html`,
`market.html`, `perpetuals.html` and `portfolio.html` serve the same shell, and each is a view of it. A link
to one of them, a row of the Tickers panel, programmatic navigation through
`go` (`js/nav.js`), and back and forward change the address with
the History API and swap the view; no page loads, so the header and the wallet's
connection stay put. A view starts its timers and subscriptions in a lifecycle
(`js/life.js`) that ends them when it leaves the screen. What the wallet holds, its
orders, its features and its mode are read once for every view (`js/store.js`, one poll),
so an order placed on a pair is in the portfolio at once; after changing wallet state,
call `refresh()` on `js/store.js`.

The wallet is connected once. The choice is kept in the browser and the wallet is asked
silently again on the next load and in every new tab (`getAccounts`; Ambra browser,
Sequentia Core on this computer and a paired phone keep their session, the web wallet its
approval while its page is open); Disconnect in the wallet menu forgets it in every tab,
and no wallet is asked again until one is connected. The web wallet knows the site by
its folder (`siteKey`, `/dex/`), so one approval covers every view.

## Wallets

`shared/connectors.js` holds the connectors and `shared/provider.js` is the one
door every page goes through. A connector is anything that speaks the provider
protocol: `request(method, params)`, `on(event, fn)`, and a `getCapabilities`
answer whose `provider` names it. Pages never ask which wallet is behind the
door; they ask what it serves (`supports(method)`, or `rails()`, which groups the
method list: the account, the default view's market orders, on-chain fills,
instant swaps, Lightning pay and receive, inbound liquidity, leaves, orders
filled from leaves, orders resting as leaves, pools), and offer only that. Adding a
new wallet connector means adding an entry in `shared/connectors.js`, never a branch
in a page.

- **The extension** (`extension`): `window.sequentia`, which must answer
  `getCapabilities` with `provider: 'sequentia-wallet-extension'`. Every method
  this site calls.
- **Sequentia Core on this computer** (`local`): the `sequentia-connect` daemon
  at `http://127.0.0.1:7419` (another loopback port with `?local=<port>`, kept in
  the browser; `?local=default` clears it). Requests are `POST /v1/request
  {method, params}` with the session the daemon gave at connect in the
  `x-sequentia-session` header; events come from `GET /v1/events`, held open. It
  must answer `getCapabilities` with `provider: 'sequentia-connect'`. The daemon
  answers only the origins its owner allowed, and asks its owner in its own
  terminal before it signs or pays anything. It serves the account, the default
  view's market and limit orders between two Sequentia assets (covenant orders,
  filled and rested from the Core wallet), Lightning channels, invoices and
  payments (SeqLN or CLN), and in developer mode the leaf wallet's balances and
  receive requests.

- **The web wallet** (`webwallet`): the Sequentia web wallet open in another tab or
  window of this origin (`/wallet/`), over the `BroadcastChannel` named
  `sequentia-wallet` (the extension's `doc/PAIRING.md`, "Same origin"). It must
  answer `getCapabilities` with `provider: 'sequentia-web-wallet'`. The site says
  hello, talks to the one wallet page that answered first, and opens the wallet in a
  window of its own when none is open; the wallet page shows its owner the
  connection and each order in its own dialog. It serves the account and the
  default view's market and limit orders, settled as its Trade tab settles a trade.
- **A wallet on a phone** (`phone`): any wallet that pairs by the extension's
  `doc/PAIRING.md`, "Another device" (Ambra): the site shows a `nostrconnect://`
  pairing code with a one-time secret and the relays to meet on
  (`PAIR_RELAYS`), as a QR code and as a link for a wallet app on the same phone;
  the wallet that answers the secret is paired, and every request after that is an
  encrypted event between the two keys only (NIP-44, through
  `shared/vendor/nostr-tools.js`). Its `getCapabilities` names it (no fixed
  `provider`: the pairing binds it). The pairing is kept in the browser until it is
  forgotten from the chooser or the wallet sends `disconnect`.

`shared/provider.js` serves the site that carries it. SeqDEX offers all four
connectors; another site of this origin that carries the same two files (Emissio,
which links a wallet to an account with `signMessage`) sets
`globalThis.SEQ_PROVIDER_SITE = { name, choiceKey, offer }` before importing it,
and is then offered, and looks for, only the connectors in `offer`, keeping the
person's choice under its own key.

The Connect Wallet button opens a smart-ranked Connect modal leading with the
Sequentia Web Wallet (`Open Web Wallet & Connect`, with a live waiting view and tab
switcher) and Ambra Mobile (`Scan QR`), folding desktop-only connectors (`Ambra Browser`
when not installed, and `Sequentia Core`) under `More wallets` and hiding desktop-only
connectors on mobile. The local daemon (`127.0.0.1:7419`) is never probed in the
background unless it is the chosen connector or the user explicitly expands `More wallets`.

## Endpoints consumed and client-side light verification

`shared/endpoints.js` resolves user-configurable endpoint lists without pinning
custom deployments to a single hardcoded origin or exposing unowned placeholder
domains:

- **Sequentia Esplora / API endpoints** (verified live default, expandable to
  `M >= 3` independent HTTPS hosts for multi-peer quorum),
- **Bitcoin Esplora endpoints** (`>= 2` verified independent HTTPS hosts by default),
- **Order-book and metadata endpoints** (configurable HTTPS or loopback base URLs
  serving `/registry/index.minimal.json`, `/prices`, `/seqob`, `/seqob-pln`, and
  `/seqob-conf`, failing over across configured peers including non-JSON gateway errors),
- **Local `127.0.0.1` / `localhost` loopback Esplora override**: any configured
  loopback Esplora endpoint automatically takes precedence over remote peers with
  single-node quorum regardless of which wallet connector is active. Wallet
  download links stay pinned to canonical network URLs and are never derived from
  third-party relay endpoints.

All user-configured URLs are strictly validated (`https://`, or
`http://127.0.0.1` / `http://localhost` for loopback, with canonical hostname
deduplication) and configurable only via explicit user settings in the topbar
**Endpoints** dialog, `localStorage` (`seqdex.endpoints`), or
`globalThis.SEQ_ENDPOINTS` — never from unauthenticated URL query parameters —
with zero fallback to unconfigured origins when custom endpoints are set.

`shared/light-verify.js` is a zero-dependency ES module implementing client-side
header and proof verification:

- Raw Sequentia block header parsing, `SHA256d` block-hash verification, and
  direct extraction of the 36-byte Bitcoin anchor (`height` + `hash`) from the
  verified raw header bytes (never trusting server JSON `/anchorstatus`).
- Bitcoin 80-byte proof-of-work header-chain verification from a checkpoint
  (`prevHash`, consensus mainnet/testnet4 `powLimit`, intra-epoch `nBits`
  continuity, testnet4 20-minute min-difficulty rule, bounded `[0.25x, 4x]`
  2016-block retarget checks, `SHA256d(header) <= target`) and Bitcoin anchoring
  supremacy checks (treating any Sequentia block whose anchor is orphaned from
  Bitcoin's best PoW chain as undone).
- Transaction Merkle inclusion proof verification against the verified header's
  `merkle_root`.
- Multi-peer unanimity quorum (`M >= 3` distinct Sequentia hosts / `>= 2`
  distinct Bitcoin hosts, or trusted `127.0.0.1` loopback override) evaluated at
  a common confirmed height and halting immediately on any peer disagreement
  before an irreversible swap step.

The perpetuals' book is the relay's live quotes, `/seqob/v1/perp/markets/<id>/quotes`, and the
assets its live makers settle in (`/seqob/v1/perp/makers`) come first when an account is opened
(`shared/perp-relay.js`, in the shapes of `seqobd`). A relay that serves no quotes (HTTP 404) is
read at `/seqob/v1/perp/market/<id>/orderbook`, as a demo serves it; an empty or failed live book
is never replaced by that one. Prices, candles and trades are `/seqob/v1/perp/markets` and
`/seqob/v1/perp/market/<id>/` `candles` and `trades` (`shared/perp-feed.js`). For BTC pairs the
page requests `priced_in=BTC` on all three. It uses the relay's 12-decimal BTC prices where
available and computes missing series from the two USD markets. Funding, margin and orders
still use the USD markets. Without USD prices the page can show the live book but sends no
order. No mark is made up from the quotes.

In developer mode `rooms.html` adds two panels of diagnostics below the rooms
(`js/diagnostics-panel.js`). One checks a funding transaction and its `SEQDEX1` disclosure in the
browser (`shared/seqdex1-diagnostics.js`, on `shared/light-verify.js`), a row per check; a check that
did not run, such as the finality certificate, says so and is never counted as passed. The other
lists the relay's makers, quotes and Bitcoin locks (`/seqob/v1/locks`), and asks it whether the two
sides of a crossing fit (`/seqob/v1/perp/cross`). That is the site's one POST to a relay: it is
answered from the request alone, keeps nothing and settles nothing, and a request with a completed
signature in it is not sent.

`/seqob-chan` is reserved in `shared/book.js` for the planned P2P channel-offer
book and is not deployed. Trades and orders never POST directly to a relay from
the site; they go through the wallet's provider methods (`placeOrder`,
`getOrders`, `cancelOrder` in the default view; the `dex*` and leaf methods in
the rooms), which talk to the relay themselves.

## Provider protocol dependencies

Live in `sequentia-extension` (`doc/PROVIDER.md` is the contract; changes
land there first, then in `sequentia-connect` for what it serves):

- Shipped and used here: `connect`, `getAccounts`, `getNetwork`,
  `getBalances`, in the default view `placeOrder`, `getOrders` and `cancelOrder`
  (a wallet that does not list them in `getCapabilities` is asked to update), `lnChannels` (per-asset spendable/receivable, the LNDEX
  gate), `lnRequestInbound` (the marketplace phase-one purchase), and the
  DEX methods the wallet settles behind one approval: `dexSwapLn`,
  `dexMarketOrder`, `dexPlaceLimit`, `dexFillOnchain`, `dexJobResult`; in the
  leaves room, `getLeafOperator`, `getLeafBalances`, `takeOrder`,
  `getLeafTakes`, `placeOrderFromLeaves`, `getLeafOrders`, `restOrder`,
  `fillRestingOrder`, `cancelRestingOrder`, `getRestingOrders`, and the
  `modeChanged`, `leafTake` and `leafArrived` events.
- Also called, silently: `getCapabilities`, before any other method, so the
  site refuses a wallet that does not identify itself as the connector it was
  chosen as (`sequentia-wallet-extension`, `sequentia-connect` or
`sequentia-web-wallet`; a phone by its pairing's secret; any page
  script can define a `window.sequentia` of its own);
  and `getWalletMode` on every page, which decides whether the leaves room's
  link and tile are drawn.
- Shipped in the provider but deliberately not wrapped here: `getAddress`,
  `getUtxos`, `signPset`, `signMessage`, `broadcast`, `createInvoice`,
  `payInvoice`. The site never sees a UTXO, composes a PSET or handles an
  invoice; the wallet does all of that behind the `dex*` methods, and
  `shared/provider.js` exposes only the methods the site actually calls so
  nothing sensitive can be reached from here by accident.
- In the contract, and served only by a wallet with a backend for them: `getPerpAccount`,
  `openPerpAccount`, `splicePerpAccount`, `placePerpOrder`, `pledgePerpBtc` and
  `exitPerpAccount` on the perpetuals (their fields: `shared/perp-feed.js`,
  `shared/perp-account.js`, `js/perpetuals-page.js`), and `getFeeCreditStatus` on the
  portfolio. `cancelPerpOrder` is called too and is not in the contract yet. The site asks for
  each only of a wallet that lists it.
- Planned: BTC HTLC fills for on-chain cross swaps, blinded PSET decode for
  the confidential approval screen.

## Design language

Dark chassis (near-black, one family with the extension popup), Sequentia
gold reserved for the on-chain surface and brand marks. Surface accents:
LNDEX and Channels violet, on-chain gold, confidential teal, leaves lime; the
default view settles every way at once and wears a neutral blue, with green buys
(`#3ddc84`) and coral-red sells (`#ff6b7a`). Type uses crisp system sans-serif and
tabular monospace stacks (no external font requests). The accent system is
informational, not decorative: it encodes which settlement world the user is
standing in.

Charts are drawn with TradingView Lightweight Charts, vendored unmodified in
`shared/vendor/lightweight-charts` (Apache-2.0; a page that shows a chart shows its
NOTICE with a link to TradingView, and each chart keeps the library's
attribution logo; updating it replaces the file unmodified and updates its version
and hash in `shared/vendor/README.md`). `shared/chart.js` holds the price chart (candles or a step
line, with volume and indicators in panes of their own), the depth chart (the
library's price-axis chart, the book sampled at even price steps), the ranges
(1D, 1W and 1M as the wallets have them, then 3M, 1Y and All), a seven-day line
for lists, and the colours: buys green, sales amber, as in the wallets. An
interval with no trade holds the last price, so a quiet market's empty days keep
their place on the time axis. `shared/indicators.js` computes moving averages,
EMA, Bollinger bands, VWAP and RSI from the relay's candles. The library is
passed in rather than imported, so a wallet draws the same charts from its own
copy of the one file.

Public copy uses no em dashes, never abbreviates "Sequentia" to SEQ, and refers
to the token as "the Sequence token (SEQ)".
