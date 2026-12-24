import test from 'node:test';
import assert from 'node:assert/strict';
import { createOrderTicket } from '../js/market-page.js';

// Minimal DOM harness for exercising the real order ticket rendering, events, and DOM lookups.
function createFakeDom() {
  const doc = { activeElement: null };

  class FakeElement {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.id = '';
      this.className = '';
      this._textContent = '';
      this.children = [];
      this.parentNode = null;
      this.attributes = new Map();
      this.listeners = new Map();
      this.style = {};
      this.dataset = {};
      this.value = '';
      this.checked = false;
      this.disabled = false;
      this.readOnly = false;
      this.hidden = false;
      this.open = false;
      this.onclick = null;
      this.onchange = null;
      this.selectionStart = null;
      this.selectionEnd = null;
      this.classList = {
        add: (...cs) => {
          const cur = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cs) cur.add(c);
          this.className = [...cur].join(' ');
        },
        remove: (...cs) => {
          const cur = new Set(this.className.split(/\s+/).filter(Boolean));
          for (const c of cs) cur.delete(c);
          this.className = [...cur].join(' ');
        },
        contains: (c) => this.className.split(/\s+/).filter(Boolean).includes(c),
      };
    }
    get textContent() { return this._textContent; }
    set textContent(v) {
      this._textContent = v == null ? '' : String(v);
      if (this._textContent === '') {
        for (const ch of this.children) ch.parentNode = null;
        this.children = [];
      }
    }
    appendChild(child) {
      child.parentNode = this;
      this.children.push(child);
      return child;
    }
    setAttribute(k, v) { this.attributes.set(k, String(v)); }
    getAttribute(k) { return this.attributes.get(k) ?? null; }
    addEventListener(type, fn) {
      if (!this.listeners.has(type)) this.listeners.set(type, []);
      this.listeners.get(type).push(fn);
    }
    dispatchEvent(evt) {
      const type = typeof evt === 'string' ? evt : evt.type;
      if (type === 'click' && typeof this.onclick === 'function') this.onclick(evt);
      if (type === 'change' && typeof this.onchange === 'function') this.onchange(evt);
      for (const fn of this.listeners.get(type) || []) fn(evt);
    }
    click() {
      if (this.disabled) return;
      this.dispatchEvent({ type: 'click', target: this });
    }
    focus() { doc.activeElement = this; }
    setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; }
    contains(node) {
      let cur = node;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    _walk(out = []) {
      for (const ch of this.children) {
        out.push(ch);
        ch._walk(out);
      }
      return out;
    }
    _matches(sel) {
      if (sel === 'button') return this.tagName === 'BUTTON';
      if (sel === 'details.t-opts') return this.tagName === 'DETAILS' && this.className.split(/\s+/).includes('t-opts');
      if (sel.startsWith('.')) {
        const [cls, tag] = sel.slice(1).split(/\s+/);
        if (!tag) return this.className.split(/\s+/).includes(cls);
        return this.tagName === tag.toUpperCase() && this._hasAncestorClass(cls);
      }
      return false;
    }
    _hasAncestorClass(cls) {
      let p = this.parentNode;
      while (p) {
        if (p.className.split(/\s+/).includes(cls)) return true;
        p = p.parentNode;
      }
      return false;
    }
    querySelector(sel) { return this._walk().find((n) => n._matches(sel)) || null; }
    querySelectorAll(sel) { return this._walk().filter((n) => n._matches(sel)); }
  }

  const root = new FakeElement('div');
  const orderForm = new FakeElement('div'); orderForm.id = 'orderForm';
  const sheetTitle = new FakeElement('span'); sheetTitle.id = 'sheetTitle';
  const ticketCard = new FakeElement('section'); ticketCard.id = 'ticketCard';
  const shade = new FakeElement('div'); shade.id = 'shade';
  const phBal = new FakeElement('div'); phBal.id = 'phBal';
  root.appendChild(ticketCard);
  ticketCard.appendChild(sheetTitle);
  ticketCard.appendChild(orderForm);
  root.appendChild(shade);
  root.appendChild(phBal);

  const byId = (id) => root._walk().find((n) => n.id === id) || null;
  const createEl = (t, c, txt) => {
    const e = new FakeElement(t);
    if (c) e.className = c;
    if (txt != null) e.textContent = txt;
    return e;
  };
  return { root, doc, byId, createEl };
}

function deferred() {
  let resolve, reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

const TSEQ = '0000000000000000000000000000000000000000000000000000000000000001';
const USDX = '2a515539da5e6a60caa7766ecd65bac0c10d15717ddd2088844ba58f4d04b9de';

function makeBook({ bid = 0.2, ask = 0.201, size = 1000n * 100_000_000n } = {}) {
  const bidTotal = BigInt(Math.round(Number(size) * bid));
  const askTotal = BigInt(Math.round(Number(size) * ask));
  return {
    bids: [{ price: bid, size, total: bidTotal, orders: 1 }],
    asks: [{ price: ask, size, total: askTotal, orders: 1 }],
    best: { bid, ask },
  };
}

function makeHarness({
  view = { base: TSEQ, quote: USDX },
  canon = { base: TSEQ, quote: USDX },
  inv = false,
  book = makeBook(),
  features = ['order-no-rest', 'order-post-only'],
  held = { [TSEQ]: String(500n * 100_000_000n), [USDX]: String(500n * 100_000_000n), BTC: String(2n * 100_000_000n) },
} = {}) {
  const dom = createFakeDom();
  let curView = view;
  let curCanon = canon;
  let curInv = inv;
  let curBook = book;
  let bookLoaded = true;
  let bookError = null;
  let alive = true;
  let connectedAcc = { address: 'tex1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' };
  let walletState = { held, spendable: held, features: new Set(features) };
  let refreshWalletCalls = 0;
  let refreshBookCalls = 0;
  let beginFeatureReadImpl = () => null;
  let syncBookFeaturesImpl = () => false;

  let connectImpl = async () => connectedAcc;
  let tryFeaturesImpl = async () => new Set(walletState.features);
  let supportsImpl = async () => true;
  let placeOrderImpl = async () => ({ trade: 't1', filled: 1, failed: [], order: null });
  const placeOrderCalls = [];

  const provider = {
    hasWallet: () => true,
    account: () => connectedAcc,
    connect: () => connectImpl(),
    supports: (m) => supportsImpl(m),
    tryFeatures: () => tryFeaturesImpl(),
    features: async () => (await tryFeaturesImpl()) || new Set(),
    request: (method, params) => {
      if (method === 'placeOrder') {
        placeOrderCalls.push(params);
        return placeOrderImpl(params);
      }
      throw new Error('unexpected method ' + method);
    },
  };

  const labels = { [TSEQ]: 'tSEQ', [USDX]: 'USDX', BTC: 'BTC' };
  const ticket = createOrderTicket({
    getView: () => curView,
    getCanon: () => curCanon,
    getInv: () => curInv,
    getBookState: () => ({ book: curBook, bookLoaded, bookError }),
    getWalletState: () => walletState,
    isAlive: () => alive,
    provider,
    byId: dom.byId,
    createEl: dom.createEl,
    getDoc: () => dom.doc,
    onRefreshWallet: () => { refreshWalletCalls++; },
    onRefreshBook: () => { refreshBookCalls++; },
    onBeginFeatureRead: () => beginFeatureReadImpl(),
    onSyncBookFeatures: (f, t) => syncBookFeaturesImpl(f, t),
    fmtDisplayPrice: (p) => String(p),
    precFn: () => 8,
    tkFn: (h) => labels[h] || h,
    priceUsdFn: (h) => (h === USDX ? 1 : h === TSEQ ? 0.2 : h === 'BTC' ? 50000 : null),
    unitsFn: (atoms) => {
      const s = BigInt(atoms).toString().padStart(9, '0');
      const whole = s.slice(0, -8);
      const frac = s.slice(-8).replace(/0+$/, '');
      return frac ? `${whole}.${frac}` : whole;
    },
    fmtMagnitudeFn: (atoms) => {
      const s = BigInt(atoms).toString().padStart(9, '0');
      const whole = s.slice(0, -8);
      const frac = s.slice(-8).replace(/0+$/, '');
      return frac ? `${whole}.${frac}` : whole;
    },
  });

  ticket.resetForPair();

  return {
    dom,
    ticket,
    placeOrderCalls,
    get refreshWalletCalls() { return refreshWalletCalls; },
    get refreshBookCalls() { return refreshBookCalls; },
    setPlaceOrder: (fn) => { placeOrderImpl = fn; },
    setConnect: (fn) => { connectImpl = fn; },
    setTryFeatures: (fn) => { tryFeaturesImpl = fn; },
    setSupports: (fn) => { supportsImpl = fn; },
    setAccount: (acc) => { connectedAcc = acc; },
    setWalletState: (next) => { walletState = next; },
    setBookState: (next) => {
      if ('book' in next) curBook = next.book;
      if ('bookLoaded' in next) bookLoaded = next.bookLoaded;
      if ('bookError' in next) bookError = next.bookError;
    },
    setPairState: ({ view: v, canon: c, inv: i = false, book: b = makeBook() }) => {
      curView = v; curCanon = c; curInv = i; curBook = b; bookLoaded = true; bookError = null;
      ticket.resetForPair();
    },
    setAlive: (v) => { alive = v; },
    setBeginFeatureRead: (fn) => { beginFeatureReadImpl = fn; },
    setSyncBookFeatures: (fn) => { syncBookFeaturesImpl = fn; },
  };
}

test('book and wallet refreshes while a market sell is in flight never lose the refusal or wipe typed inputs', async () => {
  const h = makeHarness();
  const { dom, ticket } = h;

  // Switch to Sell and type 20 tSEQ (reproducing the tSEQ-USDX market sell scenario).
  dom.byId('side-sell').click();
  const pay = dom.byId('fPay');
  pay.value = '20';
  pay.dispatchEvent('input');
  assert.equal(dom.byId('fReceive').value, '4');

  const pendingOrder = deferred();
  h.setPlaceOrder(() => pendingOrder.promise);

  // Start submission.
  const submitDone = ticket.submit();
  // Wait a tick for async tryFeatures + supports to reach placeOrder.
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(ticket.busy, true);
  assert.equal(dom.byId('fGo').disabled, true);
  assert.equal(dom.byId('fStatus').textContent, 'Waiting for your approval in the wallet…');
  assert.equal(ticket.status.now().kind, 'pending');

  // Fire book refresh with a transient relay error, then recovery, while order is in flight.
  h.setBookState({ bookLoaded: false, bookError: 'HTTP 502' });
  ticket.onBookUpdate();
  assert.equal(dom.byId('fPay').value, '20', 'book error mid-flight must not wipe You pay');
  assert.equal(dom.byId('fReceive').value, '4', 'book error mid-flight must not wipe You receive');
  assert.equal(dom.byId('fGo').disabled, true);
  assert.equal(dom.byId('fStatus').textContent, 'Waiting for your approval in the wallet…');

  h.setBookState({ bookLoaded: true, bookError: null, book: makeBook({ bid: 0.199, ask: 0.201 }) });
  ticket.onBookUpdate();

  // Fire wallet feature change + transient account drop/reconnect while order is in flight.
  h.setAccount(null);
  h.setWalletState({ held: {}, spendable: null, features: new Set() });
  ticket.syncWalletState();
  assert.equal(dom.byId('fPay').value, '20', 'transient disconnect mid-flight must not wipe inputs');
  assert.equal(dom.byId('fGo').disabled, true, 'submit button must remain disabled while busy');
  assert.equal(dom.byId('fStatus').textContent, 'Waiting for your approval in the wallet…');

  h.setAccount({ address: 'tex1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq' });
  h.setWalletState({
    held: { [TSEQ]: String(500n * 100_000_000n), [USDX]: String(500n * 100_000_000n) },
    spendable: { [TSEQ]: String(500n * 100_000_000n), [USDX]: String(500n * 100_000_000n) },
    features: new Set(['order-no-rest', 'order-post-only', 'order-auction']),
  });
  ticket.syncWalletState();

  // Wallet refuses the order.
  const refusal = 'Nobody could confirm a price for this just now. Nothing has moved: try again in a moment.';
  pendingOrder.reject(new Error(refusal));
  await submitDone;

  // Live DOM #fStatus MUST show the refusal, and #fPay MUST still hold 20.
  assert.equal(ticket.busy, false);
  assert.equal(dom.byId('fStatus').className, 'status err');
  assert.equal(dom.byId('fStatus').textContent, refusal);
  assert.equal(ticket.status.now().kind, 'refused');
  assert.equal(dom.byId('fPay').value, '20', 'refusal preserves typed amount so user can retry');
  // Deferred feature update ('order-auction') flushed cleanly after settlement.
  assert.ok(dom.byId('type-auction'), 'deferred feature update applied after submission settled');

  // Another background feature refresh after the refusal must NOT wipe the refusal or inputs.
  h.setWalletState({
    held: { [TSEQ]: String(500n * 100_000_000n), [USDX]: String(500n * 100_000_000n) },
    spendable: { [TSEQ]: String(500n * 100_000_000n), [USDX]: String(500n * 100_000_000n) },
    features: new Set(['order-no-rest', 'order-post-only']),
  });
  ticket.syncWalletState();
  assert.equal(dom.byId('fStatus').textContent, refusal);
  assert.equal(dom.byId('fStatus').className, 'status err');
  assert.equal(dom.byId('fPay').value, '20');
});

test('confirmation result survives mid-flight and post-flight refreshes and clears inputs', async () => {
  const h = makeHarness();
  const { dom, ticket } = h;

  const pay = dom.byId('fPay');
  pay.value = '10';
  pay.dispatchEvent('input');

  const pendingOrder = deferred();
  h.setPlaceOrder(() => pendingOrder.promise);

  const submitDone = ticket.submit();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();

  // Wallet features change while approval is pending.
  h.setWalletState({
    held: { [TSEQ]: String(500n * 100_000_000n), [USDX]: String(500n * 100_000_000n) },
    spendable: { [TSEQ]: String(500n * 100_000_000n), [USDX]: String(500n * 100_000_000n) },
    features: new Set(['order-no-rest', 'order-auction']),
  });
  ticket.syncWalletState();
  ticket.onBookUpdate();

  pendingOrder.resolve({ trade: 't9', filled: 1, failed: [], order: null });
  await submitDone;

  const expected = 'Traded with 1 order. Follow it under Open orders.';
  assert.equal(dom.byId('fStatus').className, 'status ok');
  assert.equal(dom.byId('fStatus').textContent, expected);
  assert.equal(ticket.status.now().kind, 'succeeded');
  assert.equal(dom.byId('fPay').value, '');
  assert.equal(dom.byId('fReceive').value, '');

  // Subsequent wallet refresh keeps the confirmation visible.
  h.setWalletState({
    held: { [TSEQ]: String(550n * 100_000_000n), [USDX]: String(490n * 100_000_000n) },
    spendable: { [TSEQ]: String(550n * 100_000_000n), [USDX]: String(490n * 100_000_000n) },
    features: new Set(['order-no-rest']),
  });
  ticket.syncWalletState();
  assert.equal(dom.byId('fStatus').textContent, expected);
  assert.equal(dom.byId('fStatus').className, 'status ok');
});

test('editing amount or switching side or mode cleanly clears old settled status', async () => {
  const h = makeHarness();
  const { dom, ticket } = h;

  // Trigger a refusal.
  dom.byId('fPay').value = '10';
  dom.byId('fPay').dispatchEvent('input');
  h.setPlaceOrder(async () => { throw new Error('Not offered right now.'); });
  await ticket.submit();
  assert.equal(dom.byId('fStatus').textContent, 'Not offered right now.');

  // Editing amount clears status.
  dom.byId('fPay').value = '12';
  dom.byId('fPay').dispatchEvent('input');
  assert.equal(dom.byId('fStatus').textContent, '');
  assert.equal(dom.byId('fStatus').className, 'status');
  assert.equal(ticket.status.now().kind, 'idle');

  // Trigger a confirmation, then switch side -> clears status.
  h.setPlaceOrder(async () => ({ trade: 't2', filled: 1, failed: [], order: null }));
  await ticket.submit();
  assert.match(dom.byId('fStatus').textContent, /Traded with 1 order/);

  dom.byId('side-sell').click();
  assert.equal(dom.byId('fStatus').textContent, '');
  assert.equal(ticket.status.now().kind, 'idle');

  // Trigger another refusal, then switch order type to Limit -> clears status.
  dom.byId('fPay').value = '5';
  dom.byId('fPay').dispatchEvent('input');
  h.setPlaceOrder(async () => { throw new Error('No firm offer.'); });
  await ticket.submit();
  assert.equal(dom.byId('fStatus').textContent, 'No firm offer.');

  dom.byId('type-limit').click();
  assert.equal(dom.byId('fStatus').textContent, '');
  assert.equal(ticket.status.now().kind, 'idle');
});

test('overlapping clicks during async capability check never submit twice, and failed tryFeatures falls back to cached features', async () => {
  const h = makeHarness();
  const { dom, ticket } = h;

  dom.byId('fPay').value = '10';
  dom.byId('fPay').dispatchEvent('input');

  const featGate = deferred();
  h.setTryFeatures(() => featGate.promise);
  const orderGate = deferred();
  h.setPlaceOrder(() => orderGate.promise);

  // Two rapid clicks while tryFeatures() is still pending.
  const p1 = ticket.submit();
  assert.equal(ticket.busy, true, 'busy must flip true synchronously before first await');
  assert.equal(dom.byId('fGo').disabled, true, 'button disables synchronously on first click');
  const p2 = ticket.submit();

  // Simulate a transient capability read failure (returns null) -> falls back to known features (which include order-no-rest).
  featGate.resolve(null);
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();

  assert.equal(h.placeOrderCalls.length, 1, 'second overlapping click must not issue a second placeOrder');
  // Verify the capped market order used cached order-no-rest (IOC limit with cap price, not uncapped downgrade).
  assert.equal(h.placeOrderCalls[0].type, 'limit');
  assert.equal(h.placeOrderCalls[0].rest, false);
  assert.ok(BigInt(h.placeOrderCalls[0].price) > 0n);
  orderGate.resolve({ trade: 't3', filled: 1, failed: [], order: null });
  await Promise.all([p1, p2]);
  assert.match(dom.byId('fStatus').textContent, /Traded with 1 order/);
});

test('account replacement before store sync blocks submitting previous account draft and resets slippage cap', async () => {
  const h = makeHarness();
  const { dom, ticket } = h;

  // Under account A, choose "No cap" and enter an amount.
  const noCapBtn = dom.root.querySelectorAll('.t-slip-row button').find((b) => b.textContent === 'No cap');
  noCapBtn.click();
  dom.byId('fPay').value = '10';
  dom.byId('fPay').dispatchEvent('input');

  // Provider switches to account B BEFORE syncWalletState() has fired.
  h.setAccount({ address: 'tex1differentaccountBeforeSync9999999' });
  await ticket.submit();

  assert.equal(h.placeOrderCalls.length, 0, 'account A draft must never be submitted under account B');
  assert.equal(dom.byId('fPay').value, '', 'previous account draft must be cleared');
  assert.equal(dom.byId('fStatus').className, 'status err');
  assert.match(dom.byId('fStatus').textContent, /account changed/i);
  const onePctBtn = dom.root.querySelectorAll('.t-slip-row button').find((b) => b.textContent === '1%');
  assert.equal(onePctBtn.getAttribute('aria-pressed'), 'true', 'account switch must restore 1% default slippage cap');
});

test('disconnect then reconnect as a different account during submit invalidates draft and resets slippage cap', async () => {
  const h = makeHarness();
  const { dom, ticket } = h;

  // Under account A, select "No cap" and enter an amount.
  const noCapBtn = dom.root.querySelectorAll('.t-slip-row button').find((b) => b.textContent === 'No cap');
  noCapBtn.click();
  dom.byId('fPay').value = '10';
  dom.byId('fPay').dispatchEvent('input');

  // Account A disconnects, then submit() reconnects as account B.
  h.setAccount(null);
  ticket.syncWalletState();
  h.setConnect(async () => {
    const accB = { address: 'tex1reconnectedAsAccountB99999999999' };
    h.setAccount(accB);
    return accB;
  });

  await ticket.submit();
  assert.equal(h.placeOrderCalls.length, 0, 'account A draft must not submit after reconnecting as account B');
  assert.equal(ticket.busy, false, 'ticket must not remain busy after reconnect reset');
  assert.equal(dom.byId('fPay').value, '', 'previous account draft must be cleared');
  assert.equal(dom.byId('fGo').disabled, false, 'new account ticket button must be usable');
  assert.equal(dom.byId('fStatus').className, 'status err');
  assert.match(dom.byId('fStatus').textContent, /account changed/i);
  const onePctBtn = dom.root.querySelectorAll('.t-slip-row button').find((b) => b.textContent === '1%');
  assert.equal(onePctBtn.getAttribute('aria-pressed'), 'true', 'reconnect as another account restores 1% default cap');
});

test('account replacement before dispatch cancels placeOrder and replacement clears old status, draft, and slippage', async () => {
  const h = makeHarness();
  const { dom, ticket } = h;

  const noCapBtn = dom.root.querySelectorAll('.t-slip-row button').find((b) => b.textContent === 'No cap');
  noCapBtn.click();
  dom.byId('fPay').value = '10';
  dom.byId('fPay').dispatchEvent('input');

  const supportsGate = deferred();
  h.setSupports(() => supportsGate.promise);

  const p = ticket.submit();
  await Promise.resolve();
  await Promise.resolve();

  // Switch to a different account before supports() resolves.
  h.setAccount({ address: 'tex1differentaccount99999999999999999' });
  ticket.syncWalletState();
  supportsGate.resolve(true);
  await p;

  assert.equal(h.placeOrderCalls.length, 0, 'account replacement before dispatch must never send placeOrder');
  assert.equal(dom.byId('fPay').value, '', 'account replacement clears prior account draft');
  assert.equal(dom.byId('fStatus').textContent, '', 'account replacement clears prior account status');
  assert.equal(ticket.busy, false);
  const onePctBtn = dom.root.querySelectorAll('.t-slip-row button').find((b) => b.textContent === '1%');
  assert.equal(onePctBtn.getAttribute('aria-pressed'), 'true', 'account replacement via syncWalletState resets slippage cap');
});

test('order book failure during pre-dispatch awaits blocks placeOrder (fail-closed)', async () => {
  const h = makeHarness();
  const { dom, ticket } = h;

  dom.byId('fPay').value = '10';
  dom.byId('fPay').dispatchEvent('input');

  const supportsGate = deferred();
  h.setSupports(() => supportsGate.promise);

  const p = ticket.submit();
  await Promise.resolve();
  await Promise.resolve();

  // Book becomes unavailable while supports() is pending.
  h.setBookState({ bookLoaded: false, bookError: 'HTTP 503' });
  supportsGate.resolve(true);
  await p;

  assert.equal(h.placeOrderCalls.length, 0, 'stale book must not be dispatched after book error');
  assert.equal(dom.byId('fStatus').className, 'status err');
  assert.match(dom.byId('fStatus').textContent, /unavailable|Order book/i);
  assert.equal(dom.byId('fPay').value, '10');
});

test('losing an explicitly selected wallet capability clears draft and warns even before amount is entered', () => {
  const h = makeHarness({ features: ['order-post-only', 'order-no-rest', 'order-auction'] });
  const { dom, ticket } = h;

  // Limit order with Post-Only checked and custom price set, before entering an amount.
  dom.byId('type-limit').click();
  dom.byId('fPrice').value = '0.25';
  dom.byId('optPostOnly').checked = true;

  // Wallet loses order-post-only capability.
  h.setWalletState({
    held: { [TSEQ]: String(500n * 100_000_000n), [USDX]: String(500n * 100_000_000n) },
    spendable: { [TSEQ]: String(500n * 100_000_000n), [USDX]: String(500n * 100_000_000n) },
    features: new Set(['order-no-rest']),
  });
  ticket.syncWalletState();

  assert.equal(dom.byId('fPay').value, '', 'draft must be cleared rather than silently dropping post-only');
  assert.equal(dom.byId('fStatus').className, 'status err');
  assert.match(dom.byId('fStatus').textContent, /no longer available/i);
});

test('completely unfilled wallet response (with or without failed details) is shown as refused and preserves draft amounts', async () => {
  const h = makeHarness();
  const { dom, ticket } = h;

  dom.byId('fPay').value = '15';
  dom.byId('fPay').dispatchEvent('input');
  h.setPlaceOrder(async () => ({ trade: null, filled: 0, under_way: 0, order: null, failed: ['o1'], order_error: null }));

  await ticket.submit();
  assert.equal(dom.byId('fStatus').className, 'status err');
  assert.equal(ticket.status.now().kind, 'refused');
  assert.match(dom.byId('fStatus').textContent, /taken by someone else first/);
  assert.equal(dom.byId('fPay').value, '15', 'unfilled response keeps typed amount for retry');

  // Empty zero-fill response with no failed list must ALSO not be classified as success.
  h.setPlaceOrder(async () => ({ trade: null, filled: 0, under_way: 0, order: null, failed: [], order_error: null }));
  await ticket.submit();
  assert.equal(dom.byId('fStatus').className, 'status err');
  assert.equal(ticket.status.now().kind, 'refused');
  assert.match(dom.byId('fStatus').textContent, /Nothing was filled or placed/);
  assert.equal(dom.byId('fPay').value, '15');
});

test('limit options lock during submission and unlock afterward, and pair switch resets slippage cap', async () => {
  const h = makeHarness({ features: ['order-post-only', 'order-no-rest', 'order-min-fill', 'order-take-back-after'] });
  const { dom, ticket } = h;

  // Select "No cap" on first market, then switch pairs -> must reset to 1% cap.
  const noCapBtn = dom.root.querySelectorAll('.t-slip-row button').find((b) => b.textContent === 'No cap');
  noCapBtn.click();
  assert.equal(noCapBtn.getAttribute('aria-pressed'), 'true');

  h.setPairState({
    view: { base: 'BTC', quote: USDX },
    canon: { base: USDX, quote: 'BTC' },
    inv: true,
    book: makeBook({ bid: 50000, ask: 50100, size: 10n * 100_000_000n }),
  });
  const onePctBtn = dom.root.querySelectorAll('.t-slip-row button').find((b) => b.textContent === '1%');
  assert.equal(onePctBtn.getAttribute('aria-pressed'), 'true', 'pair switch must restore 1% default slippage cap');

  // Switch to limit and verify limit option controls lock while busy and unlock after settlement.
  dom.byId('type-limit').click();
  dom.byId('fPay').value = '100';
  dom.byId('fPay').dispatchEvent('input');
  const gate = deferred();
  h.setPlaceOrder(() => gate.promise);

  const p = ticket.submit();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(dom.byId('optPostOnly').disabled, true);
  assert.equal(dom.byId('optNoRest').disabled, true);
  assert.equal(dom.byId('optTakeBack').disabled, true);
  assert.equal(dom.byId('optMinFill').readOnly, true);
  assert.equal(dom.byId('fGuardChk').disabled, true);

  gate.reject(new Error('No liquidity'));
  await p;
  assert.equal(dom.byId('optPostOnly').disabled, false);
  assert.equal(dom.byId('optNoRest').disabled, false);
  assert.equal(dom.byId('optTakeBack').disabled, false);
  assert.equal(dom.byId('optMinFill').readOnly, false);
  assert.equal(dom.byId('fGuardChk').disabled, false);
});

test('switching markets clears status and prevents a late order from leaking onto the new market', async () => {
  const h = makeHarness();
  const { dom, ticket } = h;

  dom.byId('fPay').value = '10';
  dom.byId('fPay').dispatchEvent('input');

  const firstOrder = deferred();
  h.setPlaceOrder(() => firstOrder.promise);
  const firstDone = ticket.submit();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(dom.byId('fStatus').textContent, 'Waiting for your approval in the wallet…');

  // User switches from tSEQ/USDX to BTC/USDX while first order is still in flight.
  h.setPairState({
    view: { base: 'BTC', quote: USDX },
    canon: { base: USDX, quote: 'BTC' },
    inv: true,
    book: makeBook({ bid: 50000, ask: 50100, size: 10n * 100_000_000n }),
  });

  assert.equal(ticket.busy, false, 'new market ticket must not be stuck busy');
  assert.equal(dom.byId('fStatus').textContent, '', 'old market status must not leak');
  dom.byId('fPay').value = '250';
  dom.byId('fPay').dispatchEvent('input');

  // Start a new order on BTC/USDX while the old tSEQ/USDX order is still pending.
  const secondOrder = deferred();
  h.setPlaceOrder(() => secondOrder.promise);
  const secondDone = ticket.submit();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(ticket.busy, true);

  // Old tSEQ/USDX order now resolves late (success path must ALSO not leak onto BTC/USDX!).
  firstOrder.resolve({ trade: 't-old', filled: 1, failed: [], order: null });
  await firstDone;

  // Must NOT overwrite BTC/USDX's pending status, busy lock, or typed input!
  assert.equal(ticket.busy, true, 'late settlement from old market must not release new market busy lock');
  assert.equal(dom.byId('fStatus').textContent, 'Waiting for your approval in the wallet…');
  assert.equal(dom.byId('fPay').value, '250');

  // Now BTC/USDX order succeeds.
  secondOrder.resolve({ trade: 't-btc', filled: 1, failed: [], order: null });
  await secondDone;
  assert.equal(ticket.busy, false);
  assert.match(dom.byId('fStatus').textContent, /Traded with 1 order/);
});

test('background feature redraw while typing preserves draft inputs, limit options, and focus', () => {
  const h = makeHarness({ features: ['order-post-only', 'order-no-rest'] });
  const { dom, ticket } = h;

  dom.byId('type-limit').click();
  dom.byId('fPrice').value = '0.215';
  dom.byId('fPay').value = '42.5';
  dom.byId('fPay').focus();
  dom.byId('fPay').setSelectionRange(2, 4);
  dom.byId('optPostOnly').checked = true;

  // Background feature update arrives while user is composing the order.
  h.setWalletState({
    held: { [TSEQ]: String(500n * 100_000_000n), [USDX]: String(500n * 100_000_000n) },
    spendable: { [TSEQ]: String(500n * 100_000_000n), [USDX]: String(500n * 100_000_000n) },
    features: new Set(['order-post-only', 'order-no-rest', 'order-auction']),
  });
  ticket.syncWalletState();

  assert.equal(dom.byId('fPrice').value, '0.215');
  assert.equal(dom.byId('fPay').value, '42.5');
  assert.equal(dom.byId('optPostOnly').checked, true);
  assert.equal(dom.doc.activeElement && dom.doc.activeElement.id, 'fPay');
  assert.equal(dom.doc.activeElement.selectionStart, 2);
  assert.equal(dom.doc.activeElement.selectionEnd, 4);
});

test('unmounting while an order is in flight settles cleanly without DOM errors or polluting a remounted ticket', async () => {
  const h = makeHarness();
  const { dom, ticket } = h;

  dom.byId('fPay').value = '10';
  dom.byId('fPay').dispatchEvent('input');
  const pendingOrder = deferred();
  h.setPlaceOrder(() => pendingOrder.promise);

  const done = ticket.submit();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();

  // Unmount old ticket, then mount a fresh status node with the same DOM id.
  h.setAlive(false);
  dom.root.textContent = '';
  const freshStatus = dom.createEl('div', 'status', '');
  freshStatus.id = 'fStatus';
  dom.root.appendChild(freshStatus);

  pendingOrder.resolve({ trade: 't-unmounted', filled: 1, failed: [], order: null });
  await done;
  assert.equal(ticket.busy, false);
  assert.equal(freshStatus.textContent, '', 'unmounted ticket must never write into a remounted #fStatus');
});

test('failed capability read returns null from tryFeatures while features() stays backwards-compatible', async () => {
  const storeMap = new Map();
  globalThis.localStorage = { getItem: (k) => storeMap.get(k) ?? null, setItem: (k, v) => storeMap.set(k, String(v)), removeItem: (k) => storeMap.delete(k) };
  globalThis.location = { search: '', origin: 'https://example.test', pathname: '/dex/' };
  let failCaps = false;
  globalThis.window = {
    addEventListener: () => {},
    sequentia: {
      isSequentia: true,
      request: async ({ method }) => {
        if (method === 'getCapabilities') {
          if (failCaps) throw new Error('wallet busy');
          return { provider: 'sequentia-wallet-extension', methods: ['getAccounts', 'getBalances', 'getOrders', 'getWalletMode', 'placeOrder'], features: ['order-no-rest', 'order-post-only'] };
        }
        return {};
      },
      on: () => {},
    },
  };

  globalThis.SEQ_PROVIDER_SITE = { name: 'SeqDEX', choiceKey: 'seqdex.connector.test', offer: ['extension'] };
  const P = await import('../shared/provider.js?caps-test');
  delete globalThis.SEQ_PROVIDER_SITE;

  // Initial failing read returns null from tryFeatures() and empty Set from features().
  failCaps = true;
  assert.equal(await P.tryFeatures(), null);
  assert.deepEqual([...await P.features()], []);

  // Once capabilities succeed, tryFeatures() returns the feature set.
  failCaps = false;
  const f1 = await P.tryFeatures();
  assert.deepEqual([...f1].sort(), ['order-no-rest', 'order-post-only']);
});

test('order ticket market preview ignores untakeable resting leaf orders in user mode and quotes them in developer mode', async () => {
  const { mergeBook, bookIncludesResting } = await import('../shared/market-book.js');
  const ONE = 10n ** 8n;
  const textOf = (el) => [el.textContent, ...el._walk().map((n) => n.textContent)].filter(Boolean).join(' ');
  // Resting leaf ask at 0.19 USDX/tSEQ, covenant ask at 0.20 USDX/tSEQ (matching ref price 0.2).
  const restingAsk = {
    offer_id: 'rl-1', offer_asset: TSEQ, want_asset: USDX, offer_amount: String(100n * ONE), _active: String(100n * ONE), expires_at_unix: '0',
    resting_leaf: { rate_num: '19', rate_den: '100', value: String(100n * ONE), coin: 'ab'.repeat(32) },
  };
  const covAsk = {
    offer_id: 'cov-1', offer_asset: TSEQ, want_asset: USDX, offer_amount: String(100n * ONE), expires_at_unix: '0',
    covenant: { rate_num: '20', rate_den: '100', covenant_txid: 'cd'.repeat(32), covenant_vout: 0 },
  };
  const opts = { base: TSEQ, quote: USDX, basePrec: 8, quotePrec: 8 };

  // 1) Resting-only book in user mode -> ticket shows "No sellers right now" and disables submit.
  const h = makeHarness({
    book: mergeBook([restingAsk], {
      ...opts,
      resting: bookIncludesResting({ dev: false, connected: true, features: new Set(['resting-orders', 'order-no-rest']) }),
    }),
    features: ['resting-orders', 'order-no-rest'],
  });
  const { dom, ticket } = h;
  assert.match(textOf(dom.byId('fEstimate')), /No sellers right now/);
  assert.equal(dom.byId('fGo').disabled, true);

  // 2) Mixed book (resting ask at 0.19 + covenant ask at 0.20) in user mode -> quotes covenant price 0.20 (2 USDX -> 10 tSEQ).
  h.setBookState({
    book: mergeBook([restingAsk, covAsk], {
      ...opts,
      resting: bookIncludesResting({ dev: false, connected: true, features: new Set(['resting-orders', 'order-no-rest']) }),
    }),
  });
  ticket.onBookUpdate();
  dom.byId('fPay').value = '2';
  dom.byId('fPay').dispatchEvent('input');
  assert.equal(dom.byId('fReceive').value, '10');
  assert.match(textOf(dom.byId('fEstimate')), /0\.2 USDX/);
  assert.equal(dom.byId('fGo').disabled, false);

  // 3) Switching to developer view includes the resting ask at 0.19 (1.9 USDX -> 10 tSEQ).
  h.setBookState({
    book: mergeBook([restingAsk, covAsk], {
      ...opts,
      resting: bookIncludesResting({ dev: true, connected: true, features: new Set(['resting-orders', 'order-no-rest']) }),
    }),
  });
  ticket.onBookUpdate();
  dom.byId('fPay').value = '1.9';
  dom.byId('fPay').dispatchEvent('input');
  assert.equal(dom.byId('fReceive').value, '10');
  assert.match(textOf(dom.byId('fEstimate')), /0\.19 USDX/);
  assert.equal(dom.byId('fGo').disabled, false);
});

test('revoking market-resting-leaves during market submit revalidates the book and blocks submitting against untakeable resting orders', async () => {
  const { mergeBook, bookIncludesResting } = await import('../shared/market-book.js');
  const ONE = 10n ** 8n;
  const restingAsk = {
    offer_id: 'rl-only', offer_asset: TSEQ, want_asset: USDX, offer_amount: String(100n * ONE), _active: String(100n * ONE), expires_at_unix: '0',
    resting_leaf: { rate_num: '20', rate_den: '100', value: String(100n * ONE), coin: 'ef'.repeat(32) },
  };
  const opts = { base: TSEQ, quote: USDX, basePrec: 8, quotePrec: 8 };
  const h = makeHarness({
    book: mergeBook([restingAsk], { ...opts, resting: true }),
    features: ['market-resting-leaves', 'order-no-rest'],
  });
  const { dom, ticket } = h;
  h.setSyncBookFeatures((liveFeatures) => {
    h.setBookState({
      book: mergeBook([restingAsk], {
        ...opts,
        resting: bookIncludesResting({ dev: false, connected: true, features: liveFeatures }),
      }),
    });
  });

  // Preview initially sees resting ask because wallet advertised market-resting-leaves.
  dom.byId('fPay').value = '2';
  dom.byId('fPay').dispatchEvent('input');
  assert.equal(dom.byId('fReceive').value, '10');
  assert.equal(dom.byId('fGo').disabled, false);

  // Wallet revokes market-resting-leaves before submit dispatches.
  h.setTryFeatures(async () => new Set(['order-no-rest']));
  await ticket.submit();
  assert.equal(h.placeOrderCalls.length, 0, 'placeOrder must not fire after resting-leaf capability is revoked');
  assert.match(dom.byId('fStatus').textContent, /No liquidity/);
});

test('revoking market-resting-leaves when a worse covenant ask remains aborts submit instead of silently repricing', async () => {
  const { mergeBook, bookIncludesResting } = await import('../shared/market-book.js');
  const ONE = 10n ** 8n;
  const restingAsk = {
    offer_id: 'rl-best', offer_asset: TSEQ, want_asset: USDX, offer_amount: String(100n * ONE), _active: String(100n * ONE), expires_at_unix: '0',
    resting_leaf: { rate_num: '19', rate_den: '100', value: String(100n * ONE), coin: 'ef'.repeat(32) },
  };
  const covAsk = {
    offer_id: 'cov-worse', offer_asset: TSEQ, want_asset: USDX, offer_amount: String(100n * ONE), expires_at_unix: '0',
    covenant: { rate_num: '20', rate_den: '100', covenant_txid: 'ab'.repeat(32), covenant_vout: 0 },
  };
  const opts = { base: TSEQ, quote: USDX, basePrec: 8, quotePrec: 8 };
  const h = makeHarness({
    book: mergeBook([restingAsk, covAsk], { ...opts, resting: true }),
    features: ['market-resting-leaves', 'order-no-rest'],
  });
  const { dom, ticket } = h;
  let lastElig = true;
  h.setBeginFeatureRead(() => ({ elig: lastElig }));
  h.setSyncBookFeatures((liveFeatures, token) => {
    const nextElig = bookIncludesResting({ dev: false, connected: true, features: liveFeatures });
    lastElig = nextElig;
    h.setBookState({ book: mergeBook([restingAsk, covAsk], { ...opts, resting: nextElig }) });
    return token.elig !== nextElig;
  });

  // Preview initially quotes resting ask at 0.19 (1.9 USDX -> 10 tSEQ).
  dom.byId('fPay').value = '1.9';
  dom.byId('fPay').dispatchEvent('input');
  assert.equal(dom.byId('fReceive').value, '10');

  // Wallet revokes market-resting-leaves before dispatch: must NOT silently reprice to 0.20!
  h.setTryFeatures(async () => new Set(['order-no-rest']));
  await ticket.submit();
  assert.equal(h.placeOrderCalls.length, 0, 'must not silently submit at a worse covenant price');
  assert.match(dom.byId('fStatus').textContent, /Order book eligibility changed/);
  // Preview refreshes to the covenant ask (1.9 USDX at 0.20 -> 9.5 tSEQ).
  assert.equal(dom.byId('fReceive').value, '9.5');
});
