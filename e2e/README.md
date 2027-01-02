# Browser checks

Every page of the site in Chromium, on a relay mocked from fixed data. The site stays free of
packages and bundlers: Playwright is installed here only, and nothing here is part of the site.

    cd e2e
    npm ci
    npx playwright install --with-deps --only-shell chromium
    npm run e2e

- `support/site.mjs` serves the checkout on `127.0.0.1`, on a free port.
- `support/fixtures.mjs` holds the assets, prices, markets, orders and the wallet's holdings;
  `support/relay.mjs` answers the relay's paths from them.
- `support/funding.mjs` builds a funding transaction with a `SEQDEX1` disclosure, and its block.
- `support/wallet.mjs` stands in for a connected browser extension, in user or developer mode,
  with or without perpetuals; a check can change an answer, leave a method out or have it refused.
- `support/harness.mjs` joins them, stops the clock, and fails a check on any console error, page
  error, websocket, or request the fixtures do not answer. A new request in the site needs its
  answer in `relay.mjs`; a check can have a path fail with `relayAnswers`.

Specs are named `*.spec.mjs`, and no folder here is named `test`, so that `node --test` at the
root runs the unit tests alone. A failed check leaves its screenshot and trace in `test-results/`.
