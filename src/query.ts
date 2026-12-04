/**
 * Read queries over a loaded folder for agents (`mcp.ts`): `find`, `outline`, `get` and `check`. Pure functions over a
 * `Ctx`, so they are testable without disk. Task texts and descriptions use the task text view of `markdown.ts`.
 */
import { descText, taskEnd, taskText, type Diagnostic } from './markdown.js';
import { roleValue, SUBTASK } from './format.js';
import { subtree, taskId, type Edge, type Task } from './db.js';
import { baseName, fileStem, findNode, type TreeNode } from './tree.js';
import { homeOcc, type Ctx } from './edit.js';

// ---- Helpers ----

/** Positive integer argument capped at `max`; arguments arrive from untrusted clients. */
const count = (v: unknown, def: number, max: number) => typeof v === 'number' && Number.isInteger(v) && v > 0 ? Math.min(v, max) : def;

/** Looks up a task by id; ids arrive from untrusted clients. */
function need(ctx: Ctx, id: unknown): Task {
  const t = typeof id === 'string' ? ctx.db.tasks[id] : undefined;
  if (!t) throw new Error(`No task ${String(id)}`);
  return t;
}

/** `under` as a task id (its Subtask descendants) or a tree path ('' the root: tasks homed at or below it). */
function scope(ctx: Ctx, under: unknown): (t: Task) => boolean {
  if (typeof under !== 'string') throw new Error('"under" must be a task id or a tree path');
  if (ctx.db.tasks[under]) { const sub = subtree(ctx.db, under); return t => t.id !== under && sub.has(t.id); }
  if (under && !findNode(ctx.db.tree, under)) throw new Error(`No task or tree path "${under}"`);
  return t => { const s = fileStem(t.home.file); return !under || s === under || s.startsWith(under + '/'); };
}

/** Whether a task is done: compared through its type's `done` role; types without the role are never done nor undone. */
const doneOf = (ctx: Ctx, t: Task): boolean | undefined => ctx.db.format.types[t.type]?.roles.done ? roleValue(ctx.db.format, t, 'done') === true : undefined;

/** Name of a link as task `id` labels it: an outgoing edge's type, an incoming one's reverse (as the GUI names it). */
const linkName = (e: Edge, id: string) => e.from === id ? e.type : e.reverse ?? `${e.type} (reverse)`;

/** Diagnostic line in the format of `cli.js check`. */
export const diagLine = (d: Diagnostic) => `${d.file}:${d.line + 1}: ${d.severity}: ${d.message}`;

// ---- Queries ----

export interface FindArgs { text?: string; type?: string; done?: boolean; where?: Record<string, unknown>; under?: string; limit?: number }

/**
 * Tasks matching every given filter, in database order (files in name order, occurrences in file order), at most `limit`
 * (default 50, at most 500), with the total. `text` matches the id or the description case-insensitively; a description-only
 * match carries its first matching line (cut to 120 characters). `where` compares property values exactly.
 */
export function find(ctx: Ctx, a: FindArgs = {}): { tasks: { id: string; match?: string }[]; total: number } {
  const limit = count(a.limit, 50, 500), text = typeof a.text === 'string' ? a.text.toLowerCase() : '';
  const inScope = a.under !== undefined ? scope(ctx, a.under) : () => true, where = Object.entries(a.where ?? {});
  const out: { id: string; match?: string }[] = [];
  let total = 0;
  for (const t of Object.values(ctx.db.tasks)) {
    if ((a.type !== undefined && t.type !== a.type) || (typeof a.done === 'boolean' && doneOf(ctx, t) !== a.done) || !inScope(t)
      || where.some(([k, v]) => JSON.stringify(t.props[k]) !== JSON.stringify(v))) continue;
    let match: string | undefined;
    if (text && !t.id.toLowerCase().includes(text)) {
      const { pf, node } = homeOcc(ctx, t);
      match = descText(pf, node).split('\n').find(l => l.toLowerCase().includes(text));
      if (match === undefined) continue;
      match = match.trim().slice(0, 120);
    }
    if (++total <= limit) out.push(match === undefined ? { id: t.id } : { id: t.id, match });
  }
  return { tasks: out, total };
}

export interface OutlineArgs { under?: string; depth?: number; limit?: number }

/**
 * Indented outline, one row per line: tree nodes (`- name/` for a folder, `- name.md` for a file; a node merged with its
 * task is that task's row) and task rows (`- [Type] Title`, ` ✓` when done, ` spent/effort` hours when not both zero,
 * ` (+n)` when `depth` hides n children). Task rows expand through Subtask links; a task already on the current path is
 * printed again without children (cycles). Starts at the root, a tree path or a task id; `depth` levels (default 2, at
 * most 10) below it; past `limit` rows (default 200, at most 2000) a last line counts the rows left out.
 */
export function outline(ctx: Ctx, a: OutlineArgs = {}): string {
  const { db } = ctx, depth = count(a.depth, 2, 10), limit = count(a.limit, 200, 2000), rows: string[] = [];
  const kids = new Map<string, string[]>();
  for (const e of db.edges) if (e.type === SUBTASK) kids.set(e.from, [...kids.get(e.from) ?? [], e.to]);
  // `stop`: the deepest row level; a start row sits at level 0 with `depth` levels below it, the root has no row
  let more = 0, stop = a.under ? depth : depth - 1;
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
    return t.id + (doneOf(ctx, t) ? ' ✓' : '') + (tot.spent || tot.effort ? ` ${hours(tot.spent)}h/${hours(tot.effort)}h` : '') + more;
  };
  // Depth-first; `path`: task ids above the row, so a cycle prints its repeated task without children
  // Counting stops at 10000 left-out rows: shared subtasks repeat under every parent, so a deep outline can grow exponentially
  const walk = (it: Item, level: number, path: string[]) => {
    if (more >= 10000) return;
    const cs = children(it, path), id = 'node' in it ? it.node.task : it.id, below = id ? [...path, id] : path;
    row(level, label(it, level < stop ? 0 : cs.length));
    if (level < stop) for (const c of cs) walk(c, level + 1, below);
  };

  if (a.under !== undefined && db.tasks[a.under]) walk({ id: a.under }, 0, []);
  else if (a.under) {
    const node = findNode(db.tree, String(a.under));
    if (!node) throw new Error(`No task or tree path "${String(a.under)}"`);
    walk({ node }, 0, []);
  } else for (const node of db.tree) walk({ node }, 0, []);
  if (more) rows.push(`… ${more}${more >= 10000 ? '+' : ''} more rows`);
  return rows.join('\n');
}

export interface GetArgs { ids: string[]; fields?: string[]; props?: string[] }

/** Fields `get` knows besides link type names. */
const FIELDS = new Set(['props', 'description', 'links', 'text', 'diagnostics']);

/**
 * One entry per id (at most 50) with the requested fields (default `props`, `description`, `links`); an unknown id yields
 * `{ id, error }`. `links` groups every link by its name as the task labels it; link type names as fields fill `links`
 * with only those groups (empty when the task has none). `text` is the task text; `diagnostics` those on its lines, numbered within it (1: the title line).
 */
export function get(ctx: Ctx, a: GetArgs): Record<string, unknown>[] {
  if (!Array.isArray(a?.ids) || !a.ids.length || a.ids.length > 50) throw new Error('"ids" must list 1 to 50 task ids');
  const fields = Array.isArray(a.fields) ? a.fields.map(String) : ['props', 'description', 'links'];
  const names = Array.isArray(a.props) ? new Set(a.props.map(String)) : undefined;
  return a.ids.map(id => {
    const t = typeof id === 'string' ? ctx.db.tasks[id] : undefined;
    if (!t) return { id, error: `No task ${String(id)}` };
    const { pf, node } = homeOcc(ctx, t), out: Record<string, unknown> = { id };
    const groups: Record<string, string[]> = {}, named = fields.filter(f => !FIELDS.has(f));
    for (const e of ctx.db.edges) if (e.from === id || e.to === id) (groups[linkName(e, id)] ??= []).push(e.from === id ? e.to : e.from);
    if (fields.includes('links')) out.links = groups;
    else if (named.length) out.links = Object.fromEntries(named.map(n => [n, groups[n] ?? []]));
    for (const f of fields) {
      if (f === 'props') out.props = names ? Object.fromEntries(Object.entries(t.props).filter(([k]) => names.has(k))) : t.props;
      else if (f === 'description') out.description = descText(pf, node);
      else if (f === 'text') out.text = taskText(pf, node);
      else if (f === 'diagnostics') {
        const end = taskEnd(pf, node);
        out.diagnostics = ctx.db.diagnostics.filter(d => d.file === pf.file && d.line >= node.line && d.line < end)
          .map(d => `${d.line - node.line + 1}: ${d.severity}: ${d.message}`);
      }
    }
    return out;
  });
}

export interface CheckArgs { id?: string; file?: string; limit?: number }

/**
 * Diagnostics as `cli.js check` prints them, at most `limit` (default 50, at most 1000), plus how many were left out:
 * all, those of one file, or those on a task's occurrences (its home task text and the lines of its references).
 */
export function check(ctx: Ctx, a: CheckArgs = {}): string {
  const limit = count(a.limit, 50, 1000);
  let ds = ctx.db.diagnostics;
  if (a.file !== undefined) ds = ds.filter(d => d.file === a.file);
  if (a.id !== undefined) {
    const occ = ctx.occ.get(need(ctx, a.id).id)!;
    ds = ds.filter(d => occ.some(({ pf, node }) => d.file === pf.file && d.line >= node.line && d.line < (node.kind === 'heading' ? taskEnd(pf, node) : node.line + 1)));
  }
  const lines = ds.slice(0, limit).map(diagLine);
  if (ds.length > limit) lines.push(`… ${ds.length - limit} more`);
  return lines.join('\n') || 'No diagnostics';
}

/** Innermost task occurrence containing line `line` (0-based) of `file`: what an editor's cursor points at. */
export function taskAt(ctx: Ctx, file: string, line: number): string | undefined {
  const pf = ctx.files.get(file);
  let best: { line: number; id: string } | undefined;
  for (const n of pf?.nodes ?? []) {
    const id = taskId(n.type, n.title);
    if (ctx.db.tasks[id] && n.line <= line && line < n.block.end && (!best || n.line > best.line)) best = { line: n.line, id };
  }
  return best?.id;
}
