// The diagnostics of the developer rooms (rooms.html), drawn only while the wallet says it is in
// developer mode: what the light verifier makes of one funded offer (shared/seqdex1-diagnostics.js), and
// what the live relay says of the perpetuals (shared/perp-relay.js). It asks the wallet for nothing but
// its mode and moves nothing.
import { el } from '../shared/app.js';
import { assetMeta, fmtAtoms, sanitizeText } from '../shared/meta.js';
import { onEndpointsChange } from '../shared/endpoints.js';
import { MARKETS, marketById } from '../shared/perp-catalog.js';
import { formatFixed } from '../shared/perp-math.js';
import { checkCross, fetchLocks, fetchMakers, fetchQuotes, notServed } from '../shared/perp-relay.js';
import { countRows, diagnose } from '../shared/seqdex1-diagnostics.js';

const STATES = { pass: 'passed', fail: 'failed', skip: 'not run' };
const SHOWN = 20;                        // entries listed of each kind; the count says how many there are
const when = (seconds) => { const d = new Date(seconds * 1000); return Number.isNaN(d.getTime()) ? 'a far date' : d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC'; };
const why = (e) => (notServed(e) ? 'Not served by this relay.' : 'Unavailable right now.');
const short = (hex) => hex.slice(0, 16) + '…';

function field(id, text, control, placeholder) {
  const f = el('label', 'field'), i = el(control);
  f.htmlFor = i.id = id;
  if (placeholder) i.placeholder = placeholder;
  if (control !== 'select') { i.autocomplete = 'off'; i.spellcheck = false; }
  f.append(el('span', 'sub', text), i);
  return [f, i];
}
function button(id, text, onclick) {
  const b = el('button', 'btn', text);
  b.type = 'button'; b.id = id; b.onclick = onclick;
  return b;
}
function line(box, label, value) {
  const r = el('div', 'wrow');
  r.append(el('span', 'sub', label), el('span', 'amt mono', value));
  box.appendChild(r);
}
function panel(id, title) {
  const p = el('section', 'panel room-panel');
  p.id = id;
  p.appendChild(el('h2', null, title));
  return p;
}
const box = (id) => { const b = el('div'); b.id = id; return b; };
function statusBox(id) {
  const s = el('div', 'status');
  s.id = id; s.setAttribute('role', 'status'); s.setAttribute('aria-live', 'polite');
  return { node: s, say(text, cls = '') { s.className = 'status' + (cls && ' ' + cls); s.textContent = text; } };
}

function verifyPanel() {
  const p = panel('diagVerify', 'Verify a funded offer');
  p.appendChild(el('p', 'sub', 'Checks a funding transaction and the SEQDEX1 disclosure in it, in this browser, against your own endpoints.'));
  const [what, input] = field('diagInput', 'Funding transaction id, or a disclosure in hex', 'input');
  const [drip, dripInput] = field('diagDrip', 'Drip script in hex (optional)', 'input');
  const status = statusBox('diagStatus'), rows = box('diagRows');
  let asked = 0;
  const run = async () => {
    const mine = ++asked;
    rows.textContent = '';
    status.say('Checking…');
    let all;
    try { all = await diagnose(input.value, { dripScript: dripInput.value }); } catch (e) {
      if (mine === asked) status.say(e.message, 'err');
      return;
    }
    if (mine !== asked) return;
    for (const r of all) {
      const d = el('div', 'take diag-' + r.state), head = el('div', 'diag-head');
      d.dataset.check = r.key;
      head.append(el('b', null, r.label), el('span', 'pill', STATES[r.state]));
      d.append(head, el('div', 'sub2', (r.code ? r.code + ': ' : '') + r.detail));
      rows.appendChild(d);
    }
    const n = countRows(all);
    status.say(`${n.pass} passed, ${n.fail} failed, ${n.skip} not run.`, n.fail ? 'err' : '');
  };
  for (const i of [input, dripInput]) i.onkeydown = (e) => { if (e.key === 'Enter') run(); };
  p.append(what, drip, button('diagRun', 'Verify', run), status.node, rows);
  return p;
}

function relayPanel(readMode) {
  const p = panel('diagRelay', 'Perpetuals relay');
  const makers = box('diagMakers'), quotes = box('diagQuotes'), locks = box('diagLocks');
  const [pick, market] = field('diagMarket', 'Market', 'select');
  for (const m of MARKETS) { const o = el('option', null, m.symbol); o.value = String(m.id); market.appendChild(o); }
  const reads = new Map();
  // Draws a list, or why there is none. A read that a later one overtook draws nothing.
  async function fill(into, title, read, draw) {
    const mine = (reads.get(into) || 0) + 1;
    reads.set(into, mine);
    let all = null, error = null;
    try { all = await read(); } catch (e) { error = e; }
    if (reads.get(into) !== mine) return;
    into.replaceChildren(el('h3', null, title + (all ? ` (${all.length})` : '')));
    if (error) into.appendChild(el('p', 'sub', why(error)));
    else if (!all.length) into.appendChild(el('p', 'sub', 'None right now.'));
    for (const x of (all || []).slice(0, SHOWN)) draw(into, x);
  }
  const readQuotes = () => {
    const m = marketById(Number(market.value));
    return fill(quotes, 'Quotes', () => fetchQuotes(m.id), (b, q) => {
      const price = q.pricedIn === 'BTC' ? `${q.price} sats` : `$${formatFixed(q.price, 8)}`;
      line(b, `${q.side === 'bid' ? 'Buys' : 'Sells'} ${formatFixed(q.size, m.decimals)} ${m.base}`, `${price} · until ${when(q.expiresAt)} · ${short(q.maker)}`);
    });
  };
  const readAll = () => {
    fill(makers, 'Makers', fetchMakers, (b, m) => {
      // Anyone can register a ticker: only a verified one names an asset, with whose it is.
      const a = assetMeta(m.settleAsset);
      const reserve = a.verified ? `${fmtAtoms(m.reserve, a.precision)} ${a.ticker} · ${a.domain || short(m.settleAsset)}` : `${m.reserve} atoms of ${short(m.settleAsset)}`;
      line(b, `Reserve ${reserve}`, `${m.feeBps} bps · takes ${m.collateral.join(', ')} · until ${when(m.expiresAt)} · ${short(m.maker)}`);
    });
    readQuotes();
    fill(locks, 'Bitcoin locks', fetchLocks, (b, l) => line(b, `Until Bitcoin block ${l.deadline}`, `${l.txid}:${l.vout}`));
  };
  market.onchange = readQuotes;
  const [crossing, text] = field('diagCross', 'Check a crossing (JSON)', 'textarea', '{"terms": …, "adaptor_a": …, "adaptor_b": …}');
  const status = statusBox('diagCrossStatus');
  const send = button('diagCrossRun', 'Check', async () => {
    send.disabled = true;
    status.say('Asking the relay…');
    try {
      // The mode may have changed with nothing heard of it: then the panels go, and nothing is sent.
      if (await readMode() !== 'developer' || !send.isConnected) { status.say('The wallet changed its mode. Nothing was sent.'); return; }
      const r = await checkCross(text.value);
      status.say(`The two sides fit (${r.state}). They sign ${r.digestA} and ${r.digestB}.`, 'ok');
    } catch (e) { status.say(sanitizeText(e.message, 240) || 'The relay did not answer.', 'err'); } finally { send.disabled = false; }
  });
  p.append(el('p', 'sub', 'What the relay serves now. Its entries are signed by their makers; the relay checks those signatures and this page does not.'),
    button('diagRefresh', 'Refresh', readAll), makers, pick, quotes, locks, crossing, send, status.node);
  return { node: p, read: readAll };
}

let shown = null;                        // { node, read }, while the panels are on the page
// `readMode` asks the wallet again which mode it is in.
export function diagnosticsPanel(mode, after, readMode) {
  if (mode !== 'developer') { if (shown) shown.node.remove(); shown = null; return; }
  if (shown) return;
  const relay = relayPanel(readMode), node = el('div', 'diag');
  node.id = 'diagnostics';
  node.append(verifyPanel(), relay.node);
  after.after(node);
  shown = { node, read: relay.read };
  relay.read();
}
onEndpointsChange(() => { if (shown) shown.read(); });
