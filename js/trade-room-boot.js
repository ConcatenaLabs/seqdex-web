// External module bootstrap for developer trading rooms (keeps all HTML pages
// free of inline <script> blocks for strict `script-src 'self'` CSP).
import { initChrome, footer } from '../shared/app.js';
import { runTradePage } from './trade-page.js';

const ROOMS = {
  conf: { page: 'confidential.html', opts: { mount: 'conf', confOnly: true, fill: 'conf' } },
  ln: { page: 'lndex.html', opts: { mount: 'ln', lnOnly: true, wantChannels: true, fill: 'ln' } },
  chain: { page: 'onchain.html', opts: { mount: 'chain', fill: 'chain' } },
};

const room = ROOMS[document.body.dataset.room];
if (room) {
  await initChrome(room.page);
  footer();
  await runTradePage(room.opts);
}
