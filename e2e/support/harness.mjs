// What every check runs on: the checkout on a loopback port, the relay answered from the
// fixtures, a clock that stands still, and a page that may report no problem of its own.
import { test as base, expect } from '@playwright/test';
import { NOW_MS } from './fixtures.mjs';
import { answer, isRelayPath, takesPost } from './relay.mjs';
import { siteFile, startSite } from './site.mjs';
import { connectedWallet } from './wallet.mjs';

// The site's default relay host, answered like the page's own origin.
const RELAY_HOST = 'https://sequentiatestnet.com';
// The ecosystem bar's logo belongs to the explorer, which is served beside the site.
const LOGO = '/explorer/img/icons/SequentiaTestnet-menu-logo.svg';

export const test = base.extend({
  // The connected wallet (wallet.mjs), 'user', 'developer', 'perps' or one of them changed; null
  // leaves the page without a wallet.
  wallet: [null, { option: true }],

  // What the relay answers in place of the fixtures, by path: [status, json]. An error among these is
  // the check's own, and no problem of the page.
  relayAnswers: [{}, { option: true }],

  site: [async ({}, use) => {
    const site = await startSite();
    await use(site);
    await site.stop();
  }, { scope: 'worker' }],

  // Everything that must not happen on any page. Read after each check, whatever it checked.
  problems: async ({}, use) => {
    const problems = [];
    await use(problems);
    expect(problems, 'console errors, page errors and requests outside the fixtures').toEqual([]);
  },

  // Opens one of the site's pages.
  open: async ({ context, page, site, wallet, relayAnswers, problems }, use) => {
    const meant = (href) => { try { return (relayAnswers[new URL(href).pathname] || [0])[0] >= 400; } catch { return false; } };
    const attach = (p) => {
      p.on('pageerror', (e) => problems.push(`page error: ${e.stack || e.message}`));
      p.on('console', (m) => {
        // The site reports an exception it caught in a view or a wallet handler as a warning.
        const caught = m.type() === 'warning' && /^\[(store|provider)\]/.test(m.text());
        if (m.type() === 'error' && /^Failed to load resource/.test(m.text()) && meant(m.location().url)) return;
        if (m.type() === 'error' || caught) problems.push(`console ${m.type()}: ${m.text()} (${m.location().url})`);
      });
      p.on('response', (res) => {
        const url = new URL(res.url());
        if (url.origin === site.origin && res.status() >= 400 && !meant(res.url())) {
          problems.push(`unexpected HTTP ${res.status()}: ${res.request().method()} ${url.href}`);
        }
      });
    };
    attach(page);
    context.on('page', attach);
    await context.route('**/*', async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const own = url.origin === site.origin;
      if ((own || url.origin === RELAY_HOST) && isRelayPath(url.pathname)) {
        if (req.method() !== 'GET' && req.method() !== 'HEAD' && !(req.method() === 'POST' && takesPost(url.pathname))) {
          problems.push(`unexpected relay method: ${req.method()} ${url.href}`);
          return route.abort();
        }
        const [status, given] = relayAnswers[url.pathname] || [];
        if (status) return route.fulfill({ status, json: given, headers: { 'access-control-allow-origin': '*' } });
        const json = answer(url, req.method());
        if (json) return route.fulfill({ json, headers: { 'access-control-allow-origin': '*' } });
      } else if (own && url.pathname === LOGO) {
        return route.fulfill({ contentType: 'image/svg+xml', body: await siteFile('shared/sequentia-mark.svg') });
      } else if (own) {
        return route.continue();
      }
      problems.push(`request outside the fixtures: ${req.method()} ${url.href}`);
      return route.abort();
    });
    await context.routeWebSocket(/.*/, (ws) => {
      problems.push(`websocket outside the fixtures: ${ws.url()}`);
      ws.close();
    });
    await page.clock.setFixedTime(NOW_MS);
    if (wallet) await connectedWallet(page, wallet);
    await use((path) => page.goto(site.origin + path));
    // What the page still has under way may yet fail: let it end before the problems are read.
    await page.waitForLoadState('networkidle');
  },
});

// ---- measures shared by the specs ----

// WCAG relative luminance (0 black, 1 white) of an element's own background, which must be opaque.
export function backgroundLuminance(locator) {
  return locator.evaluate((node) => {
    const [r, g, b, a = 1] = getComputedStyle(node).backgroundColor.match(/[\d.]+/g).map(Number);
    if (a !== 1) throw new Error('the background is not opaque');
    const linear = (v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
  });
}
// The dark chassis: a near-black page, panels a shade above it, and a bar of the same family.
export async function expectDarkChassis(page, panel) {
  expect(await backgroundLuminance(page.locator('body')), 'page background').toBeLessThan(0.01);
  expect(await backgroundLuminance(page.locator('.seq-topbar')), 'top bar').toBeLessThan(0.01);
  expect(await backgroundLuminance(page.locator(panel).first()), 'panel').toBeLessThan(0.02);
}

export async function box(locator) {
  const b = await locator.boundingBox();
  expect(b, `${locator} is laid out`).not.toBeNull();
  return { left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height, width: b.width, height: b.height };
}

// No sideways scroll. The window's own width is checked too: a browser that widens the window
// to fit its content would hide the overflow from the comparison. So would a card that clips
// what does not fit in it, so each such card is measured by itself.
export async function expectNoSidewaysScroll(page) {
  const { scroll, inner } = await page.evaluate(() => ({ scroll: document.documentElement.scrollWidth, inner: window.innerWidth }));
  expect(inner).toBe(page.viewportSize().width);
  expect(scroll, 'document width').toBeLessThanOrEqual(inner + 1);
  const clipped = await page.locator('.t-card:visible').evaluateAll((cards) => cards
    .filter((c) => ['hidden', 'clip'].includes(getComputedStyle(c).overflowX) && c.scrollWidth > c.clientWidth + 1)
    .map((c) => `${c.id || c.className}: ${c.scrollWidth} in ${c.clientWidth}`));
  expect(clipped, 'cards that cut off their content').toEqual([]);
}

export { expect };
