/**
 * Host sockets: how an MCP server finds the editor windows showing its root. Every host (a VSCode window) listens on its
 * own local socket named after the root; a client lists them, asks each what it shows, and talks to the one active most
 * recently. One newline-delimited JSON request and one reply per connection: no ids, no long-lived connections.
 */
import { createHash } from 'node:crypto';
import { createServer, connect } from 'node:net';
import { chmod, lstat, mkdir, readdir, realpath, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Target } from './gui/links.js';

/** A page a host can open: a task tab, a group or file page, or the graph or time view. */
export type OpenTarget = Target | { view: 'graph' | 'time' };

/**
 * What a host shows of its root: the active page, the selected tree rows (a folder or file row merged with a task names the
 * task), the active text editor's position, and `at`, when the user last used the host (ms; the most recent host answers).
 */
export interface Focus { view?: OpenTarget; selection: Target[]; editor?: { file: string; line: number; id?: string }; at: number }

export interface Host {
  focus(): Focus | Promise<Focus>;
  open(target: OpenTarget, pin: boolean, reveal: boolean): void | Promise<void>;
}

const WIN = process.platform === 'win32';
/** Request size cap: a host socket is a local trust boundary. Replies list selections, which may be long. */
const MAX = 1 << 16, MAX_REPLY = 1 << 20;

// ---- Endpoints ----

/** First 16 hex characters of SHA-256 over the root's real path (lower case on Windows, whose drive letters vary in case): short enough for socket paths. */
async function hashOf(root: string): Promise<string> {
  const p = await realpath(root);
  return createHash('sha256').update(WIN ? p.toLowerCase() : p).digest('hex').slice(0, 16);
}

/**
 * Socket folder (Unix): `$XDG_RUNTIME_DIR/plandown`, else `<tmpdir>/plandown-<uid>`. Created with mode 0700; an existing
 * one must be a real folder owned by this user and closed to others (the tmpdir fallback is shared by every user).
 */
async function socketDir(): Promise<string> {
  const dir = process.env.XDG_RUNTIME_DIR ? join(process.env.XDG_RUNTIME_DIR, 'plandown') : join(tmpdir(), `plandown-${process.getuid!()}`);
  await mkdir(dir, { mode: 0o700 }).catch(e => { if (e.code !== 'EEXIST') throw e; });
  const s = await lstat(dir);
  if (!s.isDirectory() || s.uid !== process.getuid!() || s.mode & 0o077) throw new Error(`Refusing the socket folder ${dir}: not a private folder of this user`);
  return dir;
}

/** Endpoints of every host of a root: socket files (Unix) or named pipes (Windows) named `<hash>-<pid>`. */
async function endpoints(root: string): Promise<string[]> {
  const h = await hashOf(root);
  if (WIN) return (await readdir('\\\\.\\pipe\\')).filter(n => n.startsWith(`plandown-${h}-`)).map(n => '\\\\.\\pipe\\' + n);
  const dir = await socketDir();
  return (await readdir(dir)).filter(n => n.startsWith(`${h}-`)).map(n => join(dir, n));
}

/** This process's endpoint for a root. */
const endpoint = async (root: string) => WIN ? `\\\\.\\pipe\\plandown-${await hashOf(root)}-${process.pid}` : join(await socketDir(), `${await hashOf(root)}-${process.pid}`);

// ---- Host side ----

/**
 * Listens for the requests of MCP servers on `root`'s behalf: `focus` and `open`. Returns `close`, which also removes the
 * socket file.
 * Windows named pipes cannot be restricted by Node (no ACL): other local users may connect there; accepted, as a connection can only read what the user looks at and open tabs.
 */
export async function hostSocket(root: string, host: Host): Promise<{ close(): void }> {
  const path = await endpoint(root);
  if (!WIN) await unlink(path).catch(() => {});   // a leftover of a crashed process that had the same pid
  const server = createServer(conn => {
    let buf = '';
    conn.setEncoding('utf8');
    conn.setTimeout(5000, () => conn.destroy());
    conn.on('error', () => {});
    conn.on('data', async (chunk: string) => {
      buf += chunk;
      if (buf.length > MAX) return conn.destroy();
      const nl = buf.indexOf('\n');
      if (nl < 0) return;
      conn.removeAllListeners('data');
      let reply: object;
      try {
        const req = JSON.parse(buf.slice(0, nl));
        if (req?.op === 'focus') reply = { ok: true, ...await host.focus() };
        else if (req?.op === 'open') { await host.open(req.target, req.pin === true, req.reveal === true); reply = { ok: true }; }
        else throw new Error(`Unknown request ${JSON.stringify(req?.op)}`);
      } catch (e) { reply = { ok: false, error: (e as Error).message }; }
      conn.end(JSON.stringify(reply) + '\n');
    });
  });
  await new Promise<void>((ok, fail) => { server.once('error', fail); server.listen(path, ok); });
  if (!WIN) await chmod(path, 0o600);
  return { close() { server.close(); if (!WIN) unlink(path).catch(() => {}); } };
}

// ---- Client side ----

/** Sends one request to an endpoint and reads its reply; rejects with the socket error's code (ECONNREFUSED: a dead host). */
function ask(path: string, req: object, timeout: number): Promise<Record<string, unknown>> {
  return new Promise((ok, fail) => {
    let buf = '';
    const c = connect(path);
    c.setEncoding('utf8');
    c.setTimeout(timeout, () => { c.destroy(); fail(new Error('Host timed out')); });
    c.on('error', fail);
    c.on('connect', () => c.write(JSON.stringify(req) + '\n'));
    c.on('data', (d: string) => { if ((buf += d).length > MAX_REPLY) c.destroy(new Error('Host reply too large')); });
    c.on('end', () => { try { ok(JSON.parse(buf)); } catch { fail(new Error('Invalid host reply')); } });
  });
}

/**
 * The host of `root` active most recently, with its focus reply; undefined when none answers. Endpoints refusing the
 * connection are leftovers of crashed hosts and are removed.
 */
export async function activeHost(root: string): Promise<{ path: string; focus: Record<string, unknown> } | undefined> {
  const found = await Promise.all((await endpoints(root)).map(async path => {
    try {
      const focus = await ask(path, { op: 'focus' }, 1000);
      return focus.ok ? { path, focus } : undefined;
    } catch (e) {
      if (!WIN && ['ECONNREFUSED', 'ENOENT'].includes((e as NodeJS.ErrnoException).code!)) await unlink(path).catch(() => {});
      return undefined;
    }
  }));
  return found.filter(h => h !== undefined).sort((a, b) => Number(b.focus.at) - Number(a.focus.at))[0];
}

/** Sends a request to a host found by `activeHost`; throws the host's error. */
export async function request(path: string, req: object): Promise<Record<string, unknown>> {
  const r = await ask(path, req, 5000);
  if (!r.ok) throw new Error(String(r.error));
  return r;
}
