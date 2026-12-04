/**
 * Operations: turn an API request into line edits on the parsed files. Pure (no I/O), so every
 * operation is testable and any front end (HTTP GUI, VSCode) drives the same code.
 * Edits only touch the lines an operation concerns; everything else in the files stays byte-identical.
 */
import { Document, parseDocument, isMap, isScalar } from 'yaml';
import { BULLET, DOC_END, gaps, indentOf, levelOf, parseMarkdown, parseTaskText, rangeText, sameMarker, shiftHeads, taskEnd, taskText, type Node, type ParsedFile } from './markdown.js';
import { FORMAT_FILE, PARENT, roleValue, SUBTASK } from './format.js';
import { freeId, refText, subtree, taskId, validId, type Db, type Occ, type Task } from './db.js';
import { baseName, fileStem, findNode, idSlug, namesTask } from './tree.js';

/**
 * `update` fields: `props` is the full property set and `body` the description texts per gap (both in the GUI's view);
 * `patch` is a merge patch onto the properties, `description` replaces the whole description and `old`/`new`/`all` edit
 * the task text in place (both in the task text view, see `taskText`). `create` writes `props` and `description` with
 * the heading.
 */
export type Op =
  | { op: 'update'; id: string; type?: string; title?: string; props?: Record<string, unknown>; body?: string[];
      patch?: Record<string, unknown>; description?: string; old?: string; new?: string; all?: boolean }
  | { op: 'create'; type: string; title: string; parent?: string; file?: string; near?: string; props?: Record<string, unknown>; description?: string }
  | { op: 'group'; name: string; near?: string }
  | { op: 'delete'; id: string }
  | { op: 'move'; id?: string; path?: string; parent?: string; near?: string; sibling?: string; after?: boolean; from?: string }
  | { op: 'link'; from: string; type: string; to: string; sibling?: string; after?: boolean }
  | { op: 'unlink'; from: string; type: string; to: string }
  | { op: 'start' | 'stop' | 'lap'; id: string }
  | { op: 'log'; id: string; hours: number };

/** Replace lines [start, end) of `file` (a missing file is created). */
export interface Edit { file: string; start: number; end: number; lines: string[] }

/** `fixes`: pending `#id` reference fixes of the load (`buildDb`), written along with other edits of their files. */
export interface Ctx { db: Db; occ: Map<string, Occ[]>; files: Map<string, ParsedFile>; fixes: Edit[] }

/**
 * Edits plus what the caller should focus afterwards (a task id; for `group` and a `move` of a node without a task, the node's path).
 * Folder changes wrap the edits: `mkdir` before them, then `moves` (renames), then `rmdir` (only if empty).
 * `prune`: edited files left blank are deleted instead of written (a move leaves no empty files behind).
 */
export interface Plan { edits: Edit[]; id?: string; mkdir?: string; rmdir?: string; moves?: { from: string; to: string }[]; prune?: boolean }

// ---- Helpers ----

/** Looks up a task by id; ids arrive from untrusted clients. */
function need(ctx: Ctx, id: unknown): Task {
  const t = typeof id === 'string' ? ctx.db.tasks[id] : undefined;
  if (!t) throw new Error(`No task ${String(id)}`);
  return t;
}

/** Occurrence that receives property and description edits. */
export function homeOcc(ctx: Ctx, t: Task): Occ {
  return ctx.occ.get(t.id)!.find(o => o.pf.file === t.home.file && o.node.line === t.home.line)!;
}

/** Ids in use, shared ones too: a new id must avoid them all. */
const taken = (db: Db) => new Set(Object.values(db.tasks).map(t => t.anchor));

/** Validates a type/title pair before it is written into a title line. */
function checkName(ctx: Ctx, type: unknown, title: unknown): asserts type is string {
  if (typeof type !== 'string' || !ctx.db.format.types[type]) throw new Error(`Unknown task type [${String(type)}]`);
  if (typeof title !== 'string' || !title.trim() || /[\r\n]/.test(title)) throw new Error('Title must be a single non-empty line');
}

/**
 * Paths arrive from untrusted clients and must stay inside the folder: `/`-separated, no empty, hidden (`.`, `..`)
 * or backslash segments. Task files end in `.md` and are never named like the format file (nested ones are ignored).
 */
function checkPath(path: unknown, file: boolean): string {
  const ok = typeof path === 'string' && path.split('/').every(s => s && !s.startsWith('.') && !/[\\\0]/.test(s))
    && (!file || (path.endsWith('.md') && baseName(path) !== FORMAT_FILE));
  if (!ok) throw new Error(`Invalid ${file ? 'task file' : 'group'} name "${String(path)}"`);
  return path as string;
}

/** File stem for a task's own file: the title minus characters file systems reject, so the stem still names the task. */
function stemOf(title: string): string {
  const stem = title.replace(/[/\\:*?"<>|\0]/g, '').replace(/^[.\s]+/, '').trim();
  if (!stem) throw new Error(`"${title}" has no characters usable in a file name`);
  return stem;
}

/** Folder part of a path, with its trailing `/` ('' at the root). */
const dirOf = (path: string) => path.slice(0, path.lastIndexOf('/') + 1);

/**
 * File for a new top-level task created near tree node `near` ('' is the root):
 * - a node merged with its task: a new file next to it (that file belongs to its task)
 * - a file with top-level tasks of its own, or a plain file: appended to it
 * - an empty folder: becomes a file of the same name, replacing the folder
 * - any other folder: a new file inside it
 */
function placeTask(ctx: Ctx, near: unknown, title: string): { file: string; rmdir?: string } {
  if (near === '') return { file: stemOf(title) + '.md' };
  const n = typeof near === 'string' ? findNode(ctx.db.tree, near) : undefined;
  if (!n) throw new Error(`No group or file "${String(near)}"`);
  if (n.task) return { file: dirOf(n.path) + stemOf(title) + '.md' };
  if (n.file && (n.tasks.length || !n.folder)) return { file: n.file };
  if (!n.file && !n.kids.length) return { file: n.path + '.md', rmdir: n.path };
  return { file: `${n.path}/${stemOf(title)}.md` };
}

/** Appends reference `ref` (`refText`) to the heading occurrence's list with `label` (null: Subtask), creating the list if needed. */
function addItem({ pf, node }: Occ, label: string | null, ref: string): Edit {
  const list = node.lists.find(l => (l.label ?? SUBTASK) === (label ?? SUBTASK));
  if (list) return { file: pf.file, start: list.end, end: list.end, lines: [list.bullet + ref] };

  // New list at the end of the occurrence's own content, separated by a blank line. An unlabeled list would continue a
  // `-` list ending there (CommonMark), so it is labeled explicitly then
  let at = node.own.end;
  while (at > node.own.start && !pf.lines[at - 1].trim()) at--;
  if (label === null && endsList(pf, node.own.start, at)) label = SUBTASK;
  const lines = ['', ...(label ? [label + ':'] : []), '- ' + ref];
  if (at < pf.lines.length && pf.lines[at].trim()) lines.push('');
  return { file: pf.file, start: at, end: at, lines };
}

/** Whether the content in [from, at) ends with a top-level `-` list: a `- ` list appended after it would join it. */
function endsList(pf: ParsedFile, from: number, at: number): boolean {
  for (let k = at - 1; k >= from; k--) {
    const l = pf.lines[k];
    if (!l.trim() || indentOf(l) > 0) continue;
    const b = BULLET.exec(l);
    return !!b && sameMarker(b[2], '-');
  }
  return false;
}

/**
 * Removes a bullet occurrence, and its `<Link type>:` label when it was the list's only item. In a loose list the blank
 * lines after the item (before the next one) go with it; the last item takes the blank lines before it instead.
 */
function removeItem(pf: ParsedFile, node: Node): Edit {
  const l = node.list!;
  if (l.labelLine >= 0 && l.start === node.block.start && l.end === node.block.end) {
    // The whole labeled list: its surrounding blank lines collapse into one separator (none at the end of the file)
    let start = l.labelLine, end = node.block.end;
    while (end < pf.lines.length && !pf.lines[end].trim()) end++;
    if (end === pf.lines.length) while (start > 0 && !pf.lines[start - 1].trim()) start--;
    const sep = end < pf.lines.length && start > 0 && pf.lines[start - 1].trim() && end > node.block.end;
    return { file: pf.file, start, end, lines: sep ? [''] : [] };
  }
  let start = node.block.start, end = node.block.end;
  if (end < l.end) while (!pf.lines[end].trim()) end++;
  else while (start > l.start && !pf.lines[start - 1].trim()) start--;
  return { file: pf.file, start, end, lines: [] };
}

/**
 * Rewrites a heading's property block as an indented block (fenced and legacy `---` blocks convert), preserving comments,
 * order and formatting of untouched keys.
 */
function propsEdit({ pf, node }: Occ, props: Record<string, unknown>): Edit | null {
  if (!props || typeof props !== 'object' || Array.isArray(props)) throw new Error('Properties must be an object');
  const parsed = parseDocument(node.props?.raw ?? '');
  if (parsed.errors.length || (parsed.contents && !isMap(parsed.contents))) throw new Error(`Fix the YAML at ${pf.file}:${node.props!.start + 1} first`);
  const keep = Object.entries(props).filter(([, v]) => v !== undefined && v !== null && v !== '');
  if (!keep.length) return node.props ? { file: pf.file, start: node.props.start, end: node.props.end, lines: [] } : null;

  const doc: Document = isMap(parsed.contents) ? parsed : new Document({});
  const old = (doc.toJS() ?? {}) as Record<string, unknown>;
  if (isMap(doc.contents))
    for (const p of doc.contents.items.slice()) {
      const k = String(isScalar(p.key) ? p.key.value : p.key);
      if (!keep.some(([key]) => key === k)) doc.delete(k);
    }
  for (const [k, v] of keep) if (JSON.stringify(old[k]) !== JSON.stringify(v)) doc.set(k, v);

  // Blank YAML lines stay inside the indented block (CommonMark), and it ends at the first non-blank line indented less
  const yaml = doc.toString().trimEnd().split('\n');
  // A `---`/`...` closing line is kept as written, with the blank lines before it
  let term: string[] = [];
  if (node.props?.style === 'indent' && DOC_END.test(pf.lines[node.props.end - 1])) {
    let k = node.props.end - 1;
    while (k > node.props.start && !pf.lines[k - 1].trim()) k--;
    term = pf.lines.slice(k, node.props.end);
  }
  // An indented block keeps its indentation as written (spaces or tabs); others become 4 spaces
  const ind = node.props?.style === 'indent' ? pf.lines[node.props.start].match(/^[ \t]*/)![0] : '    ';
  const lines = [...yaml.map(l => l ? ind + l : l), ...term];
  // A blank line before whatever follows the block (readability only; the parser does not need it)
  const start = node.props?.start ?? node.line + 1, end = node.props?.end ?? start;
  if (pf.lines[end]?.trim()) lines.push('');
  return { file: pf.file, start, end, lines };
}

/**
 * Replaces the changed description gaps (`texts[i]` is the text before the i-th task-list block, headings relative to
 * the task's, as `bodyTexts` reads them; `shift`: the levels added to their headings); blank lines keep
 * text and lists apart. Fewer texts than gaps leave the trailing gaps alone (lists appended since the client read
 * the task); more texts mean lists were removed meanwhile, which cannot be mapped back.
 */
function bodyEdits({ pf, node }: Occ, texts: unknown, shift = levelOf(node)): Edit[] {
  if (!Array.isArray(texts) || !texts.every(t => typeof t === 'string')) throw new Error('Body must be a list of strings');
  const gs = gaps(node);
  if (texts.length > gs.length) throw new Error("The task's lists changed meanwhile; revert and edit again");
  return texts.flatMap((text, i) => {
    const r = gs[i], body = shiftHeads(text.replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+/, '').trimEnd(), shift);
    if (body === rangeText(pf, r)) return [];
    const lines = body ? body.split('\n').map(l => l.trim() ? l : '') : [];
    const prev = i > 0, next = i < node.spans.length || r.end < pf.lines.length;
    if (prev && lines.length) lines.unshift('');
    if (next) lines.push('');
    return [{ file: pf.file, start: r.start, end: r.end, lines }];
  });
}

/** RFC 7386 merge patch: `null` deletes a key, a map merges recursively, anything else replaces. Built from entries, so a `__proto__` key stays a plain key. */
function merge(base: unknown, patch: unknown): unknown {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const out = new Map(base && typeof base === 'object' && !Array.isArray(base) ? Object.entries(base) : []);
  for (const [k, v] of Object.entries(patch)) if (v === null) out.delete(k); else out.set(k, merge(out.get(k), v));
  return Object.fromEntries(out);
}

/**
 * Parses a description written in the task text view: its lines, the index of its first task heading (the text from there
 * on holds subtask sections) and its heading depth below the title. A level-1 heading would end the task: refused.
 */
function parseDesc(text: unknown): { lines: string[]; split: number; depth: number } {
  if (typeof text !== 'string') throw new Error('Description must be a string');
  const pf = parseMarkdown('', text.replace(/\r\n?/g, '\n').replace(/^(?:[ \t]*\n)+/, '').trimEnd());
  if (pf.heads.some(h => h.level === 1)) throw new Error('A level-1 heading would end the task; description headings start at level 2');
  const split = pf.nodes.find(n => n.kind === 'heading')?.line ?? pf.lines.length;
  return { lines: pf.lines, split, depth: Math.max(0, ...pf.heads.map(h => h.level - 1)) };
}

/** Property and description lines below a new task heading of `level` (`description` already parsed by `parseDesc`). */
function newBody(props: unknown, desc: string[], level: number): string[] {
  if (props !== undefined && (!props || typeof props !== 'object' || Array.isArray(props))) throw new Error('Properties must be an object');
  const keep = Object.entries(props ?? {}).filter(([, v]) => v !== undefined && v !== null && v !== '');
  const yaml = keep.length ? new Document(Object.fromEntries(keep)).toString().trimEnd().split('\n').map(l => l ? '    ' + l : l) : [];
  const body = desc.length ? shiftHeads(desc.join('\n'), level - 1).split('\n').map(l => l.trim() ? l : '') : [];
  return [...yaml, ...body.length ? ['', ...body] : []];
}

/** `lines` (a task text as `parseTaskText` returns it) with its property block set to `props`. */
function withProps(lines: string[], props: Record<string, unknown>): string[] {
  const pf = parseMarkdown('', lines.join('\n')), e = propsEdit({ pf, node: pf.nodes[0] }, props);
  return e ? applyEdits(pf.lines, [e]) : pf.lines;
}

/** Task text of `o` with `old` replaced by `new` (once, or every match with `all`), parsed back for writing. */
function replaceText({ pf, node }: Occ, op: Extract<Op, { op: 'update' }>) {
  const { old, new: neu } = op;
  if (typeof old !== 'string' || !old || typeof neu !== 'string') throw new Error('"old" must be a non-empty string and "new" a string');
  const a = old.replace(/\r\n?/g, '\n'), b = neu.replace(/\r\n?/g, '\n'), cur = taskText(pf, node), n = cur.split(a).length - 1;
  if (n !== 1 && !(n > 1 && op.all)) throw new Error(n ? `"old" matches ${n} times; make it unique or set "all"` : '"old" does not match the task text');
  return parseTaskText(op.all ? cur.split(a).join(b) : cur.replace(a, () => b), levelOf(node));
}

// ---- Operations ----

function update(ctx: Ctx, op: Extract<Op, { op: 'update' }>): Plan {
  const t = need(ctx, op.id), o = homeOcc(ctx, t);
  // In-place edit: the whole task text is rewritten as one range, so it cannot be combined with edits inside that range
  let text: ReturnType<typeof parseTaskText> | undefined;
  if (op.old !== undefined || op.new !== undefined) {
    if ([op.type, op.title, op.props, op.body, op.patch, op.description].some(v => v !== undefined)) throw new Error('"old"/"new" cannot be combined with other fields');
    text = replaceText(o, op);
  }
  const type = text?.type ?? op.type ?? t.type, title = (text?.title ?? op.title ?? t.title).trim();
  checkName(ctx, type, title);
  const id = taskId(type, title), edits: Edit[] = [], moves: { from: string; to: string }[] = [];
  if (id !== t.id && ctx.db.tasks[id]) throw new Error(`Task ${id} already exists`);

  // Properties afterwards (undefined: unchanged): the new task text's, else the patched or given set. A patch merges onto
  // the properties as planned now, so concurrent patches to one task never lose each other
  let props = text ? parseMarkdown('', text.lines.join('\n')).nodes[0]?.props?.data ?? {}
    : op.patch !== undefined ? merge(op.props ?? t.props, op.patch) as Record<string, unknown> : op.props;
  if (props !== undefined && (!props || typeof props !== 'object' || Array.isArray(props))) throw new Error('Properties must be an object');

  // Id afterwards: an explicit one must be valid and free. An auto id a rename would change is pinned as the `id` role's
  // property instead (while it names this task alone), so URLs and `#id` references keep working
  const k = ctx.db.format.types[type]?.roles.id, cur = props ?? t.props, own = k ? cur[k] : undefined;
  let nid = t.anchor;
  if (own != null && own !== '') {
    if (!validId(own)) throw new Error(`Id "${String(own)}" must be lower-case letters, digits and "_", joined by single hyphens`);
    nid = own;
  } else {
    const auto = idSlug(title) || t.anchor, pin = auto !== t.anchor && k && !validId(roleValue(ctx.db.format, t, 'id')) && ctx.db.anchors[t.anchor] === t.id;
    if (pin) { props = { ...cur, [k]: t.anchor }; if (text) text.lines = withProps(text.lines, props); }
    else nid = auto;
  }
  if (nid !== t.anchor && taken(ctx.db).has(nid)) throw new Error(`Id "${nid}" is taken`);

  // Rename, retype or new id: every occurrence's title line that names them, in all files (the home's is part of a
  // rewritten task text). `#id` bullets keep their form: bare ones change only with the id
  if (id !== t.id || nid !== t.anchor)
    for (const { pf, node } of ctx.occ.get(t.id)!) {
      if (text && node === o.node) continue;
      const line = node.ref === null ? `${node.prefix}[${type}] ${title}` : `${node.prefix}#${nid}${node.title ? ` [${type}] ${title}` : ''}`;
      if (line !== pf.lines[node.line]) edits.push({ file: pf.file, start: node.line, end: node.line + 1, lines: [line] });
    }
  if (id !== t.id) {
    // The file (and folder) merged with the task in the tree follows its new name, keeping its suffix (`.md` or `.plandown.md`)
    const n = findNode(ctx.db.tree, fileStem(t.home.file));
    if (n?.task === t.id && !namesTask(n.path, type, title)) {
      const to = dirOf(n.path) + stemOf(title), file = checkPath(to + n.file!.slice(n.path.length), true);
      if (ctx.db.files.includes(file) || ctx.db.folders.includes(to)) throw new Error(`Cannot rename ${n.path}: ${to} already exists`);
      moves.push({ from: n.file!, to: file }, ...n.folder ? [{ from: n.path, to }] : []);
    }
  }
  if (text) return { edits: [...edits, { file: o.pf.file, start: o.node.line, end: taskEnd(o.pf, o.node), lines: text.lines }], id, moves };

  // Props before description: with no YAML block both edits start at the same line, and the later edit is applied first
  const pe = props !== undefined ? propsEdit(o, props) : null;
  if (pe) edits.push(pe);
  if (op.body !== undefined && op.description !== undefined) throw new Error('"body" and "description" cannot be combined');
  // A whole description: its text before the first task heading fills the first gap, the subtask sections the last (after
  // the lists, so they stay with this task), and the gaps between lists empty
  let body = op.body, shift: number | undefined;
  if (op.description !== undefined) {
    const d = parseDesc(op.description), n = o.node.spans.length + 1;
    const pre = d.lines.slice(0, d.split).join('\n'), post = d.lines.slice(d.split).join('\n');
    body = n === 1 ? [[pre, post].filter(Boolean).join('\n\n')] : [pre, ...Array(n - 2).fill(''), post];
    shift = levelOf(o.node) - 1;
  }
  if (body !== undefined) {
    const be = bodyEdits(o, body, shift);
    // A rewritten first description already brings its blank line (or is emptied): drop the props block's separator
    if (pe?.lines.at(-1) === '' && be[0]?.start === pe.end && (!be[0].lines.length || be[0].lines[0] === '')) pe.lines.pop();
    // One below a kept property block needs a blank line of its own
    if (!pe && o.node.props && be[0]?.start === o.node.props.end && be[0].lines.length) be[0].lines.unshift('');
    edits.push(...be);
  }
  return { edits, id, moves };
}

function create(ctx: Ctx, op: Extract<Op, { op: 'create' }>): Plan {
  const title = typeof op.title === 'string' ? op.title.trim() : op.title;
  checkName(ctx, op.type, title);
  const id = taskId(op.type, title);
  if (ctx.db.tasks[id]) throw new Error(`Task ${id} already exists`);
  let props = op.props;
  if (props !== undefined && (!props || typeof props !== 'object' || Array.isArray(props))) throw new Error('Properties must be an object');

  // Id: an explicit one must be valid and free. A taken auto id (or none: `<type>-N`) is numbered apart and written as the
  // `id` role's property, so no id ever depends on the order of the files
  const k = ctx.db.format.types[op.type].roles.id, own = k ? props?.[k] : undefined, ids = taken(ctx.db), auto = idSlug(title);
  let nid = auto;
  if (own != null && own !== '') {
    if (!validId(own)) throw new Error(`Id "${String(own)}" must be lower-case letters, digits and "_", joined by single hyphens`);
    if (ids.has(own)) throw new Error(`Id "${own}" is taken`);
    nid = own;
  } else if (!auto || ids.has(auto)) {
    if (!k && auto) throw new Error(`Id "${auto}" is taken, and [${op.type}] has no property with the "id" role to hold another`);
    nid = freeId(ids, auto || idSlug(op.type) || 'task', auto ? 2 : 1);
    if (k) props = { ...props, [k]: nid };
  }
  const ref = `${ids.has(nid) || (!k && !auto) ? '' : `#${nid} `}[${op.type}] ${title}`;

  // Heading, properties and description in one insertion; a new task has no lists, so its description goes in whole
  const d = op.description !== undefined ? parseDesc(op.description) : { lines: [], depth: 0 };
  const task = (level: number) => [`${'#'.repeat(level)} [${op.type}] ${title}`, ...newBody(props, d.lines, level)];
  if (op.parent !== undefined) {
    const edits: Edit[] = [], slot = subSlot(ctx, homeOcc(ctx, need(ctx, op.parent)), d.depth, ref, edits);
    return { edits: [...edits, insert(ctx, slot, task(slot.level), [])], id };
  }

  // Top-level task: a new level-1 heading at the end of the file
  const at = op.near !== undefined ? placeTask(ctx, op.near, title) : { file: op.file ?? ctx.db.files[0] ?? 'tasks.md' };
  const file = checkPath(at.file, true), lines = ctx.files.get(file)?.lines ?? [];
  const n = lines.length;
  return { edits: [{ file, start: n, end: n, lines: n && lines[n - 1].trim() ? ['', ...task(1)] : task(1) }], id, rmdir: at.rmdir };
}

/** Empty folder near tree node `near`: inside a folder, otherwise next to the node (a task-merged node counts as a task). */
function group(ctx: Ctx, op: Extract<Op, { op: 'group' }>): Plan {
  const name = typeof op.name === 'string' ? op.name.trim() : '';
  if (!name || name.includes('/')) throw new Error('Group name must be a single non-empty name');
  const n = op.near ? findNode(ctx.db.tree, String(op.near)) : undefined;
  if (op.near && !n) throw new Error(`No group or file "${String(op.near)}"`);
  const dir = checkPath((n ? (n.folder && !n.task ? n.path + '/' : dirOf(n.path)) : '') + name, false);
  if (ctx.db.folders.includes(dir)) throw new Error(`Group ${dir} already exists`);
  return { edits: [], id: dir, mkdir: dir };
}

function remove(ctx: Ctx, op: Extract<Op, { op: 'delete' }>): Plan {
  const t = need(ctx, op.id);
  const edits = ctx.occ.get(t.id)!.map(o => o.node.kind === 'bullet' ? removeItem(o.pf, o.node) : cutOut(o));
  // An occurrence nested inside another occurrence of the same task is already removed with it
  return { edits: edits.filter(e => !edits.some(o => o !== e && o.file === e.file && o.start <= e.start && e.end <= o.end && (o.start < e.start || e.end < o.end))) };
}

// ---- Move ----

/** Where a heading block lands: before line `line` of `file`, as a heading of `level`. */
type HeadSlot = { file: string; line: number; level: number };

/** Where a moved item lands: a heading slot, or a reference bullet with list marker `bullet` (`  - `). */
type Slot = HeadSlot | { file: string; line: number; bullet: string };

/** Deepest heading level in a heading occurrence's block: nesting the block deeper must keep it within level 6. */
const deepest = ({ pf, node }: Occ) => Math.max(...pf.heads.filter(h => h.line >= node.block.start && h.line < node.block.end).map(h => h.level));

/** Slot next to occurrence `o` (`after`: below its block), in its form. */
const beside = ({ pf, node }: Occ, after: boolean): Slot => ({
  file: pf.file, line: after ? node.block.end : node.block.start,
  ...node.kind === 'heading' ? { level: levelOf(node) } : { bullet: node.list!.bullet },
});

/** Level-1 heading slot at the end of `file`. */
const eof = (ctx: Ctx, file: string): HeadSlot => ({ file, line: ctx.files.get(file)?.lines.length ?? 0, level: 1 });

/**
 * Slot that makes a heading block with sub-headings `depth` levels below its title a subtask of `parent`: the parent's
 * last sub-heading. Past level 6, a level-1 heading at the end of the parent's file instead, with reference `ref`
 * pushed to `edits` for the parent's Subtask list.
 */
function subSlot(ctx: Ctx, parent: Occ, depth: number, ref: string, edits: Edit[]): HeadSlot {
  const level = levelOf(parent.node) + 1;
  if (level + depth <= 6) return { file: parent.pf.file, line: parent.node.block.end, level };
  edits.push(addItem(parent, null, ref));
  return eof(ctx, parent.pf.file);
}

/**
 * Inserts `lines` at `slot`; a heading gets blank lines against non-blank neighbours, a bullet none (a blank line ends a
 * list). Neighbours are looked up past `gone`, the ranges removed by the same plan.
 */
function insert(ctx: Ctx, slot: Slot, lines: string[], gone: Edit[]): Edit {
  const all = ctx.files.get(slot.file)?.lines ?? [], within = (i: number) => gone.find(g => g.file === slot.file && g.start <= i && i < g.end);
  if ('level' in slot) {
    let prev = slot.line - 1, next = slot.line;
    for (let g; (g = within(prev));) prev = g.start - 1;
    for (let g; (g = within(next));) next = g.end;
    if (all[prev]?.trim()) lines = ['', ...lines];
    if (all[next]?.trim()) lines = [...lines, ''];
  }
  return { file: slot.file, start: slot.line, end: slot.line, lines };
}

/** Removal of a heading occurrence's whole section. */
const cutOut = ({ pf, node }: Occ): Edit => ({ file: pf.file, start: node.block.start, end: node.block.end, lines: [] });

/**
 * Removals of one file merged where they touch (so `applyEdits` never sees them overlap). Blank lines a removal leaves on
 * both sides (or one at the file's end) shrink to one, unless an insertion lands there (`at`: insertion lines of the file).
 */
function removals(pf: ParsedFile, rms: Edit[], at: number[]): Edit[] {
  const out: Edit[] = [], L = pf.lines;
  for (const r of [...rms].sort((a, b) => a.start - b.start)) {
    const last = out.at(-1);
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end); else out.push({ ...r });
  }
  out.forEach((r, i) => {
    if (!L[r.start - 1]?.trim() && r.end < (out[i + 1]?.start ?? L.length) && !L[r.end].trim() && !at.includes(r.end)) r.end++;
    else if (r.start > (out[i - 1]?.end ?? 0) && !L[r.start - 1].trim() && r.end === L.length && !at.includes(r.start)) r.start--;
  });
  return out;
}

/** Task merged with a tree node (the single, same-named task of its file): it moves as that node, file and folder. */
const nodeOf = (ctx: Ctx, id: string) => { const n = findNode(ctx.db.tree, fileStem(ctx.db.tasks[id].home.file)); return n?.task === id ? n : undefined; };

/** Occurrence of `sib` that makes it `parent`'s subtask (the Subtask edge's declaring list item or sub-heading), if any. */
function subOcc(ctx: Ctx, parent: string, sib: Task): Occ | undefined {
  const e = ctx.db.edges.find(e => e.type === SUBTASK && e.from === parent && e.to === sib.id);
  return e && ctx.occ.get(sib.id)!.find(s => [e.at, e.back].some(l => l?.file === s.pf.file && l.line === s.node.line));
}

/** Removes the list items declaring `parent`'s Subtask link to `id` (either side). */
function unref(ctx: Ctx, parent: string, id: string): Edit[] {
  const e = ctx.db.edges.find(e => e.type === SUBTASK && e.from === parent && e.to === id);
  if (!e || e.heading) return [];
  return [...ctx.occ.get(parent)!, ...ctx.occ.get(id)!]
    .filter(o => [e.at, e.back].some(l => l?.file === o.pf.file && l.line === o.node.line))
    .map(o => removeItem(o.pf, o.node));
}

/**
 * Lines of heading occurrence `o`'s block as a heading of `level`, title line first, trailing blank lines dropped: every
 * heading of the block (`pf.heads`, so fences and YAML comments are skipped) shifts by the same delta.
 */
function reshape({ pf, node }: Occ, level: number): string[] {
  let end = node.block.end;
  while (end > node.line + 1 && !pf.lines[end - 1].trim()) end--;
  const lines = pf.lines.slice(node.line, end).map(l => l.trim() ? l : ''), d = level - levelOf(node);
  for (const h of pf.heads) if (h.line >= node.line && h.line < end) lines[h.line - node.line] = '#'.repeat(h.level + d) + lines[h.line - node.line].slice(h.level);
  return lines;
}

/**
 * Moves a task's home heading block (properties, description, lists and nested subtasks go with it); references in other
 * lists stay. A task merged with a tree node moves as that node instead (`moveNode`).
 * Targets:
 * - `parent` (refused if it is the task or one of its descendants), with `sibling`: next to the sibling's occurrence that
 *   makes it `parent`'s subtask; without (or no such occurrence): the parent's last sub-heading (`subSlot`)
 * - `near` (a tree node, '' the root), with `sibling` (a top-level task there): next to the sibling's home; without: a
 *   level-1 heading at the end of the file `placeTask` picks
 * Next to a sibling's reference bullet, a reference takes the slot and the block becomes a level-1 heading at the end of
 * that file. All headings of the block shift by the same delta (refused past level 6). The rest of the subtree homed at
 * the top level of the old file follows into the new file (see below).
 * Edits: insertions in text order, then the removals, so `applyEdits` keeps an insertion at a removal's start in front
 * of it; an insertion strictly inside a removed block (moving into itself) is refused.
 */
function moveTask(ctx: Ctx, op: Extract<Op, { op: 'move' }>): Plan {
  const x = need(ctx, op.id);
  if (nodeOf(ctx, x.id)) return moveNode(ctx, op);
  const o = homeOcc(ctx, x), sub = subtree(ctx.db, x.id), depth = deepest(o) - levelOf(o.node);
  const sib = op.sibling !== undefined ? need(ctx, op.sibling) : undefined, edits: Edit[] = [];
  let slot: Slot, rmdir: string | undefined;

  // Target slot (a past-level-6 parent adds its reference to `edits`)
  if (op.parent !== undefined) {
    const p = need(ctx, op.parent);
    if (sub.has(p.id)) throw new Error(`Cannot move ${x.id} under itself`);
    const so = sib && subOcc(ctx, p.id, sib);
    slot = so ? beside(so, !!op.after) : subSlot(ctx, homeOcc(ctx, p), depth, refText(ctx.db.anchors, x), edits);
  } else if (sib) slot = beside(homeOcc(ctx, sib), !!op.after);
  else {
    const at = placeTask(ctx, op.near, x.title);
    slot = eof(ctx, checkPath(at.file, true));
    rmdir = at.rmdir;
  }

  // The block itself; a reference bullet slot takes a reference, and the block goes to the end of that file
  const adds: { slot: Slot; lines: string[] }[] = [];
  if ('bullet' in slot) {
    adds.push({ slot, lines: [slot.bullet + refText(ctx.db.anchors, x)] });
    slot = eof(ctx, slot.file);
  }
  if (depth + slot.level > 6) throw new Error(`${x.id} would need headings deeper than level 6`);
  adds.push({ slot, lines: reshape(o, slot.level) });

  // The rest of the subtree in the old file: descendants homed at its top level are shown only under the task (their parent
  // is in the same file); left behind in another file, they would turn into top-level tasks. They follow as level-1 headings
  const pf = o.pf, dest = slot.file, rms = [cutOut(o)];
  if (dest !== pf.file) for (const node of pf.roots) {
    if (node.kind !== 'heading' || node === o.node) continue;
    const t = ctx.db.tasks[taskId(node.type, node.title)];
    if (!sub.has(t.id) || t.home.file !== pf.file || t.home.line !== node.line) continue;
    adds.push({ slot: eof(ctx, dest), lines: reshape({ pf, node }, 1) });
    rms.push(cutOut({ pf, node }));
  }

  // Removals: never around an insertion
  const at = [...edits.map(e => ({ file: e.file, line: e.start })), ...adds.map(a => a.slot)].filter(p => p.file === pf.file).map(p => p.line);
  if (rms.some(r => at.some(l => r.start < l && l < r.end))) throw new Error(`Cannot move ${x.id} into itself`);
  const gone = removals(pf, rms, at);
  return { edits: [...edits, ...adds.map(a => insert(ctx, a.slot, a.lines, gone)), ...gone], id: x.id, rmdir, prune: true };
}

/**
 * Moves a tree node (its file and same-stem folder, so everything below it) by renames into a target node: `near` ('' the
 * root), or `parent`'s node (the node merged with that task, else its file's node). A target that is only a file gains its
 * folder. Refused: into itself or below, or a name taken by a file or folder there.
 * A node merged with a task also moves the task's Subtask link: off its old parent (`from`, the row it was dragged from,
 * else the task merged with its parent node) onto the new one (`parent`, else the task merged with the target node), next
 * to `sibling`'s item when given. Reordering under the same parent moves only the link. Link edits come before the renames
 * (`Plandown.apply` writes edits first), so they address the files where they are now.
 */
function moveNode(ctx: Ctx, op: Extract<Op, { op: 'move' }>): Plan {
  const n = op.id !== undefined ? nodeOf(ctx, need(ctx, op.id).id) : typeof op.path === 'string' ? findNode(ctx.db.tree, op.path) : undefined;
  if (!n) throw new Error(`No group or file "${String(op.path)}"`);
  const y = op.parent !== undefined ? need(ctx, op.parent) : undefined;
  const near = y ? (nodeOf(ctx, y.id) ?? findNode(ctx.db.tree, fileStem(y.home.file))!).path : op.near ?? '';
  if (typeof near !== 'string' || (near && !findNode(ctx.db.tree, near))) throw new Error(`No group or file "${String(near)}"`);
  if (near === n.path || near.startsWith(n.path + '/')) throw new Error(`Cannot move ${n.path} into itself`);
  const to = (near && near + '/') + baseName(n.path), edits: Edit[] = [];

  // The merged task's Subtask link: new item first (it may sit right where the old one is removed)
  if (n.task) {
    const x = ctx.db.tasks[n.task], up = dirOf(n.path).slice(0, -1);
    const old = op.from !== undefined ? need(ctx, op.from).id : up ? findNode(ctx.db.tree, up)?.task ?? undefined : undefined;
    const neu = y?.id ?? (near ? findNode(ctx.db.tree, near)!.task ?? undefined : undefined);
    if (neu && subtree(ctx.db, x.id).has(neu)) throw new Error(`Cannot move ${x.id} under itself`);
    if (old !== neu || (neu && op.sibling !== undefined)) {
      const linked = neu !== undefined && neu !== old && ctx.db.edges.some(e => e.type === SUBTASK && e.from === neu && e.to === x.id);
      if (neu && !linked) {
        const so = op.sibling !== undefined ? subOcc(ctx, neu, need(ctx, op.sibling)) : undefined;
        if (so?.node.kind === 'bullet') {
          const at = op.after ? so.node.block.end : so.node.block.start;
          edits.push({ file: so.pf.file, start: at, end: at, lines: [so.node.list!.bullet + refText(ctx.db.anchors, x)] });
        }
        else edits.push(addItem(homeOcc(ctx, ctx.db.tasks[neu]), null, refText(ctx.db.anchors, x)));
      }
      if (old) edits.push(...unref(ctx, old, x.id));
    }
  }

  // The renames, unless the node already sits in the target
  if (to === n.path) {
    if (!edits.length) throw new Error(`${n.path} is already there`);
    return { edits, id: n.task ?? to };
  }
  if (ctx.db.folders.includes(to) || ctx.db.files.some(f => fileStem(f) === to)) throw new Error(`Cannot move ${n.path}: ${to} already exists`);
  const moves = [...n.file ? [{ from: n.file, to: checkPath(to + n.file.slice(n.path.length), true) }] : [], ...n.folder ? [{ from: n.path, to: checkPath(to, false) }] : []];
  return { edits, id: n.task ?? to, moves, mkdir: near && !ctx.db.folders.includes(near) ? near : undefined };
}

/**
 * Adds `to` to `from`'s list of link `type`: next to `sibling`'s item in such a list when given (before it, or `after`),
 * else at the end of the home's list. Reordering: when `from` already declares the link with an item in such a list and
 * `sibling` is given, that item (nested content included) moves next to `sibling`'s instead, re-indented and re-marked
 * as the target list's items.
 */
function link(ctx: Ctx, op: Extract<Op, { op: 'link' }>): Plan {
  const a = need(ctx, op.from), b = need(ctx, op.to), type = op.type;
  if (a.id === b.id) throw new Error('A task cannot link to itself');
  if (typeof type !== 'string') throw new Error('Link type must be a string');
  const links = ctx.db.format.types[a.type]?.links ?? {};
  if (type !== SUBTASK && type !== PARENT && !Object.hasOwn(links, type))
    throw new Error(`[${a.type}] has no link type "${type}"; it has ${[SUBTASK, PARENT, ...Object.keys(links)].join(', ')}`);
  if (type !== SUBTASK && type !== PARENT && !(b.type in links[type]))
    throw new Error(`Link "${type}" of [${a.type}] cannot target [${b.type}]`);

  // Items of `from`'s lists of this type (Subtask: unlabeled ones too), wherever `from` occurs
  const lists = ctx.occ.get(a.id)!.flatMap(o => o.node.lists).filter(l => (l.label ?? SUBTASK) === type);
  const item = (t: Task) => ctx.occ.get(t.id)!.find(o => o.node.kind === 'bullet' && lists.includes(o.node.list!));
  const sib = op.sibling !== undefined ? need(ctx, op.sibling) : undefined, so = sib && item(sib), at = so && (op.after ? so.node.block.end : so.node.block.start);
  const own = sib && item(b);
  if (own && so) {
    if (own === so) throw new Error(`${b.id} is already there`);
    const ol = own.node.list!, nl = so.node.list!, d = indentOf(nl.bullet) - indentOf(ol.bullet);
    let end = own.node.block.end;
    while (end > own.node.line + 1 && !own.pf.lines[end - 1].trim()) end--;
    const lines = own.pf.lines.slice(own.node.line, end).map((l, i) =>
      i === 0 ? nl.bullet + l.replace(BULLET, '$4') : d >= 0 ? ' '.repeat(d) + l : l.slice(Math.min(-d, indentOf(l))));
    // Insertion first: at the removal's start it stays in front of it (`applyEdits` sorts ties by order)
    return { edits: [{ file: so.pf.file, start: at!, end: at!, lines }, removeItem(own.pf, own.node)], id: a.id };
  }
  if (ctx.db.edges.some(e => (e.from === a.id && e.to === b.id && e.type === type) || (e.from === b.id && e.to === a.id && e.reverse === type)))
    throw new Error('These tasks are already linked that way');
  return {
    edits: [so ? { file: so.pf.file, start: at!, end: at!, lines: [so.node.list!.bullet + refText(ctx.db.anchors, b)] } : addItem(homeOcc(ctx, a), type === SUBTASK ? null : type, refText(ctx.db.anchors, b))],
    id: a.id,
  };
}

function unlink(ctx: Ctx, op: Extract<Op, { op: 'unlink' }>): Plan {
  const e = ctx.db.edges.find(e => (e.from === op.from && e.type === op.type && e.to === op.to) || (e.to === op.from && e.reverse === op.type && e.from === op.to));
  if (!e) throw new Error('No such link');
  if (e.heading) throw new Error('This link comes from heading nesting; move the heading in the file instead');
  // `op.from`'s own declaration: `at` when it is the edge's `from`, else `back`; without one, the other side's (`at`)
  const at = e.from !== op.from && e.back || e.at;
  const o = [...ctx.occ.get(e.from)!, ...ctx.occ.get(e.to)!].find(o => o.pf.file === at.file && o.node.line === at.line)!;
  return { edits: [removeItem(o.pf, o.node)], id: op.from };
}

/**
 * Timer: the `timer` role's property holds the running timer, so it survives restarts and is shared by every front end.
 * `stop` adds the elapsed time to the `spent` role's property; `lap` adds it too but restarts the timer at `now`; `log`
 * adds `hours` with or without a timer. A type lacking a role the op touches refuses it.
 */
function timer(ctx: Ctx, op: Extract<Op, { op: 'start' | 'stop' | 'lap' | 'log' }>, now: Date): Plan {
  const t = need(ctx, op.id), props = { ...t.props }, roles = ctx.db.format.types[t.type]?.roles ?? {};
  const { timer: tk, spent: sk } = roles;
  if (op.op !== 'log' && !tk) throw new Error(`[${t.type}] has no property with the "timer" role`);
  if (op.op !== 'start' && !sk) throw new Error(`[${t.type}] has no property with the "spent" role`);
  const started = tk ? Date.parse(String(props[tk] ?? '')) : NaN;
  if (op.op === 'start') {
    if (!isNaN(started)) throw new Error('Timer is already running');
    props[tk!] = now.toISOString();
  } else {
    if (op.op !== 'log' && isNaN(started)) throw new Error('No running timer');
    // `hours` arrives from untrusted clients; a negative one corrects earlier entries
    if (op.op === 'log' && !(typeof op.hours === 'number' && Number.isFinite(op.hours))) throw new Error('Hours must be a number');
    const spent = typeof props[sk!] === 'number' && Number.isFinite(props[sk!]) ? props[sk!] as number : 0;
    const add = op.op === 'log' ? op.hours : Math.max(0, now.getTime() - started) / 36e5;
    const total = Math.round((spent + add) * 100) / 100;
    if (total < 0) throw new Error('Spent time cannot become negative');
    props[sk!] = total;
    if (op.op === 'stop') delete props[tk!];
    else if (op.op === 'lap') props[tk!] = now.toISOString();
  }
  return update(ctx, { op: 'update', id: t.id, props });
}

/** Plan of `op`, plus the pending `#id` fixes of every file it edits anyway (`Ctx.fixes`), unless it rewrites their lines itself. */
export function plan(ctx: Ctx, op: Op, now = new Date()): Plan {
  const p = planOp(ctx, op, now);
  const extra = ctx.fixes.filter(f => p.edits.some(e => e.file === f.file) && !p.edits.some(e => e.file === f.file && e.start < f.end && f.start < e.end));
  return extra.length ? { ...p, edits: [...p.edits, ...extra] } : p;
}

function planOp(ctx: Ctx, op: Op, now: Date): Plan {
  switch (op?.op) {
    case 'update': return update(ctx, op);
    case 'create': return create(ctx, op);
    case 'group': return group(ctx, op);
    case 'delete': return remove(ctx, op);
    case 'move': return op.path !== undefined ? moveNode(ctx, op) : moveTask(ctx, op);
    case 'link': return link(ctx, op);
    case 'unlink': return unlink(ctx, op);
    case 'start': case 'stop': case 'lap': case 'log': return timer(ctx, op, now);
    default: throw new Error(`Unknown operation ${JSON.stringify((op as { op?: unknown })?.op)}`);
  }
}

/** Applies one file's edits bottom-up so earlier line numbers stay valid; equal starts apply the later edit first. */
export function applyEdits(lines: string[], edits: Edit[]): string[] {
  const out = [...lines], sorted = edits.map((e, i) => ({ e, i })).sort((x, y) => x.e.start - y.e.start || x.i - y.i);
  for (let k = 1; k < sorted.length; k++)
    if (sorted[k - 1].e.end > sorted[k].e.start) throw new Error('Internal error: overlapping edits');
  for (const { e } of sorted.reverse()) out.splice(e.start, e.end - e.start, ...e.lines);
  return out;
}
