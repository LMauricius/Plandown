/**
 * Read queries over a loaded folder for agents (`mcp.ts`): `find`, `outline`, `get`, `check` and `formatText`. Pure functions over a
 * `Ctx`, so they are testable without disk. Tasks are named by their short ids (`Task.anchor`) in and out; task texts
 * and descriptions use the task text view of `markdown.ts`.
 */
import { descText, taskEnd, taskText, type Diagnostic } from './markdown.js';
import { PARENT, roleValue, SUBTASK, type TaskType } from './format.js';
import { subtree, taskOf, type Edge, type Task } from './db.js';
import { baseName, fileStem, findNode, type TreeNode } from './tree.js';
import { homeOcc, type Ctx } from './edit.js';

// ---- Helpers ----

/** Positive integer argument capped at `max`; arguments arrive from untrusted clients. */
const count = (v: unknown, def: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v > 0 ? Math.min(v, max) : def;

/** Task of a short id; ids arrive from untrusted clients. A shared id names no task (`check` reports it). */
export function need(ctx: Ctx, id: unknown): Task {
  const tid = taskOf(ctx.db.anchors, id);
  if (tid) return ctx.db.tasks[tid];
  throw new Error(Object.values(ctx.db.tasks).some(t => t.anchor === id) ? `Id ${String(id)} is shared by several tasks; see check` : `No task ${String(id)}`);
}

/** Tree node of a tree path ('' the root: undefined); paths arrive from untrusted clients. */
function nodeAt(ctx: Ctx, path: unknown): TreeNode | undefined {
  if (typeof path !== 'string') throw new Error('"path" must be a tree path');
  const n = path ? findNode(ctx.db.tree, path) : undefined;
  if (path && !n) throw new Error(`No tree path "${path}"`);
  return n;
}

/** Filter of `under` (a task id: its Subtask descendants) and `path` (a tree path: tasks homed at or below it). */
function scope(ctx: Ctx, a: { under?: unknown; path?: unknown }): (t: Task) => boolean {
  const u = a.under !== undefined ? need(ctx, a.under).id : undefined, sub = u && subtree(ctx.db, u);
  const p = a.path !== undefined && nodeAt(ctx, a.path) ? a.path as string : undefined;
  return t => (!sub || (t.id !== u && sub.has(t.id))) && (!p || fileStem(t.home.file) === p || fileStem(t.home.file).startsWith(p + '/'));
}

/** Whether a task is done: compared through its type's `done` role; types without the role are never done nor undone. */
const doneOf = (ctx: Ctx, t: Task): boolean | undefined => ctx.db.format.types[t.type]?.roles.done ? roleValue(ctx.db.format, t, 'done') === true : undefined;

/** Name of a link as task `id` labels it: an outgoing edge's type, an incoming one's reverse (as the GUI names it). */
const linkName = (e: Edge, id: string) => e.from === id ? e.type : e.reverse ?? `${e.type} (reverse)`;

/** Diagnostic line in the format of `cli.js check`. */
export const diagLine = (d: Diagnostic) => `${d.file}:${d.line + 1}: ${d.severity}: ${d.message}`;

/** Fields `get` and `find` know besides link type names. */
const FIELDS = new Set(['type', 'title', 'props', 'description', 'links', 'text', 'diagnostics', 'file']);

/** Error for an unknown name, listing the known ones: a misspelled name must fail, not match nothing (agents read "none"). */
const unknown = (what: string, name: string, known: Iterable<string>) => new Error(`Unknown ${what} "${name}"; known: ${[...new Set(known)].join(', ')}`);

/** Link names tasks can carry (`linkName`): built-in, declared by the format (both directions), and those of loaded edges. */
function linkNames(ctx: Ctx): Set<string> {
  const out = new Set([SUBTASK, PARENT]);
  for (const t of Object.values(ctx.db.format.types)) for (const [l, to] of Object.entries(t.links)) { out.add(l); Object.values(to).forEach(r => out.add(r)); }
  for (const e of ctx.db.edges) { out.add(e.type); out.add(e.reverse ?? `${e.type} (reverse)`); }
  return out;
}

/** Field and property selection of `get`/`find` (with `ctx`: unknown fields must be link names), checked (arguments arrive from untrusted clients). */
function pick(a: { fields?: unknown; props?: unknown }, def: string[], ctx?: Ctx): { fields: string[]; names?: Set<string> } {
  if (a.fields !== undefined && !Array.isArray(a.fields)) throw new Error('"fields" must list field names');
  if (a.props !== undefined && !Array.isArray(a.props)) throw new Error('"props" must list property names');
  const fields = a.fields ? a.fields.map(String) : def, links = ctx && fields.some(f => !FIELDS.has(f)) && linkNames(ctx);
  for (const f of fields) if (links && !FIELDS.has(f) && !links.has(f)) throw unknown('field or link type', f, [...FIELDS, ...links]);
  return { fields, names: a.props && new Set(a.props.map(String)) };
}

/**
 * Requested fields of a task. `links` groups every link by its name as the task labels it, as short ids; link type names
 * as fields fill `links` with only those groups (empty when the task has none). `text` is the task text; `diagnostics`
 * those on its lines, numbered within it (1: the title line).
 */
function entry(ctx: Ctx, t: Task, { fields, names }: ReturnType<typeof pick>): Record<string, unknown> {
  const { pf, node } = homeOcc(ctx, t), out: Record<string, unknown> = {};
  const groups: Record<string, string[]> = {}, named = fields.filter(f => !FIELDS.has(f));
  if (fields.includes('links') || named.length)
    for (const e of ctx.db.edges) if (e.from === t.id || e.to === t.id) (groups[linkName(e, t.id)] ??= []).push(ctx.db.tasks[e.from === t.id ? e.to : e.from].anchor);
  if (fields.includes('links')) out.links = groups;
  else if (named.length) out.links = Object.fromEntries(named.map(n => [n, groups[n] ?? []]));
  for (const f of fields) {
    if (f === 'type' || f === 'title') out[f] = t[f];
    else if (f === 'props') out.props = names ? Object.fromEntries(Object.entries(t.props).filter(([k]) => names.has(k))) : t.props;
    else if (f === 'description') out.description = descText(pf, node);
    else if (f === 'text') out.text = taskText(pf, node);
    else if (f === 'file') out.file = `${pf.file}:${node.line + 1}`;
    else if (f === 'diagnostics') {
      const end = taskEnd(pf, node);
      out.diagnostics = ctx.db.diagnostics.filter(d => d.file === pf.file && d.line >= node.line && d.line < end)
        .map(d => `${d.line - node.line + 1}: ${d.severity}: ${d.message}`);
    }
  }
  return out;
}

// ---- Queries ----

export interface FindArgs {
  text?: string; type?: string; done?: boolean; where?: Record<string, unknown>; under?: string; path?: string; offset?: number; limit?: number;
  fields?: string[]; props?: string[]; context?: number;
}

/**
 * Tasks matching every given filter, in database order (files in name order, occurrences in file order), at most `limit`
 * (default 50, at most 500) after skipping `offset` matches (paging), with the total; each as `{ id }` plus the requested fields (`entry`, none by default).
 * `text` matches the task text as written in its file (title line, properties, description, link lists) case-insensitively;
 * `context` (default 0, at most 50) adds `match`: that many lines centered on the first matching one (each cut to 200
 * characters). `where` compares property values exactly.
 */
export function find(ctx: Ctx, a: FindArgs = {}): { tasks: Record<string, unknown>[]; total: number } {
  const limit = count(a.limit, 50, 500), skip = Number.isInteger(a.offset) && a.offset! > 0 ? a.offset! : 0, n = count(a.context, 0, 50), text = typeof a.text === 'string' ? a.text.toLowerCase() : '';
  const inScope = scope(ctx, a), where = Object.entries(a.where ?? {}), sel = pick(a, [], ctx), tasks = Object.values(ctx.db.tasks);
  // Names are known when the format declares them or a task carries them (unknown types and undeclared properties still load)
  const types = Object.values(ctx.db.format.types);
  if (a.type !== undefined && !ctx.db.format.types[a.type] && !tasks.some(t => t.type === a.type)) throw unknown('task type', String(a.type), types.map(t => t.name));
  for (const [k] of where)
    if (!types.some(t => Object.hasOwn(t.props, k)) && !tasks.some(t => Object.hasOwn(t.props, k))) throw unknown('property', k, types.flatMap(t => Object.keys(t.props)));
  const out: Record<string, unknown>[] = [];
  let total = 0;
  for (const t of tasks) {
    if ((a.type !== undefined && t.type !== a.type) || (typeof a.done === 'boolean' && doneOf(ctx, t) !== a.done) || !inScope(t)
      || where.some(([k, v]) => JSON.stringify(t.props[k]) !== JSON.stringify(v))) continue;
    let match: string | undefined;
    if (text) {
      const { pf, node } = homeOcc(ctx, t), lines = pf.lines.slice(node.line, taskEnd(pf, node)), i = lines.findIndex(l => l.toLowerCase().includes(text));
      if (i < 0) continue;
      const from = Math.max(0, Math.min(i - (n - 1 >> 1), lines.length - n));
      if (n) match = lines.slice(from, from + n).map(l => l.slice(0, 200)).join('\n');
    }
    if (++total > skip && out.length < limit) out.push({ id: t.anchor, ...match !== undefined && { match }, ...entry(ctx, t, sel) });
  }
  return { tasks: out, total };
}

/** Parts of an outline task row. */
const ROW = ['id', 'task', 'done', 'time'];

export interface OutlineArgs { under?: string; path?: string; depth?: number; limit?: number; fields?: string[] }

/**
 * Indented outline, one row per line: tree nodes (`- name/` for a folder, `- name.md` for a file; a node merged with its
 * task is that task's row) and task rows (`- id: [Type] Title`, ` ✓` when done, ` spent/effort` hours when not both zero,
 * ` (+n)` when `depth` hides n children; `fields` keeps only some of `id`, `task`, `done` and `time`). Task rows expand
 * through Subtask links; a task already on the current path is printed again without children (cycles). Starts at the
 * root, a tree path (`path`) or a task (`under`); `depth` levels (default 2, at most 10) below it; past `limit` rows
 * (default 200, at most 2000) a last line counts the rows left out.
 */
export function outline(ctx: Ctx, a: OutlineArgs = {}): string {
  const { db } = ctx, depth = count(a.depth, 2, 10), limit = count(a.limit, 200, 2000), rows: string[] = [];
  if (a.under !== undefined && a.path !== undefined) throw new Error('Give "under" or "path", not both');
  const f = new Set(pick(a, ROW).fields);
  if ([...f].some(k => !ROW.includes(k))) throw new Error(`Outline fields are ${ROW.join(', ')}`);
  const start = a.under !== undefined ? need(ctx, a.under) : undefined, at = a.path !== undefined ? nodeAt(ctx, a.path) : undefined;
  const kids = new Map<string, string[]>();
  for (const e of db.edges) if (e.type === SUBTASK) kids.set(e.from, [...kids.get(e.from) ?? [], e.to]);
  // `stop`: the deepest row level; a start row sits at level 0 with `depth` levels below it, the root has no row
  let more = 0, stop = start || at ? depth : depth - 1;
  const row = (level: number, text: string) => { if (rows.length < limit) rows.push('  '.repeat(level) + '- ' + text); else more++; };
  const hours = (n: number) => +n.toFixed(2);

  // Children of a row: a node's child nodes, then its task rows; a task's subtasks
  type Item = { node: TreeNode } | { id: string };
  const children = (it: Item, path: string[]): Item[] => 'node' in it
    ? [...it.node.kids.map(node => ({ node })), ...it.node.tasks.map(id => ({ id }))]
    : path.includes(it.id) ? [] : (kids.get(it.id) ?? []).map(id => ({ id }));
  const label = (it: Item, hidden: number): string => {
    const more = hidden ? ` (+${hidden})` : '';
    if ('node' in it && !it.node.task) return (it.node.file ? baseName(it.node.file) : baseName(it.node.path) + '/') + more;
    const t = db.tasks['node' in it ? it.node.task! : it.id], tot = db.totals[t.id];
    const name = [f.has('id') && t.anchor, f.has('task') && t.id].filter(Boolean).join(': ');
    return [name, f.has('done') && doneOf(ctx, t) && '✓', f.has('time') && (tot.spent || tot.effort) && `${hours(tot.spent)}h/${hours(tot.effort)}h`].filter(Boolean).join(' ') + more;
  };
  // Depth-first; `path`: task ids above the row, so a cycle prints its repeated task without children
  // Counting stops at 10000 left-out rows: shared subtasks repeat under every parent, so a deep outline can grow exponentially
  const walk = (it: Item, level: number, path: string[]) => {
    if (more >= 10000) return;
    const cs = children(it, path), id = 'node' in it ? it.node.task : it.id, below = id ? [...path, id] : path;
    row(level, label(it, level < stop ? 0 : cs.length));
    if (level < stop) for (const c of cs) walk(c, level + 1, below);
  };

  if (start) walk({ id: start.id }, 0, []);
  else if (at) walk({ node: at }, 0, []);
  else for (const node of db.tree) walk({ node }, 0, []);
  if (more) rows.push(`… ${more}${more >= 10000 ? '+' : ''} more rows`);
  return rows.join('\n');
}

export interface GetArgs { ids: string[]; fields?: string[]; props?: string[] }

/** One entry per id (at most 50), `{ id, ...fields }` (`entry`; default `props`, `description`, `links`); an unknown id yields `{ id, error }`. */
export function get(ctx: Ctx, a: GetArgs): Record<string, unknown>[] {
  if (!Array.isArray(a?.ids) || !a.ids.length || a.ids.length > 50) throw new Error('"ids" must list 1 to 50 task ids');
  const sel = pick(a, ['props', 'description', 'links'], ctx);
  return a.ids.map(id => {
    let t: Task;
    try { t = need(ctx, id); } catch (e) { return { id, error: (e as Error).message }; }
    return { id, ...entry(ctx, t, sel) };
  });
}

/**
 * The effective format as text shaped like `plandown-format.md`, resolved: a `# [Type] description` section per type with
 * `- name: type, role r, one of …: description` property rows and `Link: Target, … (reverse: R)` lines. With several
 * types, properties every type declares alike (schema and role) are listed once under `# [*]`.
 */
export function formatText(ctx: Ctx): string {
  const types = Object.values(ctx.db.format.types);
  if (!types.length) return 'No task types';
  // Property row of a type; equal rows across all types are the shared ones
  const row = (t: TaskType, k: string) => {
    const p = t.props[k], role = Object.entries(t.roles).find(([, v]) => v === k)?.[0];
    return `- ${k}: ${[p.type, role && `role ${role}`, p.enum && `one of ${p.enum.join(', ')}`].filter(Boolean).join(', ')}${p.description ? `: ${p.description}` : ''}`;
  };
  const shared = new Set(types.length < 2 ? [] : Object.keys(types[0].props).filter(k => types.every(t => k in t.props && row(t, k) === row(types[0], k))));
  const out = [`${SUBTASK}/${PARENT} link any two tasks.`];
  if (shared.size) out.push('', '# [*]', ...[...shared].map(k => row(types[0], k)));
  for (const t of types) {
    out.push('', `# [${t.name}] ${t.description}`.trimEnd(), ...Object.keys(t.props).filter(k => !shared.has(k)).map(k => row(t, k)));
    // Targets grouped by their reverse: `Blocks: Task, Bug (reverse: Blocked by)`
    for (const [link, to] of Object.entries(t.links)) {
      const byRev = new Map<string, string[]>();
      for (const [target, rev] of Object.entries(to)) byRev.set(rev, [...byRev.get(rev) ?? [], target]);
      out.push(`${link}: ${[...byRev].map(([rev, ts]) => `${ts.join(', ')} (reverse: ${rev})`).join('; ')}`);
    }
  }
  return out.join('\n');
}

export interface CheckArgs { id?: string; file?: string; limit?: number }

/**
 * Diagnostics as `cli.js check` prints them, at most `limit` (default 50, at most 1000), plus how many were left out:
 * all, those of one file, or those on a task's occurrences (its home task text and the lines of its references).
 */
export function check(ctx: Ctx, a: CheckArgs = {}): string {
  const limit = count(a.limit, 50, 1000);
  let ds = ctx.db.diagnostics;
  if (a.file !== undefined) {
    if (!ctx.db.files.includes(a.file) && !ds.some(d => d.file === a.file)) throw unknown('file', String(a.file), ctx.db.files);
    ds = ds.filter(d => d.file === a.file);
  }
  if (a.id !== undefined) {
    const occ = ctx.occ.get(need(ctx, a.id).id)!;
    ds = ds.filter(d => occ.some(({ pf, node }) => d.file === pf.file && d.line >= node.line && d.line < (node.kind === 'heading' ? taskEnd(pf, node) : node.line + 1)));
  }
  const lines = ds.slice(0, limit).map(diagLine);
  if (ds.length > limit) lines.push(`… ${ds.length - limit} more`);
  return lines.join('\n') || 'No diagnostics';
}

/** Innermost task occurrence containing line `line` (0-based) of `file`: what an editor's cursor points at (a task id, not a short one). */
export function taskAt(ctx: Ctx, file: string, line: number): string | undefined {
  let best: { line: number; id: string } | undefined;
  for (const [id, list] of ctx.occ) for (const { pf, node: n } of list)
    if (pf.file === file && n.line <= line && line < n.block.end && (!best || n.line > best.line)) best = { line: n.line, id };
  return best?.id;
}
