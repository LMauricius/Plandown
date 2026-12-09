/**
 * MCP server over one Plandown root: read tools (`query.ts`), write tools (operations of `edit.ts` through the store) and
 * host tools (the editor windows showing the root, through `host.ts`). `tools()` holds the transport-agnostic handlers;
 * `mcp()` wires them into the MCP SDK, which is an optional dependency loaded only there.
 */
import { readFile } from 'node:fs/promises';
import type { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StaleError, type Plandown } from './store.js';
import { check, diagLine, find, formatText, get, need, outline } from './query.js';
import { activeHost, request } from './host.js';
import type { Db } from './db.js';
import type { Op } from './edit.js';

export interface Tool {
  name: string;
  description: string;
  inputSchema: { type: 'object'; properties: Record<string, unknown>; required?: string[] };
  annotations: { readOnlyHint?: boolean; destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint: false };
  /** Plain text, or a value sent as compact JSON; throws for a tool error. */
  run(args: Record<string, any>): Promise<unknown> | unknown;
}

// ---- Helpers ----

/** JSON Schema shorthands, so tool definitions stay short (they are sent with every request). */
const str = { type: 'string' }, int = { type: 'integer', minimum: 1 }, strs = { type: 'array', items: str }, obj = { type: 'object' };
const schema = (properties: Record<string, unknown>, ...required: string[]): Tool['inputSchema'] => ({ type: 'object', properties, ...required.length && { required } });
const READ = { readOnlyHint: true, openWorldHint: false } as const;
const WRITE = { destructiveHint: false, openWorldHint: false } as const;
const DESTRUCTIVE = { destructiveHint: true, openWorldHint: false } as const;

/** Fields `find` prints as tab-separated line rows instead of JSON objects (single-line values; fewer tokens per row). */
const LINE_FIELDS = new Set(['type', 'title', 'file']);

/**
 * `find`'s result as text when every requested field is a line field and no context is asked: rows "id<TAB>value…" in
 * the requested field order, then "rows from-to of total" when the page doesn't show every match. Else the JSON as is.
 */
function findRows(r: ReturnType<typeof find>, a: Record<string, any>): unknown {
  const fields: string[] = Array.isArray(a.fields) ? a.fields.map(String) : [];
  if (a.context || !fields.every(f => LINE_FIELDS.has(f))) return r;
  const from = Number.isInteger(a.offset) && a.offset > 0 ? a.offset : 0, rows = r.tasks.map(t => [t.id, ...fields.map(f => t[f])].join('\t'));
  if (r.tasks.length < r.total) rows.push(r.tasks.length ? `rows ${from + 1}-${from + r.tasks.length} of ${r.total}` : `no rows past ${r.total}`);
  return rows.join('\n') || 'No tasks';
}

/** Diagnostics of `after` beyond those of `before`, compared as a multiset of file, severity and message (lines shift with every edit). */
function newDiagnostics(before: Db, after: Db): string[] {
  const key = (d: Db['diagnostics'][number]) => `${d.file}\0${d.severity}\0${d.message}`, seen = new Map<string, number>();
  for (const d of before.diagnostics) seen.set(key(d), (seen.get(key(d)) ?? 0) + 1);
  return after.diagnostics.filter(d => { const n = seen.get(key(d)) ?? 0; seen.set(key(d), n - 1); return n <= 0; }).map(diagLine);
}

/** Server instructions: the rules every tool shares, sent once instead of in every tool description. */
const instructions = (root: string, readOnly: boolean) => `Plandown task database at ${root}: tasks stored in Markdown files.
- Task ids are short slugs ("c-crash" for "[Bug] C++ crash"); a rename keeps the id only when the type has an id role (writes return the id afterwards). Markdown refers to tasks as "[Type] Title" or "#id [Type] Title". Tree paths are /-separated stems relative to the root ("work/plan" is work/plan.md and the folder work/plan/; "" is the root).
- Task text: a task's title line, property block, description and link lists. The title reads as "# [Type] Title" whatever its level on disk, and other headings shift along (description headings start at "##"). Subtask sections below it are not part of it; a "## [Type] Title" heading written into a text or description starts a subtask section.
- Reading: decide from titles first (outline; find with fields ["title"] or context), then links (get with fields ["links"]); read descriptions only of relevant tasks and request only the properties you need.${readOnly ? '\n- This server is read-only.' : `
- Editing: small changes with update old/new (exact match in the task text, as a file edit; once unless "all"); properties with update props, a merge patch (null or "" deletes a key, maps merge); links with link/unlink; description only for full rewrites. Problems are reported, not refused: fix new diagnostics.
- Writes return "OK" or {id?, removed?, diagnostics?}: id when it differs from the given one (created or renamed), removed the ids gone besides a renamed one, diagnostics only those the write introduced. Many edits: update ids (the same change to each), batch (different ones, in order).`}
- format: task types, their properties and roles, link types and their reverses; read it before writing properties or links.
- focus and open: what the user looks at and has selected (in VSCode or the browser GUI), and opening pages in VSCode without taking the keyboard focus.`;

// ---- Tools ----

/** Every tool of a root; read-only mode leaves the write tools out. */
export function tools(pd: Plandown, { readOnly = false } = {}): Tool[] {
  /**
   * Applies an operation and reports only what the caller can't predict ("OK" when nothing): the id afterwards when it
   * differs from `given` (the short id passed in), removed ids (a renamed `given` aside) and new diagnostics. Terse because
   * bulk edits repeat it per task. A stale-edit refusal is planned and applied once more against the reloaded files.
   */
  const write = async (op: Op, given?: string): Promise<unknown> => {
    let w;
    try { w = await pd.write(op); }
    catch (e) { if (!(e instanceof StaleError)) throw e; w = await pd.write(op); }
    // `w.id`: a task id, or the path of a group or moved node
    const out = w.id === undefined ? given : w.after.tasks[w.id]?.anchor ?? w.id, id = out !== given ? out : undefined;
    const removed = Object.values(w.before.tasks).filter(t => !w.after.tasks[t.id] && !(id && t.anchor === given)).map(t => t.anchor);
    const diagnostics = newDiagnostics(w.before, w.after);
    return id || removed.length || diagnostics.length ? { ...id && { id }, ...removed.length && { removed }, ...diagnostics.length && { diagnostics } } : 'OK';
  };
  /** Runs `f` per id in order, continuing past failures (the ids are independent): "OK" when all are, else the other results by id. */
  const each = async (ids: unknown, f: (id: string) => Promise<unknown>) => {
    if (!Array.isArray(ids) || !ids.length || ids.length > 200) throw new Error('"ids" must list 1 to 200 task ids');
    const out: Record<string, unknown> = {};
    for (const id of ids.map(String)) {
      try { const r = await f(id); if (r !== 'OK') out[id] = r; }
      catch (e) { out[id] = { error: (e as Error).message }; }
    }
    return Object.keys(out).length ? out : 'OK';
  };
  /** Task id of an optional short id argument (operations and hosts name tasks by `[Type] Title`). */
  const tid = (v: unknown) => v === undefined ? undefined : need(pd.ctx, v).id;
  /** Short id of a task id from a host. */
  const short = (id: string) => pd.db.tasks[id]?.anchor ?? id;
  /** The most recently active host, or an error the user can act on. */
  const host = async () => {
    const h = await activeHost(pd.dir);
    if (!h) throw new Error('No VSCode window or browser GUI shows this folder');
    return h;
  };

  const read: Tool[] = [
    { name: 'find', description: 'Tasks matching every filter (text: anywhere in the task text as written; done: only types with a done role; under: subtasks of a task; path: homed below a tree path), as ids with the fields of get you request, context lines around text matches, and the total; offset skips matches (paging). Only type, title and file fields (no context): "id<TAB>field…" lines.',
      inputSchema: schema({ text: str, type: str, done: { type: 'boolean' }, where: obj, under: str, path: str, offset: { type: 'integer', minimum: 0 }, limit: int, fields: strs, props: strs, context: int }),
      annotations: READ, run: a => findRows(find(pd.ctx, a), a) },
    { name: 'outline', description: 'Indented outline of the tree (folders, files, tasks with subtasks), of a tree path or of a task\'s subtasks; rows "id: [Type] Title ✓ spent/effort" (hours, subtasks included), fields picks among id, task, done, time.',
      inputSchema: schema({ under: str, path: str, depth: int, limit: int, fields: strs }), annotations: READ, run: a => outline(pd.ctx, a) },
    { name: 'get', description: 'Fields of tasks: type, title, props, description, links (all, or only the groups of link type names given as fields), text, diagnostics, file (path:line of its heading) (default props, description, links).',
      inputSchema: schema({ ids: strs, fields: strs, props: strs }, 'ids'), annotations: READ, run: a => get(pd.ctx, a as never) },
    { name: 'check', description: 'Diagnostics (file:line: severity: message) of the folder, one file or one task.',
      inputSchema: schema({ id: str, file: str, limit: int }), annotations: READ, run: a => check(pd.ctx, a) },
    { name: 'format', description: 'The folder\'s effective format, shaped like plandown-format.md: types with property rows (type, role, allowed values), link types with targets and reverses.',
      inputSchema: schema({}), annotations: READ, run: () => formatText(pd.ctx) },
  ];

  const target = { type: 'object', properties: { id: str, path: str, view: { enum: ['graph', 'time'] } } };
  const hosts: Tool[] = [
    { name: 'focus', description: 'What the user looks at in VSCode or the browser GUI, whichever was used last: the active page, the selected tree rows ({id} tasks, {path} folders and files), VSCode\'s text editor file, line and task.',
      inputSchema: schema({}), annotations: READ, run: async () => {
        const f = { ...(await host()).focus } as Record<string, any>;
        delete f.ok; delete f.at;
        if (f.view && 'id' in f.view) f.view = { id: short(f.view.id) };
        if (Array.isArray(f.selection)) f.selection = f.selection.map((t: Record<string, string>) => t.id ? { id: short(t.id) } : t);
        if (f.editor?.id) f.editor = { ...f.editor, id: short(f.editor.id) };
        return f;
      } },
    { name: 'open', description: 'Opens a task ({id}), tree path ({path}) or view in VSCode (not the browser GUI) as a preview tab, keeping the keyboard focus; pin keeps the tab, reveal shows the tree row.',
      inputSchema: schema({ target, pin: { type: 'boolean' }, reveal: { type: 'boolean' } }, 'target'),
      annotations: { destructiveHint: false, idempotentHint: true, openWorldHint: false },
      run: async a => {
        const t = a.target, n = t && typeof t === 'object' ? ['id', 'path', 'view'].filter(k => typeof t[k] === 'string').length : 0;
        if (n !== 1) throw new Error('"target" must be one of {id}, {path} or {view}');
        await request((await host()).path, { op: 'open', target: typeof t.id === 'string' ? { id: tid(t.id) } : t, pin: a.pin === true, reveal: a.reveal === true });
        return 'Opened';
      } },
  ];
  if (readOnly) return [...read, ...hosts];

  const writes: Tool[] = [
    { name: 'update', description: 'Edits a task (id), or several the same way (ids, at most 200; results only for those not "OK"): rename (title, type), props merge patch, whole description, or an in-place old/new edit of its text (alone).',
      inputSchema: schema({ id: str, ids: strs, title: str, type: str, props: obj, description: str, old: str, new: str, all: { type: 'boolean' } }),
      annotations: DESTRUCTIVE,
      run: ({ props, ids, ...a }) => {
        if ((ids === undefined) === (a.id === undefined)) throw new Error('Give "id" or "ids"');
        const one = (id: string) => write({ op: 'update', id: tid(id)!, title: a.title, type: a.type, patch: props, description: a.description, old: a.old, new: a.new, all: a.all }, id);
        return ids === undefined ? one(a.id) : each(ids, one);
      } },
    { name: 'create', description: 'Creates a task with props and description: under parent, else in the file near (tree path) picks or file, else the first file.',
      inputSchema: schema({ type: str, title: str, parent: str, near: str, file: str, props: obj, description: str }, 'type', 'title'),
      annotations: WRITE, run: a => write({ op: 'create', type: a.type, title: a.title, parent: tid(a.parent), near: a.near, file: a.file, props: a.props, description: a.description }) },
    { name: 'move', description: 'Moves a task under parent, into tree path near, or before/after a sibling id.',
      inputSchema: schema({ id: str, parent: str, near: str, before: str, after: str }, 'id'), annotations: WRITE,
      run: a => {
        if ([a.parent, a.near, a.before, a.after].every(v => v === undefined)) throw new Error('Give parent, near, before or after');
        if (a.before !== undefined && a.after !== undefined) throw new Error('Give before or after, not both');
        return write({ op: 'move', id: tid(a.id)!, parent: tid(a.parent), near: a.near, sibling: tid(a.before ?? a.after), after: a.after !== undefined }, a.id);
      } },
    { name: 'delete', description: 'Deletes a task: every occurrence, with the subtask sections nested in its heading.',
      inputSchema: schema({ id: str }, 'id'), annotations: DESTRUCTIVE, run: a => write({ op: 'delete', id: tid(a.id)! }, a.id) },
    { name: 'link', description: 'Links two tasks with a link type (Subtask, Parent or one of the format).',
      inputSchema: schema({ from: str, type: str, to: str }, 'from', 'type', 'to'), annotations: WRITE, run: a => write({ op: 'link', from: tid(a.from)!, type: a.type, to: tid(a.to)! }, a.from) },
    { name: 'unlink', description: 'Removes a link, as declared from the from task\'s side when both sides declare it.',
      inputSchema: schema({ from: str, type: str, to: str }, 'from', 'type', 'to'), annotations: WRITE, run: a => write({ op: 'unlink', from: tid(a.from)!, type: a.type, to: tid(a.to)! }, a.from) },
    { name: 'group', description: 'Creates an empty folder (group) near a tree path.',
      inputSchema: schema({ name: str, near: str }, 'name'), annotations: WRITE, run: a => write({ op: 'group', name: a.name, near: a.near }) },
    { name: 'track', description: 'Time tracking: start, stop or lap the timer, or log hours (may be negative).',
      inputSchema: schema({ id: str, action: { enum: ['start', 'stop', 'lap', 'log'] }, hours: { type: 'number' } }, 'id', 'action'), annotations: WRITE,
      run: a => {
        if (!['start', 'stop', 'lap', 'log'].includes(a.action)) throw new Error('"action" must be start, stop, lap or log');
        if ((a.action === 'log') !== (a.hours !== undefined)) throw new Error('"hours" goes with "log" only, and "log" needs it');
        return write(a.action === 'log' ? { op: 'log', id: tid(a.id)!, hours: a.hours } : { op: a.action, id: tid(a.id)! }, a.id);
      } },
  ];
  // Write tools by name for `batch`; each op is its own write, so later ops see earlier ones' results (new ids included)
  const byName = new Map(writes.map(t => [t.name, t]));
  writes.push({ name: 'batch', description: 'Runs write tools in order, each op {tool, ...its arguments}, at most 200; stops at the first error. "OK" when all are, else each op\'s result ({error} last).',
    inputSchema: schema({ ops: { type: 'array', items: { type: 'object', properties: { tool: { enum: [...byName.keys()] } }, required: ['tool'] } } }, 'ops'),
    annotations: DESTRUCTIVE, run: async a => {
      if (!Array.isArray(a.ops) || !a.ops.length || a.ops.length > 200) throw new Error('"ops" must list 1 to 200 operations');
      const out: unknown[] = [];
      for (const op of a.ops) {
        try {
          const { tool, ...args } = op ?? {}, t = byName.get(tool);
          if (!t) throw new Error(`Unknown write tool ${String(tool)}`);
          out.push(await t.run(args));
        } catch (e) { out.push({ error: (e as Error).message }); break; }
      }
      return out.every(r => r === 'OK') ? 'OK' : out;
    } });
  return [...read, ...writes, ...hosts];
}

// ---- Server ----

/** The MCP server of a root (connect it to a transport). Needs the optional `@modelcontextprotocol/sdk` dependency. */
export async function mcp(pd: Plandown, opts: { readOnly?: boolean } = {}): Promise<Server> {
  const [{ Server }, T] = await Promise.all([import('@modelcontextprotocol/sdk/server/index.js'), import('@modelcontextprotocol/sdk/types.js')]);
  const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const list = tools(pd, opts);
  const server = new Server({ name: 'plandown', version }, { capabilities: { tools: {} }, instructions: instructions(pd.dir, !!opts.readOnly) });

  server.setRequestHandler(T.ListToolsRequestSchema, () => ({ tools: list.map(({ run, ...t }) => t) }));
  server.setRequestHandler(T.CallToolRequestSchema, async req => {
    const tool = list.find(t => t.name === req.params.name);
    try {
      if (!tool) throw new Error(`Unknown tool ${req.params.name}`);
      const r = await tool.run(req.params.arguments ?? {});
      return { content: [{ type: 'text', text: typeof r === 'string' ? r : JSON.stringify(r) }] };
    } catch (e) {
      return { content: [{ type: 'text', text: (e as Error).message }], isError: true };
    }
  });
  return server;
}
