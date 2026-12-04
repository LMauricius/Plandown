/**
 * Task database: merges occurrences from all files into tasks (identity = `[Type] Title`), gives each task its short id,
 * resolves `#id` references, collects links, validates them and the properties against the format, and rolls up time.
 * `Db` is plain JSON (sent to GUIs); `occ` keeps the parser nodes needed for editing.
 */
import { bodyTexts, ID, type Diagnostic, type Node, type ParsedFile } from './markdown.js';
import { linkReverse, roleValue, PARENT, SUBTASK, type Format, type PropSchema } from './format.js';
import { buildTree, idSlug, slug, type TreeNode } from './tree.js';
import type { Edit } from './edit.js';

export interface Loc { file: string; line: number }

/** A description text, or a task-list block with the link type of each list in it (Subtask for unlabeled lists). */
export type BodyPart = string | { links: string[] };

export interface Task {
  id: string;
  type: string;
  title: string;
  props: Record<string, unknown>;
  body: BodyPart[];     // description texts alternating with the task-list blocks between them; starts and ends with text
  anchor: string;       // short id (URLs, agents, `#id` references): the `id` role's value, else `idSlug(title)`; a shared one is an error and absent from `Db.anchors`
  fragment: string;     // heading anchor Markdown viewers give `[Type] Title` (`slug`): the `#fragment` of disk links
  home: Loc;            // occurrence holding properties and description; edits go there
  occurrences: Loc[];
}

/**
 * `from --type--> to`; Parent links are stored flipped as Subtask so hierarchy has one direction. `at` is the declaring
 * list entry (in `from`); `back` is `to`'s own declaration of the same relation (as `reverse`), if it states it too.
 */
export interface Edge { from: string; type: string; to: string; reverse: string | null; at: Loc; back: Loc | null; heading: boolean }

/** Own value plus every unique Subtask descendant's value. */
export interface Totals { effort: number; spent: number }

export interface Db {
  format: Format;
  files: string[];       // task files, `/`-separated paths relative to the folder
  folders: string[];     // every subfolder, including empty ones (groups)
  tree: TreeNode[];
  tasks: Record<string, Task>;
  anchors: Record<string, string>;   // short id → task id, for every id only one task holds
  edges: Edge[];
  totals: Record<string, Totals>;
  diagnostics: Diagnostic[];
}

export interface Occ { pf: ParsedFile; node: Node }

export const taskId = (type: string, title: string) => `[${type}] ${title}`;

/** A task and all its Subtask descendants (moves refuse a target among them; queries list a task's descendants). */
export function subtree(db: Db, id: string): Set<string> {
  const kids = new Map<string, string[]>(), seen = new Set([id]);
  for (const e of db.edges) if (e.type === SUBTASK) kids.set(e.from, [...kids.get(e.from) ?? [], e.to]);
  for (const stack = [id]; stack.length;) for (const k of kids.get(stack.pop()!) ?? []) if (!seen.has(k)) { seen.add(k); stack.push(k); }
  return seen;
}

/** Whole-string `ID`; explicit ids must match it in lower case, as auto ids do. */
const ID_RE = new RegExp(`^${ID}$`, 'u');
export const validId = (v: unknown): v is string => typeof v === 'string' && ID_RE.test(v) && v === v.toLowerCase();

/** Task id of short id `id` (from files or untrusted clients); `hasOwn`, so `constructor` or `__proto__` names no task. */
export const taskOf = (anchors: Record<string, string>, id: unknown): string | undefined =>
  typeof id === 'string' && Object.hasOwn(anchors, id) ? anchors[id] : undefined;

/** Reference to `t` as Plandown writes it: `#id [Type] Title`, or `[Type] Title` while its id is shared (it would name no task). */
export const refText = (anchors: Record<string, string>, t: Task) => `${anchors[t.anchor] === t.id ? `#${t.anchor} ` : ''}[${t.type}] ${t.title}`;

/** Smallest `base-N` (N ≥ `from`) not in `taken`: numbers new ids apart from existing ones. */
export function freeId(taken: { has(k: string): boolean }, base: string, from: number): string {
  let n = from;
  while (taken.has(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}

/** Numeric property or 0; rollups must not break on missing or malformed values. */
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : 0;

/** Schema check for one property value. */
function valid(s: PropSchema, v: unknown): boolean {
  if (s.enum && !s.enum.includes(v as string | number)) return false;
  switch (s.type) {
    case 'string': return typeof v === 'string';
    case 'number': return typeof v === 'number' && Number.isFinite(v);
    case 'boolean': return typeof v === 'boolean';
    case 'date': return typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !isNaN(Date.parse(v));
    case 'datetime': return typeof v === 'string' && !isNaN(Date.parse(v));
  }
}

/**
 * `fixes`: line edits for `#id` references found by their title instead (see below). They are not written on their own;
 * `plan` adds those of the files an operation edits anyway.
 */
export function buildDb(format: Format, formatDiagnostics: Diagnostic[], files: ParsedFile[], folders: string[] = []): { db: Db; occ: Map<string, Occ[]>; fixes: Edit[] } {
  const diagnostics = [...formatDiagnostics];
  const diag = (at: Loc, severity: Diagnostic['severity'], message: string) => diagnostics.push({ ...at, severity, message });
  const occ = new Map<string, Occ[]>(), refs: Occ[] = [], resolved = new Map<Node, string>();
  const edges: Edge[] = [], seen = new Map<string, Edge>();   // `from\0type\0to` → edge
  // Task of an occurrence: a `#id` bullet's resolved task (none when unresolved), else its `[Type] Title`
  const id = (n: Node) => n.ref !== null ? resolved.get(n) : taskId(n.type, n.title);

  // Links: declared by lists and by heading nesting; the same relation stated from both sides is kept once
  function addEdge(pf: ParsedFile, from: Node, type: string, to: Node, at: Node, heading: boolean) {
    const loc = { file: pf.file, line: at.line };
    let a = id(from)!, b = id(to)!;
    const toType = tasks[b].type;   // a `#id` bullet may omit or misstate it
    if (a === b) return diag(loc, 'error', `${a} cannot link to itself`);
    if (type !== SUBTASK && type !== PARENT) {
      const links = format.types[from.type]?.links;
      if (links && !links[type]) diag(loc, 'error', `[${from.type}] has no link type "${type}"`);
      else if (links && !(toType in links[type])) diag(loc, 'error', `Link "${type}" of [${from.type}] cannot target [${toType}]`);
    }
    let reverse = linkReverse(format, from.type, type, toType);
    if (type === PARENT) [a, b, type, reverse] = [b, a, SUBTASK, PARENT];
    if (seen.has(`${a}\0${type}\0${b}`)) return;
    // Stated from the other side too: kept once, remembering the other declaration (the first one) for removal
    const twin = reverse && seen.get(`${b}\0${reverse}\0${a}`);
    if (twin) { twin.back ??= loc; return; }
    const e: Edge = { from: a, type, to: b, reverse, at: loc, back: null, heading };
    seen.set(`${a}\0${type}\0${b}`, e);
    edges.push(e);
  }

  // Occurrences by `[Type] Title`; `#id` bullets wait until the tasks have their ids
  for (const pf of files) {
    diagnostics.push(...pf.diagnostics);
    for (const node of pf.nodes) {
      if (node.ref !== null) { refs.push({ pf, node }); continue; }
      const k = taskId(node.type, node.title);
      (occ.get(k) ?? occ.set(k, []).get(k)!).push({ pf, node });
      if (!format.types[node.type]) diag({ file: pf.file, line: node.line }, 'error', `Unknown task type [${node.type}]`);
    }
  }
  // A task exists only where it has a heading; bullets merely refer to tasks
  for (const [tid, list] of occ) if (!list.some(o => o.node.kind === 'heading')) {
    for (const o of list) diag({ file: o.pf.file, line: o.node.line }, 'error', `No task ${tid}: a task needs its own heading`);
    occ.delete(tid);
  }
  // Tasks: the first heading with content is home (bullets have none), else the first heading; its properties are validated against the schema
  const tasks: Record<string, Task> = {};
  for (const [tid, list] of occ) {
    const home = list.find(o => o.node.props || bodyTexts(o.pf, o.node).some(Boolean)) ?? list.find(o => o.node.kind === 'heading')!;
    const loc = (o: Occ): Loc => ({ file: o.pf.file, line: o.node.line });
    for (const o of list) if (o !== home && o.node.props) diag(loc(o), 'warning', `Properties of ${tid} are already defined at ${home.pf.file}:${home.node.line + 1}; these are ignored`);
    const props = home.node.props?.data ?? {}, type = format.types[home.node.type];
    const schema = type?.props ?? {};
    for (const [k, v] of Object.entries(props)) {
      const at = { file: home.pf.file, line: home.node.props!.start };
      if (!Object.hasOwn(schema, k)) { if (type) diag(at, 'warning', `[${type.name}] does not declare property "${k}"`); }
      else if (!valid(schema[k], v)) diag(at, 'error', `Property "${k}" of ${tid} must be ${schema[k].enum ? `one of ${schema[k].enum!.join(', ')}` : `a ${schema[k].type}`}`);
    }
    // Explicit id: refused (the title's is used) unless shaped like the ids Plandown derives
    const own = roleValue(format, { type: home.node.type, props }, 'id');
    if (own != null && !validId(own)) diag({ file: home.pf.file, line: home.node.props!.start }, 'error', `Id "${String(own)}" of ${tid} must be lower-case letters, digits and "_", joined by single hyphens; the title's id is used`);
    tasks[tid] = { id: tid, type: home.node.type, title: home.node.title, props, body: bodyTexts(home.pf, home.node).flatMap((t, i) => {
      const s = home.node.spans[i];
      return s ? [t, { links: s.labels.map(l => l ?? SUBTASK) }] : [t];
    }), anchor: validId(own) ? own : idSlug(home.node.title), fragment: slug(tid), home: loc(home), occurrences: [] };
  }

  // Ids. A title without id characters gets `<type>-N` after all others (numbered in load order, so a warning asks for an
  // explicit one; Plandown writes one when it creates such a task). An id several tasks hold is an error on each and names none
  const holders = new Map<string, string[]>();
  const hold = (t: Task) => holders.set(t.anchor, [...holders.get(t.anchor) ?? [], t.id]);
  for (const t of Object.values(tasks)) if (t.anchor) hold(t);
  for (const t of Object.values(tasks)) if (!t.anchor) {
    t.anchor = freeId(holders, idSlug(t.type) || 'task', 1);
    hold(t);
    diag(t.home, 'warning', `${t.id} has no characters usable in an id; its id "${t.anchor}" depends on the order of the files, so set an "id" property`);
  }
  for (const [a, ids] of holders) if (ids.length > 1)
    for (const i of ids) diag(tasks[i].home, 'error', `Id "${a}" is shared by ${ids.join(', ')}; give each an "id" property of its own`);
  // `fromEntries` defines own keys, so an id like `__proto__` is a key, not the prototype
  const anchors: Record<string, string> = Object.fromEntries([...holders].filter(([, ids]) => ids.length === 1).map(([a, [i]]) => [a, i]));

  // `#id` references. An unknown id falls back to the written title (`[Type] Title`, else the title alone, if one task has
  // it); the fixed line goes to `fixes`. A written type or title other than the task's is only a warning (renames rewrite it)
  const fixes: Edit[] = [], byTitle = new Map<string, string[]>();
  for (const t of Object.values(tasks)) byTitle.set(t.title, [...byTitle.get(t.title) ?? [], t.id]);
  for (const o of refs) {
    const { pf, node } = o, at = { file: pf.file, line: node.line }, ref = node.ref!, written = node.title && taskId(node.type, node.title);
    let tid = taskOf(anchors, ref);
    if (!tid && written && !holders.has(ref)) {
      const same = byTitle.get(node.title);
      tid = tasks[written] ? written : same?.length === 1 ? same[0] : undefined;
      if (tid) {
        const t = tasks[tid];
        fixes.push({ file: pf.file, start: node.line, end: node.line + 1, lines: [node.prefix + refText(anchors, t)] });
        diag(at, 'warning', `No task #${ref}; ${tid} has its title, so the reference points there (fixed with the next edit of this file)`);
      }
    } else if (tid && written && written !== tid) diag(at, 'warning', `#${ref} is ${tid}, not ${written}`);
    if (!tid) { diag(at, 'error', holders.has(ref) ? `Id #${ref} is ambiguous` : `No task #${ref}`); continue; }
    resolved.set(node, tid);
    occ.get(tid)!.push(o);
  }
  for (const [tid, list] of occ) tasks[tid].occurrences = list.map(o => ({ file: o.pf.file, line: o.node.line }));

  for (const pf of files) for (const node of pf.nodes) {
    for (const c of node.children) addEdge(pf, node, SUBTASK, c, c, true);
    for (const l of node.lists) for (const item of l.items) { const b = id(item); if (b && occ.has(b)) addEdge(pf, node, l.label ?? SUBTASK, item, item, false); }
  }

  // Rollup: DFS per task over Subtask links with a visited set (shared subtasks and cycles count once)
  const kids = new Map<string, string[]>();
  for (const e of edges) if (e.type === SUBTASK) kids.set(e.from, [...kids.get(e.from) ?? [], e.to]);
  const totals: Record<string, Totals> = {};
  for (const tid in tasks) {
    const seenT = new Set<string>(), stack = [tid], t: Totals = { effort: 0, spent: 0 };
    while (stack.length) {
      const v = stack.pop()!;
      if (seenT.has(v)) continue;
      seenT.add(v);
      t.effort += num(roleValue(format, tasks[v], 'effort'));
      t.spent += num(roleValue(format, tasks[v], 'spent'));
      stack.push(...kids.get(v) ?? []);
    }
    totals[tid] = t;
  }

  const names = files.map(f => f.file);
  return { db: { format, files: names, folders, tree: buildTree(format, names, folders, tasks, edges), tasks, anchors, edges, totals, diagnostics }, occ, fixes };
}
