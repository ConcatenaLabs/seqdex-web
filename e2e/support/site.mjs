// The checkout served as it stands, on an ephemeral loopback port. Only what the site is made
// of is served: its pages, js/ and shared/.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = new URL('../../', import.meta.url);
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const SERVED = /^(?:[a-z]+\.html|(?:js|shared)\/[\w./-]+)$/;

export const siteFile = (path) => readFile(fileURLToPath(new URL(path, ROOT)));

export async function startSite() {
  const server = createServer(async (req, res) => {
    // URL resolves every `..` before the path is matched.
    const path = new URL(req.url, 'http://127.0.0.1').pathname.slice(1) || 'index.html';
    const type = TYPES[extname(path)];
    if (!type || !SERVED.test(path)) { res.writeHead(404).end(); return; }
    try {
      const body = await siteFile(path);
      res.writeHead(200, { 'content-type': type, 'cache-control': 'no-store' }).end(body);
    } catch { res.writeHead(404).end(); }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    stop: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}
