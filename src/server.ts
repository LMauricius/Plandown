/**
 * Local HTTP front end for the standalone GUI: static files, JSON state, operations and a
 * server-sent event stream that tells the page to refresh. Binds to 127.0.0.1 only.
 */
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type { AddressInfo } from 'node:net';
import type { Plandown } from './store.js';
import type { Focus } from './host.js';

const GUI = fileURLToPath(new URL('./gui/', import.meta.url));
const STATIC: Record<string, [string, string]> = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/mdedit.js': ['mdedit.js', 'text/javascript; charset=utf-8'],
  '/links.js': ['links.js', 'text/javascript; charset=utf-8'],
  '/motion.js': ['motion.js', 'text/javascript; charset=utf-8'],
  '/mermaid.min.js': ['mermaid.min.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};
// Inline styles: Mermaid measures labels in a page-side copy of the SVG, styled by its own <style>
const HEADERS = { 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:" };

function send(res: ServerResponse, status: number, type: string, body: string | Buffer) {
  res.writeHead(status, { ...HEADERS, 'content-type': type });
  res.end(body);
}

/** Request body with a size cap; the API is local but still a trust boundary. */
function body(req: IncomingMessage, limit = 1 << 20): Promise<string> {
  return new Promise((ok, fail) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => { if ((size += c.length) > limit) { fail(new Error('Request too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
    req.on('error', fail);
  });
}

/** A page or tree row target from a request body: fresh objects of known shape, as the focus reaches agents. */
function target(v: any): Focus['view'] {
  return typeof v?.id === 'string' ? { id: v.id } : typeof v?.path === 'string' ? { path: v.path } : v?.view === 'graph' || v?.view === 'time' ? { view: v.view } : undefined;
}

/**
 * Serves `plandown` on 127.0.0.1. `bases`: absolute folders that dropped file paths may name or be relative to (see
 * `resolveLink`), given to the page by `/api/bases`; none by default, so the page learns no local paths. `focus()` is what
 * the page reported last (`/api/focus`: page and selected tree rows, `at` set on arrival), for the host socket.
 */
export function serve(plandown: Plandown, port = 4848, bases: string[] = []): Promise<{ url: string; close(): void; focus(): Focus | undefined }> {
  const clients = new Set<ServerResponse>();
  let focus: Focus | undefined;
  const unwatch = plandown.watch(() => { for (const c of clients) c.write('data: changed\n\n'); });

  const server = createServer(async (req, res) => {
    const json = (status: number, v: unknown) => send(res, status, 'application/json', JSON.stringify(v));
    try {
      // Host check blocks DNS rebinding; the custom header on POST forces a CORS preflight (which we never grant)
      const p = (server.address() as AddressInfo).port;
      if (req.headers.host !== `127.0.0.1:${p}` && req.headers.host !== `localhost:${p}`) return send(res, 403, 'text/plain', 'Forbidden host');
      const path = new URL(req.url ?? '/', 'http://localhost').pathname;

      // GUI routes (see `url()` in gui/app.ts) all load the page, which reads the view from its location
      const file = STATIC[path] ?? (/^\/(view\/[^/]+|group\/.+|graph|time)$/.test(path) ? STATIC['/'] : undefined);
      if (req.method === 'GET' && file) return send(res, 200, file[1], await readFile(GUI + file[0]));
      if (req.method === 'GET' && path === '/api/state') return json(200, plandown.db);
      if (req.method === 'GET' && path === '/api/bases') return json(200, bases);
      if (req.method === 'GET' && path === '/api/events') {
        res.writeHead(200, { ...HEADERS, 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (req.method === 'POST' && path === '/api/op') {
        if (req.headers['x-plandown'] !== '1') return send(res, 403, 'text/plain', 'Missing X-Plandown header');
        const id = await plandown.apply(JSON.parse(await body(req)));
        return json(200, { id, db: plandown.db });
      }
      if (req.method === 'POST' && path === '/api/focus') {
        if (req.headers['x-plandown'] !== '1') return send(res, 403, 'text/plain', 'Missing X-Plandown header');
        const f = JSON.parse(await body(req));
        const selection = Array.isArray(f?.selection) ? f.selection.map(target).filter((t: Focus['view']) => t && !('view' in t)) : [];
        focus = { view: target(f?.view), selection, at: Date.now() };
        return json(200, {});
      }
      send(res, 404, 'text/plain', 'Not found');
    } catch (e) {
      json(400, { error: (e as Error).message, db: plandown.db });
    }
  });

  return new Promise((ok, fail) => {
    server.once('error', fail);
    server.listen(port, '127.0.0.1', () => ok({
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`,
      close() { unwatch(); for (const c of clients) c.end(); server.close(); },
      focus: () => focus,
    }));
  });
}
