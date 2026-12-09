#!/usr/bin/env node
/**
 * `plandown serve [dir] [port]` opens the GUI server; `plandown check [dir]` prints diagnostics (exit 1 on errors);
 * `plandown mcp [dir] [--read-only]` serves MCP over stdio (stdout carries only the protocol; logs go to stderr).
 */
import { Plandown } from './store.js';
import { serve } from './server.js';
import { hostSocket } from './host.js';

const args = process.argv.slice(2), flags = args.filter(a => a.startsWith('--')), [cmd, dir = '.', port] = args.filter(a => !a.startsWith('--'));

if (cmd === 'serve') {
  const s = await serve(await Plandown.open(dir), port ? Number(port) : undefined);
  console.log(`Plandown is serving ${dir} at ${s.url}`);
  // Agents (`plandown mcp` of the same folder) see the page's focus; a page never reported counts as used long ago
  await hostSocket(dir, {
    focus: () => s.focus() ?? { selection: [], at: 0 },
    open() { throw new Error('The browser GUI cannot open pages; only VSCode can'); },
  }).catch(e => console.error(`Agents cannot see this GUI's focus: ${(e as Error).message}`));
} else if (cmd === 'check') {
  const { db } = await Plandown.open(dir);
  for (const d of db.diagnostics) console.log(`${d.file}:${d.line + 1}: ${d.severity}: ${d.message}`);
  console.log(`${Object.keys(db.tasks).length} tasks, ${db.edges.length} links, ${db.diagnostics.length} diagnostics`);
  process.exitCode = db.diagnostics.some(d => d.severity === 'error') ? 1 : 0;
} else if (cmd === 'mcp') {
  const { mcp } = await import('./mcp.js');
  const pd = await Plandown.open(dir);
  const unwatch = pd.watch(() => {});   // reads never see a stale database while the user edits files meanwhile
  const server = await mcp(pd, { readOnly: flags.includes('--read-only') }).catch(e => {
    throw (e as NodeJS.ErrnoException).code === 'ERR_MODULE_NOT_FOUND' ? new Error('plandown mcp needs the optional dependency @modelcontextprotocol/sdk') : e;
  });
  const { StdioServerTransport } = await import('@modelcontextprotocol/sdk/server/stdio.js');
  await server.connect(new StdioServerTransport());
  process.stdin.on('end', unwatch);   // the watcher alone keeps the process alive; Node exits once queued writes finish
} else {
  console.log('Usage: plandown serve [dir] [port]\n       plandown check [dir]\n       plandown mcp [dir] [--read-only]');
  process.exitCode = cmd ? 1 : 0;
}
