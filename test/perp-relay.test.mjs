// The live relay of the perpetuals: what seqobd's own handlers answer (vectors/perp-relay.json), read by the
// site, and what the site does with a relay that serves less.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  bookOfQuotes, checkCross, fetchLocks, fetchMakers, fetchQuotes, parseCross, parseLocks, parseMakers, parseQuotes,
} from '../shared/perp-relay.js';
import { fetchBook } from '../shared/perp-feed.js';

const LIVE = JSON.parse(readFileSync(new URL('./vectors/perp-relay.json', import.meta.url), 'utf8'));
const copy = (v) => structuredClone(v);
const endpoints = { relays: ['https://one.example', 'https://two.example'] };
const reply = (status, body) => new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers: { 'content-type': typeof body === 'string' ? 'text/plain' : 'application/json' } });
// A relay that answers from a table of path -> [status, body] and 404 for the rest, as Go's mux does.
function relay(table) {
  const asked = [];
  const fetchFn = async (url, init = {}) => {
    asked.push({ url, method: init.method || 'GET', body: init.body });
    const hit = table[new URL(url).pathname] ?? table[url];
    if (hit instanceof Error) throw hit;
    return hit ? reply(...hit) : reply(404, '404 page not found\n');
  };
  return { asked, fetchFn };
}

// ---- what seqobd answers ----
test('the makers, with their assets as the registry names them', () => {
  const [m, ...rest] = parseMakers(LIVE.makers);
  assert.equal(rest.length, 0);
  assert.equal(m.settleAsset, '01'.padStart(64, '0'));          // internal byte order on the wire
  assert.deepEqual([m.reserve, m.liquidationBond, m.collateral, m.feeBps, m.expiresAt], [1000n, 100000000n, ['USDC'], 2, LIVE.now + 60]);
  const all = copy(LIVE.makers); all.makers[0].Collateral = 15;
  assert.deepEqual(parseMakers(all)[0].collateral, ['USDC', 'USDT', 'SEQ', 'BTC']);
});
test('the quotes of a market, and its book in USD', () => {
  const quotes = parseQuotes(LIVE.quotes, 1);
  assert.deepEqual(quotes.map((q) => [q.pricedIn, q.side, q.price, q.size]), [
    ['USD', 'bid', 299900000000n, 100n], ['USD', 'bid', 299900000000n, 100n], ['USD', 'ask', 300100000000n, 100n], ['BTC', 'ask', 5001000n, 100n],
  ]);
  // Two makers at one price are one level, and the quote in BTC is no price in USD.
  assert.deepEqual(bookOfQuotes(quotes, LIVE.now), { bids: [{ price: 299900000000n, size: 200n }], asks: [{ price: 300100000000n, size: 100n }] });
  assert.deepEqual(bookOfQuotes(quotes, LIVE.now + 60), { bids: [], asks: [] });
  assert.deepEqual(bookOfQuotes(parseQuotes(LIVE.empty, 0)), { bids: [], asks: [] });
});
test('the locks, with their coins as Bitcoin names them', () => {
  const [l] = parseLocks(LIVE.locks);
  assert.deepEqual([l.txid, l.vout, l.deadline, l.script.length], ['01'.padStart(64, '0'), 2, 112, 68]);
});
test('a crossing, by its terms and by both of its signatures', () => {
  const [locked, pending] = [parseCross(LIVE.cross.answer), parseCross(LIVE.cross.termsAnswer)];
  assert.deepEqual([locked.state, pending.state], ['locked', 'pending']);
  assert.match(locked.digestA, /^[0-9a-f]{64}$/);
  assert.deepEqual([locked.digestA, locked.digestB], [pending.digestA, pending.digestB]);
  for (const break_ of [(j) => { j.state = 'done'; }, (j) => { j.digest_a = 'AB'; }, (j) => { delete j.digest_b; }]) {
    const j = copy(LIVE.cross.answer); break_(j);
    assert.throws(() => parseCross(j), undefined, String(break_));
  }
  for (const j of [null, {}, []]) assert.throws(() => parseCross(j));
});

// ---- what does not read ----
test('an entry that does not read is left out, and the others stay', () => {
  const quoteBreaks = {
    MarketID: [2, '1', null], PricedInBTC: [0, 'false', null], Side: [0, 3, null], PriceE8: [0, -1, 1.5, 2 ** 53, 1e17, null], SizeAtoms: [0, -5, 1.5, 2 ** 53],
    ExpiresAt: [0, null], QuoteID: [[], Array(32).fill(0), Array(31).fill(1), Array(32).fill(256), 'ab'], Maker: [Array(33).fill(1), null], SessionOpen: [null, 1], MaxIMRBPS: [10001, -1],
  };
  for (const [key, values] of Object.entries(quoteBreaks)) for (const value of values) {
    const j = copy(LIVE.quotes); j.quotes[0][key] = value;
    assert.equal(parseQuotes(j, 1).length, 3, `${key}: ${JSON.stringify(value)}`);
  }
  const breaks = (wire, key, parse, name, value) => { const j = copy(wire); j[key].push({ ...j[key][0], [name]: value }); return parse(j).length; };
  for (const [name, value] of [['SettleAsset', Array(32).fill(0)], ['ReserveAtoms', 0], ['Collateral', 0], ['Collateral', 16], ['FeeBPS', -1], ['Maker', null]]) assert.equal(breaks(LIVE.makers, 'makers', parseMakers, name, value), 1, name);
  for (const [name, value] of [['Bitcoin', null], ['Bitcoin', { TxID: Array(32).fill(1), Vout: 0xffffffff }], ['LockScript', Array(33).fill(1)], ['Deadline', 500_000_000]]) assert.equal(breaks(LIVE.locks, 'locks', parseLocks, name, value), 1, name);
});
test('a state number too long to read exactly does not cost the quote, whose price is not touched by it', () => {
  const j = JSON.parse(JSON.stringify(LIVE.quotes).replace('"StateSeqHint":1,', '"StateSeqHint":18446744073709551615,'));
  assert.equal(parseQuotes(j, 1).length, 4);
});
test('an answer that is not a list, or is of another market, is refused whole', () => {
  for (const j of [null, {}, [], { makers: null }, { quotes: {}, market_id: 1 }, { locks: 'x' }]) {
    assert.throws(() => parseMakers(j)); assert.throws(() => parseLocks(j)); assert.throws(() => parseQuotes(j, 1));
  }
  assert.throws(() => parseQuotes(LIVE.quotes, 2), /another market/);
  // BTC priced in BTC is no market.
  const j = copy(LIVE.quotes); j.market_id = 0; for (const q of j.quotes) q.MarketID = 0;
  assert.deepEqual(parseQuotes(j, 0).map((q) => q.pricedIn), ['USD', 'USD', 'USD']);
});
test('a crossed book is refused, and a level never holds more than a size may be', () => {
  const q = (side, price, size = 1n) => ({ pricedIn: 'USD', side, price, size, expiresAt: 10 });
  assert.throws(() => bookOfQuotes([q('bid', 101n), q('ask', 100n)], 1), /crossed/);
  assert.deepEqual(bookOfQuotes([q('bid', 99n), q('bid', 100n), q('ask', 102n), q('ask', 100n)], 1), { bids: [{ price: 100n, size: 1n }, { price: 99n, size: 1n }], asks: [{ price: 100n, size: 1n }, { price: 102n, size: 1n }] });
  assert.equal(bookOfQuotes([q('bid', 1n, 10n ** 16n), q('bid', 1n, 5n)], 1).bids[0].size, 10n ** 16n);
});

// ---- the requests ----
test('each read asks its path, and the next relay when one fails', async () => {
  const { asked, fetchFn } = relay({
    'https://one.example/seqob/v1/perp/makers': new Error('down'), 'https://two.example/seqob/v1/perp/makers': [200, LIVE.makers],
    '/seqob/v1/perp/markets/1/quotes': [200, LIVE.quotes], '/seqob/v1/locks': [200, LIVE.locks],
  });
  assert.equal((await fetchMakers({ endpoints, fetchFn })).length, 1);
  assert.equal((await fetchQuotes(1, { endpoints, fetchFn })).length, 4);
  assert.equal((await fetchLocks({ endpoints, fetchFn })).length, 1);
  assert.deepEqual(asked.map((a) => a.url.replace('/seqob/v1', '')), ['https://one.example/perp/makers', 'https://two.example/perp/makers', 'https://one.example/perp/markets/1/quotes', 'https://one.example/locks']);
});

// The page's book, from whatever the relay serves.
async function bookFrom(t, table) {
  const r = relay(table), now = Date.now;
  t.mock.method(globalThis, 'fetch', r.fetchFn);
  globalThis.SEQ_ENDPOINTS = { relays: ['https://one.example'] };
  Date.now = () => LIVE.now * 1000;
  try { return { book: await fetchBook(1), asked: r.asked.map((a) => new URL(a.url).pathname) }; } finally { Date.now = now; delete globalThis.SEQ_ENDPOINTS; t.mock.restoreAll(); }
}
const QUOTES = '/seqob/v1/perp/markets/1/quotes', DEMO = '/seqob/v1/perp/market/1/orderbook';
const demo = [200, { bids: [{ price: '5', size: '1' }], asks: [] }];
test('the live quotes are the book, and nothing else is asked for', async (t) => {
  const { book, asked } = await bookFrom(t, { [QUOTES]: [200, LIVE.quotes], [DEMO]: demo });
  assert.equal(book.bids[0].price, 299900000000n);
  assert.deepEqual(asked, [QUOTES]);
});
test('a relay that serves no quotes is asked for its order book', async (t) => {
  const { book, asked } = await bookFrom(t, { [DEMO]: demo });
  assert.deepEqual(book, { bids: [{ price: 5n, size: 1n }], asks: [] });
  assert.deepEqual(asked, [QUOTES, DEMO]);
});
test('an empty live book stays empty, and a failed one is not covered up', async (t) => {
  const empty = await bookFrom(t, { [QUOTES]: [200, { market_id: 1, quotes: [] }], [DEMO]: demo });
  assert.deepEqual([empty.book, empty.asked], [{ bids: [], asks: [] }, [QUOTES]]);
  for (const live of [[503, { code: 503, message: 'current relay view unavailable' }], [429, {}], [200, {}], new Error('down')]) {
    await assert.rejects(bookFrom(t, { [QUOTES]: live, [DEMO]: demo }), undefined, JSON.stringify(live));
  }
});

// ---- checking a crossing ----
const CROSS = '/seqob/v1/perp/cross';
test('a crossing is sent as it was typed, so that no long number changes', async () => {
  const text = LIVE.cross.request.replace('"EntryFunding":0', '"EntryFunding":123456789012345678901234567890');
  assert.notEqual(text, LIVE.cross.request);
  const { asked, fetchFn } = relay({ [CROSS]: [200, LIVE.cross.answer] });
  assert.equal((await checkCross(text, { endpoints, fetchFn })).state, 'locked');
  assert.deepEqual(asked, [{ url: 'https://one.example' + CROSS, method: 'POST', body: text }]);
});
test('a completed signature never leaves the page, however its name is written', async () => {
  for (const key of ['completed_a', 'Completed_A', 'COMPLETED_A', 'completed\\u005fa']) {
    const { asked, fetchFn } = relay({ [CROSS]: [200, LIVE.cross.answer] });
    await assert.rejects(checkCross(`{"terms":{},"${key}":[1]}`, { endpoints, fetchFn }), /completed signature/);
    assert.deepEqual(asked, [], key);
  }
});
test('what is no crossing is not sent', async () => {
  for (const text of ['', '{', 'null', '[]', '{}', '{"terms":1}']) {
    const { asked, fetchFn } = relay({});
    await assert.rejects(checkCross(text, { endpoints, fetchFn }), undefined, text);
    assert.deepEqual(asked, []);
  }
});
test('a refusal is the relay\'s answer, and only a relay that cannot judge is passed over', async () => {
  const refused = relay({ [CROSS]: [400, LIVE.refused.json] });
  await assert.rejects(checkCross('{"terms":{}}', { endpoints, fetchFn: refused.fetchFn }), new RegExp(LIVE.refused.json.message));
  assert.equal(refused.asked.length, 1);
  for (const first of [[503, { code: 503, message: 'current relay view unavailable' }], [404, '404 page not found\n'], new Error('down')]) {
    const r = relay({ ['https://one.example' + CROSS]: first, ['https://two.example' + CROSS]: [200, LIVE.cross.answer] });
    assert.equal((await checkCross('{"terms":{}}', { endpoints, fetchFn: r.fetchFn })).state, 'locked');
    assert.equal(r.asked.length, 2);
  }
});
