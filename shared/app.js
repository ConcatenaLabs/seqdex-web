// Shared page chrome: ecosystem topbar, sub-nav, 1-click Connect Wallet modal, and footer.
import * as P from './provider.js';
import { loadMeta, NET } from './meta.js';
import { CHART_NOTICE } from './chart.js';

export const $ = (id) => document.getElementById(id);
const LOCAL_HELP = 'https://github.com/ConcatenaLabs/sequentia-connect#readme';

export const el = (t, c, txt) => {
  const e = document.createElement(t);
  if (c) e.className = c;
  if (txt != null) e.textContent = txt;
  return e;
};

// Pure smart connector ranking: leads with detected extension or Web Wallet + Ambra Mobile,
// folds desktop-only / secondary connectors under "More", and hides desktop-only options on mobile.
export function rankConnectors({ connectors, isMobile = false, extensionPresent = false, webwalletOpen = false, phonePaired = false }) {
  const byId = new Map((connectors || []).map((c) => [c.id, c]));
  const primary = [];
  const more = [];

  if (!isMobile && extensionPresent && byId.has('extension')) {
    primary.push({ connector: byId.get('extension'), badge: 'Detected', sub: 'Browser extension · Instant', recommended: true });
  }
  if (byId.has('webwallet')) {
    primary.push({
      connector: byId.get('webwallet'),
      label: webwalletOpen ? 'Sequentia Web Wallet' : 'Open Web Wallet & Connect',
      badge: webwalletOpen ? 'Ready' : 'Recommended',
      sub: webwalletOpen ? 'Open tab detected · 1-click connect' : 'No install needed · Opens in a new tab',
      recommended: !extensionPresent,
    });
  }
  if (byId.has('phone')) {
    primary.push({
      connector: byId.get('phone'),
      label: 'Ambra Mobile',
      badge: phonePaired ? 'Paired' : (isMobile ? 'App' : 'Scan QR'),
      sub: phonePaired ? 'Connected over encrypted relay' : (isMobile ? 'Approve in Ambra on this phone' : 'Scan QR code with Ambra Mobile'),
      recommended: false,
    });
  }
  if (!isMobile) {
    if (!extensionPresent && byId.has('extension')) {
      more.push({ connector: byId.get('extension'), label: 'Ambra Browser', badge: 'Install', sub: 'Chromium browser extension' });
    }
    if (byId.has('local')) {
      more.push({ connector: byId.get('local'), label: 'Sequentia Core', badge: 'Check', sub: 'Local daemon via sequentia-connect (127.0.0.1)' });
    }
  }
  return { primary, more };
}

// Every view's pages: the markets (index.html, and a pair's market.html) and the portfolio.
const MAIN = [
  ['index.html', 'Markets', 'market', ['market.html']],
  ['portfolio.html', 'Portfolio', 'market', []],
];
// Developer-view rooms (shown only in developer mode).
const PAGES = [
  ['rooms.html', 'Rooms', 'chain'],
  ['lndex.html', 'LNDEX', 'ln'],
  ['onchain.html', 'On-chain DEX', 'chain'],
  ['confidential.html', 'Confidential DEX', 'conf'],
  ['channels.html', 'Channels', 'ln'],
];

const VIEW_KEY = 'seqdex.view';
function viewOverride() {
  let v = null;
  try {
    const q = new URLSearchParams(location.search).get('view');
    if (q === 'developer' || q === 'default') localStorage.setItem(VIEW_KEY, q);
    else if (q === 'wallet') localStorage.removeItem(VIEW_KEY);
    v = localStorage.getItem(VIEW_KEY);
  } catch { /* no storage */ }
  return v === 'developer' || v === 'default' ? v : null;
}
export function developerView(mode) {
  const o = viewOverride();
  return o ? o === 'developer' : mode === 'developer';
}

// Canonical ecosystem topbar (keeps /dex/ off public navbars; omits Faucet on mainnet).
export function ecosystemNavFor(net = NET) {
  const items = [
    ['/wallet/', 'Wallet', 'sequentia-web-wallet'],
    ['/pools/', 'Pools', null],
    [net.explorerUrl || '/explorer/', 'Explorer', null],
  ];
  if (net.faucetUrl) items.push([net.faucetUrl, 'Faucet', null]);
  return items;
}

function buildEcosystemTopbar() {
  const header = el('header', 'seq-topbar');
  const inner = el('div', 'seq-topbar-in');

  const brand = el('a', 'seq-topbar-brand');
  brand.href = '/';
  const logo = document.createElement('img');
  logo.src = '/explorer/img/icons/SequentiaTestnet-menu-logo.svg';
  logo.onerror = () => { logo.onerror = null; logo.src = 'shared/sequentia-mark.svg'; };
  logo.alt = '';
  logo.width = 32;
  logo.height = 32;
  brand.appendChild(logo);
  brand.appendChild(el('span', null, 'Sequentia'));
  inner.appendChild(brand);

  const ecoNav = el('nav', 'seq-topbar-nav');
  ecoNav.setAttribute('aria-label', 'Sequentia ecosystem');
  for (const [href, label, target] of ecosystemNavFor(NET)) {
    const a = el('a', 'seq-topbar-link', label);
    a.href = href;
    if (target) a.target = target;
    ecoNav.appendChild(a);
  }
  inner.appendChild(ecoNav);

  const right = el('div', 'seq-topbar-right');
  inner.appendChild(right);

  header.appendChild(inner);
  return { header, right };
}

// Builds a QR code as pure SVG DOM elements (zero innerHTML).
function buildQrSvg(qr) {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const count = qr.getModuleCount();
  const margin = 2;
  const size = count + margin * 2;
  const svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${size} ${size}`);
  svg.setAttribute('width', '220');
  svg.setAttribute('height', '220');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'Wallet pairing QR code');
  const bg = document.createElementNS(SVG_NS, 'rect');
  bg.setAttribute('width', String(size));
  bg.setAttribute('height', String(size));
  bg.setAttribute('fill', '#ffffff');
  svg.appendChild(bg);
  let d = '';
  for (let r = 0; r < count; r++) {
    for (let c = 0; c < count; c++) {
      if (qr.isDark(r, c)) d += `M${c + margin},${r + margin}h1v1h-1z`;
    }
  }
  const path = document.createElementNS(SVG_NS, 'path');
  path.setAttribute('d', d);
  path.setAttribute('fill', '#0b0c0f');
  svg.appendChild(path);
  return svg;
}

function isMobileDevice() {
  if (typeof window === 'undefined') return false;
  return (window.matchMedia && window.matchMedia('(max-width: 768px)').matches)
    || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
}

let openModalFn = null;
export function openConnectModal() {
  if (openModalFn) openModalFn();
}

export async function initChrome(active) {
  const bar = document.querySelector('.topbar');
  const here = location.pathname.split('/').pop() || 'index.html';

  let ecoRight = document.querySelector('.seq-topbar-right');
  if (!document.querySelector('.seq-topbar')) {
    const built = buildEcosystemTopbar();
    document.body.prepend(built.header);
    ecoRight = built.right;
  }

  const nav = el('nav', 'nav');
  nav.id = 'devNav';
  for (const [href, label, s] of MAIN) {
    const a = el('a', null, label);
    a.href = href; a.dataset.s = s; a.dataset.main = href;
    nav.appendChild(a);
  }
  const links = [];
  for (const [href, label, s] of PAGES) {
    const a = el('a', null, label);
    a.href = href; a.dataset.s = s;
    if (href === here || href === active) a.classList.add('on');
    links.push(a);
  }
  const devLink = el('a', null, 'Leaves');
  devLink.href = 'leaves.html'; devLink.dataset.s = 'leaf'; devLink.id = 'navLeaves';
  if (here === 'leaves.html' || active === 'leaves.html') devLink.classList.add('on');
  const poolLink = el('a', null, 'Pools');
  poolLink.href = 'pools.html'; poolLink.dataset.s = 'chain'; poolLink.id = 'navPools';
  if (here === 'pools.html' || active === 'pools.html') poolLink.classList.add('on');
  bar.appendChild(nav);
  markNav(active || here);

  const showDev = (mode) => {
    const dev = developerView(mode);
    if (dev) { for (const a of links) if (!a.isConnected) nav.appendChild(a); }
    else for (const a of links) a.remove();
    if (mode === 'developer') {
      if (!devLink.isConnected) nav.appendChild(devLink);
      if (!poolLink.isConnected) nav.appendChild(poolLink);
    } else { devLink.remove(); poolLink.remove(); }
  };
  showDev(null);

  const connectHost = ecoRight || bar;
  const btn = el('button', 'connect-btn');
  btn.id = 'btnConnect';
  btn.type = 'button';
  connectHost.appendChild(btn);
  renderConnect(btn, null);

  // ---- 1-click Connect Wallet Modal ----
  let modal = null;
  let cancelPending = null;
  let previouslyFocused = null;

  function closeModal() {
    if (cancelPending) { cancelPending(); cancelPending = null; }
    if (modal) { modal.remove(); modal = null; }
    document.removeEventListener('keydown', onEsc);
    if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
      try { previouslyFocused.focus(); } catch {}
    }
    previouslyFocused = null;
  }
  function onEsc(e) { if (e.key === 'Escape') closeModal(); }

  async function showConnectModal({ switchMode = false } = {}) {
    const restoreTarget = modal ? previouslyFocused : document.activeElement;
    if (cancelPending) { cancelPending(); cancelPending = null; }
    if (modal) { modal.remove(); modal = null; }
    document.removeEventListener('keydown', onEsc);
    previouslyFocused = restoreTarget;
    const backdrop = el('div', 'cm-backdrop');
    backdrop.id = 'connectModal';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');
    backdrop.setAttribute('aria-label', 'Connect Wallet');
    const dialog = el('div', 'cm-dialog');
    dialog.tabIndex = -1;
    const head = el('div', 'cm-head');
    const title = el('h2', null, P.account() && !switchMode ? 'Connected Wallet' : 'Connect Wallet');
    const closeBtn = el('button', 'cm-close', '✕');
    closeBtn.type = 'button';
    closeBtn.setAttribute('aria-label', 'Close');
    closeBtn.onclick = closeModal;
    head.appendChild(title);
    head.appendChild(closeBtn);
    dialog.appendChild(head);

    const body = el('div', 'cm-body');
    dialog.appendChild(body);
    const errLine = el('div', 'cm-err');
    errLine.hidden = true;
    dialog.appendChild(errLine);
    backdrop.appendChild(dialog);
    backdrop.addEventListener('click', (e) => { if (e.target === backdrop) closeModal(); });
    document.body.appendChild(backdrop);
    document.addEventListener('keydown', onEsc);
    modal = backdrop;
    // Move initial keyboard focus into the dialog
    const focusFirst = () => {
      const target = dialog.querySelector('button.cm-opt, button.cm-primary, button:not(.cm-close)') || closeBtn;
      try { target.focus(); } catch {}
    };
    setTimeout(focusFirst, 0);

    const showErr = (msg) => { errLine.textContent = msg || ''; errLine.hidden = !msg; };

    const acc = P.account();
    if (acc && !switchMode) {
      const card = el('div', 'cm-acct');
      card.appendChild(el('span', 'cm-acct-lbl', P.activeConnector().label));
      const addrRow = el('div', 'cm-acct-addr');
      addrRow.appendChild(el('code', 'mono', acc.address));
      const copyBtn = el('button', 't-btn', 'Copy');
      copyBtn.type = 'button';
      copyBtn.onclick = async () => {
        try { await navigator.clipboard.writeText(acc.address); copyBtn.textContent = 'Copied'; setTimeout(() => { copyBtn.textContent = 'Copy'; }, 1500); } catch {}
      };
      addrRow.appendChild(copyBtn);
      card.appendChild(addrRow);
      body.appendChild(card);

      const actions = el('div', 'cm-actions');
      const sw = el('button', 't-btn', 'Switch wallet');
      sw.type = 'button';
      sw.onclick = () => showConnectModal({ switchMode: true });
      const disc = el('button', 't-btn cm-danger', 'Disconnect');
      disc.type = 'button'; disc.id = 'btnDisconnect';
      disc.onclick = () => { P.disconnect(); closeModal(); };
      actions.appendChild(sw);
      actions.appendChild(disc);
      body.appendChild(actions);
      return;
    }

    body.appendChild(el('p', 'cm-sub', 'Non-custodial. Every order and settlement is signed inside your wallet.'));

    const allConns = P.connectors();
    const extConn = P.connectorById('extension');
    const wwConn = P.connectorById('webwallet');
    const phoneConn = P.connectorById('phone');
    const extPresent = !!(extConn && extConn.present());
    const wwOpen = wwConn ? await wwConn.available().catch(() => false) : false;
    const phonePaired = !!(phoneConn && phoneConn.present());
    const isMob = isMobileDevice();

    const { primary, more } = rankConnectors({
      connectors: allConns,
      isMobile: isMob,
      extensionPresent: extPresent,
      webwalletOpen: wwOpen,
      phonePaired,
    });

    const list = el('div', 'cm-list');

    const connectWith = async (c) => {
      showErr('');
      try {
        if (P.activeConnector() !== c) await P.choose(c.id);
        await P.connect();
        closeModal();
      } catch (e) {
        showErr('Could not connect: ' + ((e && e.message) || String(e)));
      }
    };

    const startWebWalletFlow = (c, alreadyOpen) => {
      if (alreadyOpen) { connectWith(c); return; }
      c.open();
      body.textContent = '';
      showErr('');
      const waitBox = el('div', 'cm-wait');
      waitBox.appendChild(el('div', 'cm-spinner'));
      waitBox.appendChild(el('h3', null, 'Waiting for Web Wallet…'));
      waitBox.appendChild(el('p', 'cm-sub', 'Unlock or approve the connection in your Sequentia Web Wallet tab. This stays active until you connect or cancel.'));
      const btns = el('div', 'cm-actions');
      const sw = el('button', 't-btn cm-primary', 'Switch to tab ↗');
      sw.type = 'button';
      sw.onclick = () => c.open();
      const cancel = el('button', 't-btn', 'Cancel');
      cancel.type = 'button';
      btns.appendChild(sw);
      btns.appendChild(cancel);
      waitBox.appendChild(btns);
      body.appendChild(waitBox);

      let stopped = false;
      const stop = () => { stopped = true; };
      cancelPending = stop;
      cancel.onclick = () => { stop(); cancelPending = null; showConnectModal({ switchMode }); };

      (async () => {
        while (!stopped) {
          const ok = await c.available().catch(() => false);
          if (stopped) return;
          if (ok) {
            cancelPending = null;
            await connectWith(c);
            return;
          }
          await new Promise((r) => setTimeout(r, 1000));
        }
      })();
    };

    const startPhonePairFlow = async (c) => {
      body.textContent = '';
      showErr('');
      const box = el('div', 'cm-pair');
      box.appendChild(el('h3', null, 'Pair Ambra Mobile'));
      box.appendChild(el('p', 'cm-sub', 'Scan with Ambra Mobile (More → Sites → Connect), or open directly on this phone.'));
      const qrHost = el('div', 'pair-qr'); qrHost.id = 'pairQr';
      box.appendChild(qrHost);
      const link = el('a', 't-btn cm-primary pair-link', 'Open in Ambra Mobile ↗'); link.id = 'pairLink';
      box.appendChild(link);
      const st = el('p', 'cm-sub', 'Waiting for approval in Ambra Mobile…'); st.id = 'pairStatus';
      box.appendChild(st);
      const back = el('button', 't-btn', 'Back'); back.type = 'button';
      box.appendChild(back);
      body.appendChild(box);

      let cancelled = false;
      cancelPending = () => { cancelled = true; c.forget(); };
      back.onclick = () => { cancelled = true; cancelPending = null; c.forget(); showConnectModal({ switchMode }); };

      try {
        const { uri, paired } = await c.pair();
        if (cancelled) return;
        link.href = uri;
        backdrop.dataset.uri = uri;
        const { default: qrcode } = await import('./vendor/qrcode.mjs');
        const q = qrcode(0, 'L'); q.addData(uri); q.make();
        qrHost.textContent = '';
        qrHost.appendChild(buildQrSvg(q));
        await paired;
        if (cancelled) return;
        cancelPending = null;
        await connectWith(c);
      } catch (e) {
        if (!cancelled) showErr('Could not start pairing: ' + ((e && e.message) || String(e)));
      }
    };

    const makeOptionRow = (item) => {
      const c = item.connector;
      const row = el('button', 'cm-opt' + (item.recommended ? ' rec' : ''));
      row.type = 'button';
      row.dataset.connector = c.id;
      const left = el('div', 'cm-opt-l');
      const titleRow = el('div', 'cm-opt-t');
      titleRow.appendChild(el('b', null, item.label || c.label));
      if (item.badge) titleRow.appendChild(el('span', 'cm-badge' + (item.recommended ? ' rec' : ''), item.badge));
      left.appendChild(titleRow);
      if (item.sub) left.appendChild(el('span', 'cm-opt-s', item.sub));
      row.appendChild(left);

      if (c.id === 'phone' && phonePaired) {
        const forget = el('span', 'cm-forget', 'Forget');
        forget.setAttribute('role', 'button');
        forget.tabIndex = 0;
        forget.onclick = (e) => {
          e.stopPropagation();
          c.forget();
          showConnectModal({ switchMode });
        };
        row.appendChild(forget);
      } else {
        row.appendChild(el('span', 'cm-arrow', '→'));
      }

      row.onclick = async () => {
        showErr('');
        if (c.id === 'webwallet') {
          startWebWalletFlow(c, wwOpen);
        } else if (c.id === 'phone') {
          if (phonePaired) await connectWith(c);
          else await startPhonePairFlow(c);
        } else if (c.id === 'extension') {
          if (c.present()) await connectWith(c);
          else window.open(NET.downloadsUrl, '_blank', 'noopener');
        } else if (c.id === 'local') {
          const ok = await P.probeLocalNow().catch(() => false);
          if (ok) await connectWith(c);
          else window.open(LOCAL_HELP, '_blank', 'noopener');
        }
      };
      return row;
    };

    for (const item of primary) list.appendChild(makeOptionRow(item));
    body.appendChild(list);

    if (more.length) {
      const details = el('details', 'cm-more');
      const summary = el('summary', null, 'More wallets');
      details.appendChild(summary);
      const moreList = el('div', 'cm-list');
      const rowRefs = new Map();
      for (const item of more) {
        const r = makeOptionRow(item);
        rowRefs.set(item.connector.id, r);
        moreList.appendChild(r);
      }
      details.appendChild(moreList);
      // ONLY probe 127.0.0.1:7419 when the user explicitly expands "More wallets".
      details.addEventListener('toggle', async () => {
        if (!details.open) return;
        const localRow = rowRefs.get('local');
        if (!localRow) return;
        const badge = localRow.querySelector('.cm-badge');
        if (badge) badge.textContent = 'Checking…';
        const ok = await P.probeLocalNow().catch(() => false);
        if (badge) badge.textContent = ok ? 'Running' : 'Setup ↗';
      });
      body.appendChild(details);
    }
  }

  openModalFn = () => { showConnectModal(); };

  P.onAccountChange((acc) => renderConnect(btn, acc));
  P.onPresence(() => renderConnect(btn, P.account()));
  btn.onclick = () => showConnectModal();

  let restored = Promise.resolve(null);
  const wire = () => {
    renderConnect(btn, P.account());
    P.watchEvents();
    restored = P.restore();
    P.walletMode().then(showDev).catch(() => {});
    P.onEvent('modeChanged', (d) => showDev(d && d.mode));
  };
  P.onProvider(wire);
  P.onChoose(() => P.onProvider(wire));
  await Promise.all([P.localReady, P.webWalletReady]);
  await Promise.allSettled([loadMeta(), restored]);
  return P.account();
}

export function markNav(page) {
  for (const a of document.querySelectorAll('#devNav a[data-main]')) {
    const m = MAIN.find((x) => x[0] === a.dataset.main);
    a.classList.toggle('on', !!m && (m[0] === page || m[3].includes(page)));
  }
}

function renderConnect(btn, acc) {
  btn.textContent = '';
  const st = el('span', 'st'); btn.appendChild(st);
  btn.classList.toggle('ok', !!acc);
  if (acc) {
    const a = el('span', 'addr', acc.address.slice(0, 8) + '…' + acc.address.slice(-4));
    btn.appendChild(a);
    btn.title = acc.address + ' · ' + P.activeConnector().label;
  } else {
    btn.appendChild(document.createTextNode('Connect Wallet'));
    btn.title = 'Connect Sequentia Web Wallet, Ambra Mobile, or Ambra Browser';
  }
}

// The footer; `chart` adds the chart library's notice and its link.
export function footer({ chart = false } = {}) {
  const f = el('div', 'foot');
  const mk = (href, txt, ext = true) => {
    const a = el('a', null, txt);
    a.href = href;
    if (ext) { a.target = '_blank'; a.rel = 'noopener'; }
    return a;
  };
  f.appendChild(el('span', null, 'SeqDEX · non-custodial · ' + NET.networkLabel));
  f.appendChild(mk(NET.explorerUrl, 'Explorer', false));
  f.appendChild(mk(NET.downloadsUrl, 'Wallet downloads', true));
  f.appendChild(mk('https://github.com/ConcatenaLabs/seqdex-web', 'Source', true));
  if (chart) f.appendChild(mk(CHART_NOTICE.href, CHART_NOTICE.text, true));
  document.querySelector('.wrap').appendChild(f);
}
