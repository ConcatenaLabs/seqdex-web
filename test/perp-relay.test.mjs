// The live relay of the perpetuals: what seqobd's own handlers answer (vectors/perp-relay.json), read by the
// site, and what the site does with a relay that serves less.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  bookOfQuotes, checkCross, fetchLocks, fetchMakers, fetchQuotes, live, parseCross, parseExact, parseLocks, parseMakers, parseQuotes, whole,
} from '../shared/perp-relay.js';
import { fetchBook } from '../shared/perp-feed.js';
import { RATIO_ONE, impliedBtcBook, isCrossed, quoteOrder } from '../shared/perp-math.js';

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
  for (const [name, value] of [['SettleAsset', Array(32).fill(0)], ['ReserveAtoms', 0], ['ReserveAtoms', '40000000000000001'], ['LiqBondAtoms', 99_999_999], ['LiqBondAtoms', 1e15 + 1], ['FeeBPS', 1], ['FeeBPS', 10_001], ['Collateral', 0], ['Collateral', 16], ['FeeBPS', -1], ['Maker', null]]) assert.equal(breaks(LIVE.makers, 'makers', parseMakers, name, value), 1, name);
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
test('a level never holds more than a size may be, and best prices that meet are not crossed', () => {
  const q = (side, price, size = 1n) => ({ pricedIn: 'USD', side, price, size, expiresAt: 10 });
  assert.equal(isCrossed(bookOfQuotes([q('bid', 100n), q('ask', 100n)], 1)), false);
  assert.deepEqual(bookOfQuotes([q('bid', 99n), q('bid', 100n), q('ask', 102n), q('ask', 100n)], 1), { bids: [{ price: 100n, size: 1n }, { price: 99n, size: 1n }], asks: [{ price: 100n, size: 1n }, { price: 102n, size: 1n }] });
  assert.equal(bookOfQuotes([q('bid', 1n, 10n ** 16n), q('bid', 1n, 5n)], 1).bids[0].size, 10n ** 16n);
});

test('one quote above another maker\'s ask costs no level, and nothing is priced until it goes', () => {
  const usd = (n) => BigInt(n) * 10n ** 8n, unit = 10n ** 8n;
  const q = (side, price, expiresAt = 100) => ({ pricedIn: 'USD', side, price: usd(price), size: unit, expiresAt });
  const quotes = [q('bid', 2998), q('bid', 2999), q('ask', 3001), q('ask', 3002), q('bid', 3010, 5)];
  const crossed = bookOfQuotes(quotes, 1), sound = bookOfQuotes(quotes, 5);
  assert.deepEqual([crossed.bids.map((l) => l.price), crossed.asks.map((l) => l.price)], [[usd(3010), usd(2999), usd(2998)], [usd(3001), usd(3002)]]);
  assert.deepEqual([isCrossed(crossed), isCrossed(sound), isCrossed({ bids: [], asks: crossed.asks })], [true, false, false]);
  const order = (base, over = {}, btc = null) => quoteOrder({ marketId: 1, pricedIn: btc ? 'BTC' : 'USD', side: 'buy', size: unit, books: { base, btc }, ...over });
  for (const side of ['buy', 'sell']) {
    assert.throws(() => order(crossed, { side }), /crossed/);
    assert.throws(() => order(crossed, { side, limit: RATIO_ONE / 20n }, sound), /crossed/);
    assert.throws(() => order(sound, { side, limit: RATIO_ONE / 20n }, crossed), /crossed/);
    assert.ok(order(sound, { side }));
  }
  // A book in BTC can be shown from it, and is refused to whoever does not ask for that.
  assert.throws(() => impliedBtcBook(1, crossed, sound), /crossed/);
  const shown = impliedBtcBook(1, crossed, sound, { one: RATIO_ONE, allowCrossed: true });
  assert.deepEqual([shown.bids[0].basePrice, shown.asks[0].basePrice], [usd(3010), usd(3001)]);
  assert.throws(() => impliedBtcBook(1, { bids: [...sound.bids].reverse(), asks: [] }, sound, { allowCrossed: true }), /not sorted/);
});

// ---- long numbers ----
test('numbers past 2^53 are read from the text to the last digit', async () => {
  assert.deepEqual(parseExact('{"a":9007199254740993,"b":-9007199254740993,"c":123456789012345,"d":1.2345678901234567,"e":1234567890123456e2,"f":[40000000000000000, true,null]}'),
    { a: '9007199254740993', b: '-9007199254740993', c: 123456789012345, d: '1.2345678901234567', e: '1234567890123456e2', f: ['40000000000000000', true, null] });
  // Digits in a text or a name stay there, whatever its escapes.
  for (const j of [{ 'x\\"9007199254740993': '9007199254740993' }, { a: '\\', b: ':9007199254740993,"c":1' }, { 9007199254740993n: 1 }]) assert.deepEqual(parseExact(JSON.stringify(j)), j);
  for (const text of ['', '{9007199254740993:1}', '[00009007199254740993]', '[9007199254740993', '[9007199254740993 1]']) assert.throws(() => parseExact(text), SyntaxError, text);
  assert.equal(parseExact(JSON.stringify(['a'.repeat(3e6), 1]).replace('1]', '9007199254740993]'))[1], '9007199254740993');

  const with_ = (wire, ...swaps) => swaps.reduce((t, [a, b]) => { assert.ok(t.includes(a), a); return t.replace(a, b); }, JSON.stringify(wire));
  const text = (body) => [200, body];
  const { fetchFn } = relay({
    '/seqob/v1/perp/makers': text(with_(LIVE.makers, ['"ReserveAtoms":1000', '"ReserveAtoms":39999999999999999'], [`"ExpiresAt":${LIVE.now + 60}`, '"ExpiresAt":4000000000'])),
    '/seqob/v1/perp/markets/1/quotes': text(with_(LIVE.quotes, ['"PriceE8":299900000000', '"PriceE8":9007199254740993'], ['"SizeAtoms":100', '"SizeAtoms":9999999999999999'])),
  });
  assert.equal((await fetchMakers({ endpoints, fetchFn }))[0].reserve, 39999999999999999n);
  const [q] = await fetchQuotes(1, { endpoints, fetchFn });
  assert.deepEqual([q.price, q.size], [9007199254740993n, 9999999999999999n]);
  const most = copy(LIVE.makers); Object.assign(most.makers[0], { ReserveAtoms: '40000000000000000', LiqBondAtoms: 1e15 });
  assert.deepEqual([parseMakers(most)[0].reserve, parseMakers(most)[0].liquidationBond], [4n * 10n ** 16n, 10n ** 15n]);
});

test('a number with a fraction or an exponent is no whole one, though it would round to one', () => {
  const odd = ['99999999.999999999', '1.99999999999999999', '1e-400', '1.0', '1e3', '1E3', '100e-2', '-0.0', '9007199254740993.0'];
  for (const n of odd) {
    assert.deepEqual(parseExact(`{"a":${n},"b":[${n},1],"c":"${n}"}`), { a: n, b: [n, 1], c: n });
    assert.throws(() => whole(parseExact(n)), /not a whole number/, n);
    assert.throws(() => whole(parseExact(n), { signed: true }), /not a whole number/, n);
  }
  // Each field of an entry that is a whole number, by the text of the answer.
  const swap = (wire, name, n) => { const t = JSON.stringify(wire), to = t.replace(new RegExp(`"${name}":\\d+`), `"${name}":${n}`); assert.notEqual(to, t, name); return parseExact(to); };
  for (const n of odd) {
    for (const name of ['ReserveAtoms', 'LiqBondAtoms', 'FeeBPS', 'Collateral', 'ExpiresAt']) assert.equal(parseMakers(swap(LIVE.makers, name, n)).length, 0, `${name} ${n}`);
    for (const name of ['MarketID', 'Side', 'PriceE8', 'SizeAtoms', 'MaxIMRBPS', 'ExpiresAt']) assert.equal(parseQuotes(swap(LIVE.quotes, name, n), 1).length, 3, `${name} ${n}`);
    for (const name of ['Vout', 'Deadline']) assert.equal(parseLocks(swap(LIVE.locks, name, n)).length, 0, `${name} ${n}`);
    assert.throws(() => parseQuotes(swap(LIVE.quotes, 'market_id', n), 1), /another market/);
    // A byte is one too.
    assert.equal(parseMakers(parseExact(JSON.stringify(LIVE.makers).replace(/"Maker":\[\d+/, `"Maker":[${n}`))).length, 0, n);
  }
});

// ---- entries that ran out, and entries given twice ----
test('an offer that ran out is none', async (t) => {
  const two = copy(LIVE.makers); two.makers.push({ ...two.makers[0], ExpiresAt: LIVE.now });
  const { fetchFn } = relay({ '/seqob/v1/perp/makers': [200, two] });
  t.mock.method(Date, 'now', () => LIVE.now * 1000);
  assert.deepEqual((await fetchMakers({ endpoints, fetchFn })).map((m) => m.expiresAt), [LIVE.now + 60]);
  assert.deepEqual(live([{ expiresAt: 9 }, { expiresAt: 10 }, { expiresAt: 11 }], 10), [{ expiresAt: 11 }]);
});
test('a quote given twice counts once, in the state it was made against last', () => {
  const j = copy(LIVE.quotes), [first] = j.quotes;
  const again = (over) => ({ ...first, ...over });
  j.quotes.push(again({}), again({ StateSeqHint: 9, SizeAtoms: 7 }), again({ StateSeqHint: 3, SizeAtoms: 8 }), again({ StateSeqHint: null, SizeAtoms: 9 }));
  assert.equal(parseQuotes(j, 1).length, LIVE.quotes.quotes.length);
  assert.equal(parseQuotes(j, 1)[0].size, 7n);
  // The latest one is the quote even when it has run out.
  j.quotes.push(again({ StateSeqHint: 10, ExpiresAt: 1 }));
  assert.equal(bookOfQuotes(parseQuotes(j, 1), LIVE.now).bids[0].size, 100n);
  // The same id of another maker, or in BTC, is another quote, as the relay keeps them.
  for (const over of [{ Maker: Array(32).fill(0x77) }, { PricedInBTC: true }]) {
    const k = copy(LIVE.quotes); k.quotes.push({ ...first, ...over });
    assert.equal(parseQuotes(k, 1).length, LIVE.quotes.quotes.length + 1);
  }
});

// ---- the requests ----
test('each read asks its path, and the next relay when one fails', async (t) => {
  t.mock.method(Date, 'now', () => LIVE.now * 1000);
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
async function bookFrom(t, table, relays = ['https://one.example']) {
  const r = relay(table), now = Date.now;
  t.mock.method(globalThis, 'fetch', r.fetchFn);
  globalThis.SEQ_ENDPOINTS = { relays };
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

test('a relay without quotes does not speak for one that is down', async (t) => {
  const two = ['https://one.example', 'https://two.example'];
  for (const down of [[503, {}], [429, {}], new Error('down')]) for (const at of two) {
    await assert.rejects(bookFrom(t, { [at + QUOTES]: down, [DEMO]: demo }, two), (e) => e.status !== 404, `${at} ${down}`);
  }
  const { book, asked } = await bookFrom(t, { [DEMO]: demo }, two);
  assert.deepEqual([book.bids.length, asked], [1, [QUOTES, QUOTES, DEMO]]);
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
  for (const text of ['', '{', 'null', '[]', '{}', '{"terms":1}', '{"terms":{}}', '{"terms":{"A":{},"B":{}}}']) {
    const { asked, fetchFn } = relay({});
    await assert.rejects(checkCross(text, { endpoints, fetchFn }), undefined, text);
    assert.deepEqual(asked, []);
  }
});
test('a refusal is the relay\'s answer, and only a relay that cannot judge is passed over', async () => {
  const refused = relay({ [CROSS]: [400, LIVE.refused.json] });
  await assert.rejects(checkCross(LIVE.cross.request, { endpoints, fetchFn: refused.fetchFn }), new RegExp(LIVE.refused.json.message));
  assert.equal(refused.asked.length, 1);
  for (const first of [[503, { code: 503, message: 'current relay view unavailable' }], [404, '404 page not found\n'], new Error('down')]) {
    const r = relay({ ['https://one.example' + CROSS]: first, ['https://two.example' + CROSS]: [200, LIVE.cross.answer] });
    assert.equal((await checkCross(LIVE.cross.request, { endpoints, fetchFn: r.fetchFn })).state, 'locked');
    assert.equal(r.asked.length, 2);
  }
});
test('only the fields of an unsigned crossing are sent', async () => {
  const whole = JSON.parse(LIVE.cross.request);
  const changed = (edit) => { const j = copy(whole); edit(j); return JSON.stringify(j); };
  const leg = (edit) => changed((j) => edit(j.terms.A));
  const refused = [
    ['a completed signature in the terms', changed((j) => { j.terms.completed_a = Array(64).fill(1); }), /completed signature/],
    ['one of the other side', changed((j) => { j.Completed_B = Array(64).fill(1); }), /completed signature/],
    ['a secret', changed((j) => { j.secret = '00'; }), /no field secret/],
    ['a secret in a leg', leg((a) => { a.Secret = 1; }), /no field Secret/],
    ['a name in another case', changed((j) => { j.Terms = j.terms; }), /no field Terms/],
    ['a name every object has', LIVE.cross.request.replace('{', '{"constructor":1,'), /no field constructor/],
    ['one adaptor signature', changed((j) => { delete j.adaptor_b; }), /both adaptor signatures or neither/],
    ['an adaptor signature that is null', changed((j) => { j.adaptor_a = null; }), /adaptor_a/],
    ['a signature of 64 bytes as an adaptor one', changed((j) => { j.adaptor_a.pop(); }), /adaptor_a/],
    ['a byte past 255', changed((j) => { j.adaptor_a[0] = 256; }), /adaptor_a/],
    ['a long point', changed((j) => { j.terms.Point.push(1); }), /Point/],
    ['a key as text', leg((a) => { a.Signer = 'ab'; }), /Signer/],
    ['a fraction', LIVE.cross.request.replace('"SettleScale":100', '"SettleScale":1e2'), /SettleScale/],
    ['a list as a number', leg((a) => { a.Step.Fills = 1; }), /Fills/],
    ['no terms', '{}', /no terms/],
    // The first of two is gone once parsed, but not from what would be sent.
    ['terms twice', `{"terms":{"Signer":[1]},${LIVE.cross.request.slice(1)}`, /no field Signer/],
    ['a good field twice', LIVE.cross.request.replace('"terms":{', '"terms":{"MarketID":1,'), /MarketID twice/],
  ];
  for (const [name, text, why] of refused) {
    const { asked, fetchFn } = relay({ [CROSS]: [200, LIVE.cross.answer] });
    JSON.parse(text);
    await assert.rejects(checkCross(text, { endpoints, fetchFn }), why, name);
    assert.deepEqual(asked, [], name);
  }
  // What the relay takes goes through as it is, its spaces and long numbers included.
  const spaced = JSON.stringify(whole, null, 2).replace('"Epoch": 1', '"Epoch": 18446744073709551615').replace('"ClearingScript": ""', '"ClearingScript": "\\u0051\\"{,"');
  for (const text of [spaced, changed((j) => { delete j.adaptor_a; delete j.adaptor_b; })]) {
    const { asked, fetchFn } = relay({ [CROSS]: [200, LIVE.cross.answer] });
    await checkCross(text, { endpoints, fetchFn });
    assert.deepEqual(asked.map((a) => a.body), [text]);
  }
});
test('a crossing with any field of its terms left out is not sent', async () => {
  const request = JSON.parse(LIVE.cross.request);
  // The lists that are null here are given an entry each, for its fields to count too.
  const pledge = request.terms.A.Vault.Pledge;
  for (const l of [request.terms.A, request.terms.B]) {
    l.Vault.Aux = [{ MarketID: 0, Balance: 1, InitialBPS: 1, MaintenanceBPS: 1 }];
    l.Prev.Aux = [{ Balance: 1, LastPrice: 1 }]; l.Next.Aux = copy(l.Prev.Aux); l.Prev.Positions = copy(l.Next.Positions);
  }
  const ask = async (j) => {
    const { asked, fetchFn } = relay({ [CROSS]: [200, LIVE.cross.answer] });
    return checkCross(typeof j === 'string' ? j : JSON.stringify(j), { endpoints, fetchFn }).then(() => [asked.length, null], (e) => [asked.length, e.message]);
  };
  assert.deepEqual(await ask(request), [1, null]);
  // Every field of every object below the terms, by its path.
  const fields = (v, path) => (v === null || typeof v !== 'object' || typeof v[0] === 'number' ? [] : Object.keys(v).flatMap((k) => [...(Array.isArray(v) ? [] : [[...path, k]]), ...fields(v[k], [...path, k])]));
  const all = fields(request.terms, ['terms']);
  // By the structs of seqobd: 6 of the terms, and for each leg 5, 8 of the vault, 3 of its domain, 4 of its
  // collateral, 11 of each state with 2 of its collateral and 4 of each position, 3 of the step with 4 of
  // each fill, and a pledge in each of the three.
  const states = 2 * (11 + 2 + 2 * 4);
  assert.equal(all.length, 6 + 2 * (5 + 8 + 3 + 4 + states + 3 + 2 * 4 + 3 * Object.keys(pledge).length));
  for (const path of all) {
    const j = copy(request), key = path.at(-1), holder = path.slice(0, -1);
    delete holder.reduce((o, k) => o[k], j)[key];
    const name = holder.findLast((k) => !/^\d+$/.test(k));
    assert.deepEqual(await ask(j), [0, `The crossing has no ${key} in ${name}.`], path.join('.'));
  }
  assert.deepEqual(await ask('{"terms":{}}'), [0, 'The crossing has no MarketID in terms.']);
  assert.deepEqual(await ask('{"terms":{"A":{},"B":{}}}'), [0, 'The crossing has no Signer in A.']);
  // A list that is null is there.
  assert.deepEqual(await ask(LIVE.cross.request), [1, null]);
});
test('a crossing goes to sound addresses, past an answer that is none, once when too large, and says it cleanly', async () => {
  const ask = (table, relays = endpoints.relays) => { const r = relay(table); return { r, done: checkCross(LIVE.cross.request, { endpoints: { relays }, fetchFn: r.fetchFn }) }; };
  const one = 'https://one.example' + CROSS, two = 'https://two.example' + CROSS, good = [200, LIVE.cross.answer];
  const bad = ask({ [CROSS]: good }, ['http://plain.example', 'https://user:pass@one.example', 'https://two.example']);
  assert.equal((await bad.done).state, 'locked');
  assert.deepEqual(bad.r.asked.map((a) => a.url), [two]);
  await assert.rejects(ask({}, ['http://plain.example']).done, /Invalid endpoint URL/);
  for (const odd of [[200, { state: 'done' }], [200, 'hello'], [200, 'null']]) {
    const { r, done } = ask({ [one]: odd, [two]: good });
    assert.equal((await done).state, 'locked', JSON.stringify(odd));
    assert.equal(r.asked.length, 2);
  }
  await assert.rejects(ask({ [CROSS]: [200, {}] }).done, /HTTP 200, and not with a crossing/);
  for (const body of [{ code: 413, message: 'request too large' }, '<html>413</html>']) {
    const { r, done } = ask({ [one]: [413, body], [two]: good });
    await assert.rejects(done, (e) => e.status === 413);
    assert.equal(r.asked.length, 1);
  }
  await assert.rejects(ask({ [CROSS]: [400, { message: 'no\u202e\u0007 such\u200b leg' + 'x'.repeat(300) }] }).done, (e) => e.message.startsWith('no such legx') && e.message.length === 200);
  await assert.rejects(ask({ [CROSS]: [409, { message: { a: 1 } }] }).done, /^Error: HTTP 409$/);
});
