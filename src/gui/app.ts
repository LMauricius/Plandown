/**
 * Plandown GUI: task tree and editor, link graph and time view. Plain DOM, no framework.
 * Talks to the library only through `api`, so a VSCode webview can swap the transport.
 */
import type { Db, Edge, Task } from '../db.js';
import type { Op } from '../edit.js';
import type { OpenTarget } from '../host.js';
import type { PropSchema, Role } from '../format.js';
import type { TreeNode } from '../tree.js';
import { byAnchor, resolveLink, type Target } from './links.js';
import { mdEditor } from './mdedit.js';
import { appear, show, still } from './motion.js';

const SUBTASK = 'Subtask';

// ---- Transport ----

/** Defined only inside a VSCode webview. */
declare function acquireVsCodeApi(): { postMessage(m: unknown): void; setState(s: unknown): void; getState(): any };
const vs = typeof acquireVsCodeApi === 'function' ? acquireVsCodeApi() : null;

/**
 * Tab mode (VSCode): the host picks one view (`task`, `node`, `graph` or `time`) in `<body data-view>`; the page has no header,
 * no navigation sidebar and no routing, and links to other tasks open their own tabs.
 */
const embed = document.body.dataset.view;

/** Webview requests carry an id that the host's reply echoes; `changed` is the host's only unrequested message. */
const waiting = new Map<number, (r: any) => void>();
let rid = 0, onChanged = () => {};
const ask = (m: object) => new Promise<any>(ok => { waiting.set(++rid, ok); vs!.postMessage({ ...m, rid }); });
if (vs) addEventListener('message', (e: MessageEvent) => {
  if (e.data.t === 'changed') return onChanged();
  waiting.get(e.data.rid)?.(e.data);
  waiting.delete(e.data.rid);
});

/** Transport: HTTP for the standalone server, postMessage to the extension host inside VSCode (same replies). */
const api = vs ? {
  state: async (): Promise<Db> => (await ask({ t: 'state' })).db,
  bases: async (): Promise<string[]> => JSON.parse(document.body.dataset.bases ?? '[]'),
  op: (op: Op): Promise<{ id?: string; db: Db; error?: string }> => ask({ t: 'op', op }),
  subscribe(cb: () => void) { onChanged = cb; },
  focus(_f: { view?: OpenTarget; selection: Target[] }) {},   // the extension reads its own tree and tabs
} : {
  state: async (): Promise<Db> => (await fetch('api/state')).json(),
  bases: async (): Promise<string[]> => { try { return await (await fetch('api/bases')).json(); } catch { return []; } },
  async op(op: Op): Promise<{ id?: string; db: Db; error?: string }> {
    const r = await fetch('api/op', { method: 'POST', headers: { 'content-type': 'application/json', 'x-plandown': '1' }, body: JSON.stringify(op) });
    return r.json();
  },
  subscribe(cb: () => void) { new EventSource('api/events').onmessage = cb; },
  focus(f: { view?: OpenTarget; selection: Target[] }) {
    fetch('api/focus', { method: 'POST', headers: { 'content-type': 'application/json', 'x-plandown': '1' }, body: JSON.stringify(f) }).catch(() => {});
  },
};

// ---- Helpers ----

/**
 * Element builder. Children are appended before properties are set (a select's `value` needs its options).
 * Strings become text nodes: task data is never parsed as HTML.
 */
function h<K extends keyof HTMLElementTagNameMap>(tag: K, props: Record<string, unknown> = {}, ...kids: (Node | string | null | undefined | false)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  el.append(...kids.filter((k): k is Node | string => k != null && k !== false));
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v as EventListener);
    else if (k === 'list' || k.startsWith('data-')) el.setAttribute(k, String(v));
    else (el as unknown as Record<string, unknown>)[k] = v;
  }
  return el;
}

/** SVG element builder (attributes only; SVG has no reflected properties worth using). */
function s(tag: string, attrs: Record<string, string | number>, ...kids: (Node | string)[]): SVGElement {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  el.append(...kids);
  return el;
}

/** Stroke icons on a 16px grid, drawn in `currentColor`: inline paths keep the GUI free of dependencies and requests. */
const ICONS = {
  list: 'M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01',
  graph: 'M1.5 2.5h4v3h-4zM10.5 6.5h4v3h-4zM1.5 10.5h4v3h-4zM5.5 4h1a1 1 0 0 1 1 1v6a1 1 0 0 1-1 1h-1M7.5 8h3',
  clock: 'M8 2a6 6 0 1 0 0 12A6 6 0 1 0 8 2zM8 5v3l2 1.5',
  alert: 'M8 2l6.5 11.5h-13zM8 6.5v3M8 11.5h.01',
  plus: 'M8 3v10M3 8h10',
  folderPlus: 'M1.5 3.5h4.5l1.5 2h7v7h-13zM8 7.5v4M6 9.5h4',
  check: 'M3 8.5l3 3 7-7',
  undo: 'M5.5 3.5l-3 3 3 3M2.5 6.5h7a3.5 3.5 0 0 1 0 7H7',
  play: 'M5 3l8 5-8 5z',
  stop: 'M4 4h8v8H4z',
  link: 'M6.5 9.5l3-3M7 4.5l1-1a2.8 2.8 0 0 1 4 4l-1 1M9 11.5l-1 1a2.8 2.8 0 0 1-4-4l1-1',
  x: 'M4 4l8 8M12 4l-8 8',
  unlink: 'M7 4.5l1-1a2.8 2.8 0 0 1 4 4l-1 1M9 11.5l-1 1a2.8 2.8 0 0 1-4-4l1-1M2 2l2.5 2.5M14 14l-2.5-2.5',
  trash: 'M2.5 4h11M6 4V2.5h4V4M4 4l.7 9.5h6.6L12 4M6.5 6.5v4.5M9.5 6.5v4.5',
  left: 'M10 3L5 8l5 5',
  right: 'M6 3l5 5-5 5',
  copy: 'M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3',
};
const icon = (n: keyof typeof ICONS) => s('svg', { class: 'ico', viewBox: '0 0 16 16', 'aria-hidden': 'true' }, s('path', { d: ICONS[n] }));

/** Layout changes (navigation, sidebar collapse, op results) morph from the old layout through a view transition, where supported. */
const transition = (f: () => void) => { if (document.startViewTransition && !still()) document.startViewTransition(f); else f(); };

const $ = (id: string) => document.getElementById(id)!;
/** Last segment of a `/`-separated tree path (the GUI loads no library code, so not `tree.ts`'s `baseName`). */
const base = (path: string) => path.slice(path.lastIndexOf('/') + 1);
/** Tree node by path, descending only into the node whose path prefixes it. */
const findNode = (list: TreeNode[], path: string): TreeNode | undefined => {
  for (const n of list) if (n.path === path) return n; else if (path.startsWith(n.path + '/')) return findNode(n.kids, path);
};
/** Tree node path of a task file (tree.ts's `fileStem`). */
const stem = (file: string) => file.replace(/(\.plandown)?\.md$/, '');
const hours = (v: number) => String(Math.round(v * 100) / 100);
const clock = (ms: number) => { const t = Math.floor(ms / 1000); return [t / 3600, (t / 60) % 60, t % 60].map(x => String(Math.floor(x)).padStart(2, '0')).join(':'); };
/** Property of `t`'s type playing `role`; undefined when the type lacks the role, which hides its controls. */
const roleKey = (t: Task, role: Role) => db.format.types[t.type]?.roles[role];
/** Value of `t`'s `role` property (format.ts `roleValue`, which the GUI cannot import: it imports types only). */
const roleVal = (t: Task, role: Role) => { const k = roleKey(t, role); return k === undefined ? undefined : t.props[k]; };
const isDone = (t: Task) => roleVal(t, 'done') === true;
/** The timer ops need both roles: the timer property and the spent one its time goes to. */
const hasTimer = (t: Task) => !!roleKey(t, 'timer') && !!roleKey(t, 'spent');
/** Start of `t`'s running timer in ms, NaN when none runs (or its value is malformed, which the timer ops treat alike). */
const startedAt = (t: Task) => Date.parse(String(roleVal(t, 'timer') ?? ''));
const trunc = (t: string, n: number) => t.length > n ? t.slice(0, n - 1) + '…' : t;
/** Color per link type: golden-angle hues over the format's link types keep colors distinct and stable. */
const hue = (t: string) => {
  const i = [SUBTASK, ...new Set(Object.values(db.format.types).flatMap(x => Object.keys(x.links)))].indexOf(t);
  return i < 0 ? 'gray' : `hsl(${(30 + i * 137.5) % 360} 65% 50%)`;
};

/** Engines without relative colors (pre Chromium 119, Firefox 128, Safari 18) would void the whole mix, so `typed` falls back to the raw color. */
const relColors = CSS.supports('color', 'color-mix(in oklch, red, oklch(from red l none none))');

/**
 * Gives `el` its task type's color as `--c` (read by buttons and bubbles); colors the browser rejects are ignored.
 * Lightness is pulled 66% of the way to the uncolored look (`--base`, CSS): mixing with a gray of `--base`'s lightness whose
 * hue and chroma are `none` (missing) averages only the lightness and keeps the type's hue and chroma.
 */
function typed<T extends HTMLElement>(el: T, type: string): T {
  const c = db.format.types[type]?.color;
  if (c && CSS.supports('color', c)) el.style.setProperty('--c', relColors ? `color-mix(in oklch, ${c}, oklch(from var(--base) l none none) 66%)` : c);
  return el;
}
/** Type bubble; the label after its first character sits in `.rest`, so the nav pane can collapse it to an initial (CSS). */
const badge = (type: string) => { const [c = '', ...rest] = type; return typed(h('span', { className: 'badge' }, c, h('span', { className: 'rest' }, rest.join(''))), type); };

let toastTimer:ReturnType<typeof setTimeout> | undefined;
function toast(msg: string) {
  const t = $('toast');
  t.textContent = msg;
  show(t, true);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => show(t, false), 5000);
}

/**
 * Depth-first over Subtask links from `roots`, or else from tasks without a parent. A task seen before is listed again
 * but not expanded, which keeps shared subtasks and cycles linear; without `roots`, tasks only reachable through a cycle come last.
 * `seen`: tasks already expanded above the roots.
 */
function walk(visit: (t: Task, depth: number) => void, roots?: string[], depth = 0, seen = new Set<string>()) {
  const kids = new Map<string, string[]>(), hasParent = new Set<string>();
  for (const e of db.edges) if (e.type === SUBTASK) { kids.set(e.from, [...kids.get(e.from) ?? [], e.to]); hasParent.add(e.to); }
  const go = (id: string, d: number) => {
    visit(db.tasks[id], d);
    if (seen.has(id)) return;
    seen.add(id);
    for (const c of kids.get(id) ?? []) go(c, d + 1);
  };
  if (roots) return roots.forEach(id => go(id, depth));
  for (const id in db.tasks) if (!hasParent.has(id)) go(id, 0);
  for (const id in db.tasks) if (!seen.has(id)) go(id, 0);
}

/** One row of a tree outline: a task (`merged`: the node it stands for) or an unmerged node, under node path `near`. */
interface Entry { key: string; depth: number; near: string; t?: Task; n?: TreeNode; merged?: TreeNode }

/** `roots` of node `n` with their subtasks (see `walk`), keyed `near\0id` like the sidebar rows. */
const taskEntries = (n: TreeNode, roots: string[], depth: number, out: Entry[], seen?: Set<string>) =>
  walk((t, d) => out.push({ key: `${n.path}\0${t.id}`, depth: d, near: n.path, t, merged: n.task === t.id && d === depth ? n : undefined }), roots, depth, seen);

/** Outline of `nodes` in tree order: each node's row (or its merged task), its task rows with subtasks, then its child nodes. */
function outline(nodes: TreeNode[], depth = 0, out: Entry[] = []): Entry[] {
  for (const n of nodes) {
    out.push(n.task ? { key: `${n.path}\0${n.task}`, depth, near: n.path, t: db.tasks[n.task], merged: n } : { key: n.path + '\0', depth, near: n.path, n });
    taskEntries(n, n.tasks, depth + 1, out, new Set(n.task ? [n.task] : []));
    outline(n.kids, depth + 1, out);
  }
  return out;
}

/** Entries not inside a collapsed one (`closed`), each telling whether it has children (the next entry is deeper). */
function visible(all: Entry[], closed: (key: string) => boolean): { e: Entry; kids: boolean }[] {
  const out: { e: Entry; kids: boolean }[] = [];
  let hide = Infinity;   // depth of the collapsed entry being skipped
  all.forEach((e, i) => {
    if (e.depth > hide) return;
    hide = closed(e.key) ? e.depth : Infinity;
    out.push({ e, kids: (all[i + 1]?.depth ?? -1) > e.depth });
  });
  return out;
}

/**
 * Drops the stored keys (`fold`) of rows inside node path `under` (`''`: everywhere) that `all` no longer holds or that
 * lost their children: only branches have a state to store. The `under` node's own row is not in its page (it belongs
 * to the parent's page), so its key stays.
 */
function prune(all: Entry[], fold: Set<string> | Map<string, boolean>, under = '') {
  const branches = new Set(all.filter((e, i) => (all[i + 1]?.depth ?? -1) > e.depth).map(e => e.key));
  for (const k of fold.keys()) {
    const near = k.slice(0, k.indexOf('\0'));
    if (!branches.has(k) && k !== under + '\0' && (!under || near === under || near.startsWith(under + '/'))) fold.delete(k);
  }
}

// ---- State ----

let db: Db;
let sel: string | null = null;
let node: string | null = null;   // path of the group or file page shown instead of a task (never both)
let tab: 'Tasks' | 'Graph' | 'Time' = 'Tasks';
let filter = '';
let showSubtasks = false;
let dirty = false;          // the editor form has unsaved changes; refreshes keep the form element
let formBundle: Form | null = null, formFor = '';
let currentSubmit: (() => void) | null = null;   // bound to whichever form is live, so Ctrl+S works from the sidebar too
/** Side panes: the navigation tree (left) and the task's properties (right). */
interface Pane { width: number; collapsed: boolean }
const panes: Record<'nav' | 'props', Pane> = { nav: { width: 340, collapsed: false }, props: { width: 280, collapsed: false } };
// Collapsed panes survive reloads within the browser session (saved by `render`)
try { for (const k of (sessionStorage.getItem('plandown-collapsed') ?? '').split(',')) if (Object.hasOwn(panes, k)) panes[k as keyof typeof panes].collapsed = true; } catch { /* not persisted */ }
let revealedLinkKinds = new Set<string>();        // link types the user opened an empty list for, this task only
// Tree selection, apart from navigation (`sel`): the picked rows' keys (Ctrl and Shift clicks pick several) and the anchor,
// the row clicked last, which Shift ranges start from and whose tree node new groups and tasks go near ('' : root)
let pick: { key: string; near: string } | null = null;
let picks = new Set<string>();
/** Picks one row, or none, as a plain click does. */
const pickOne = (p: typeof pick) => { pick = p; picks = new Set(p ? [p.key] : []); };
let pickSel = true;                                               // the first tree build picks the row of `sel` (the page's URL)
let adding: { type: string | null; text: string } | null = null;   // open "create" row; type null: a group
let focusAdd = false;                                             // focus the create row once it is built
/**
 * Outline row states by key. `nav`: the sidebar rows the user set (true: expanded, false: collapsed); the rest are collapsed,
 * except, while their page is shown, the unset branches above the current row (see `fillTree`). `page`: the group pages'
 * collapsed rows (their keys hold node paths, so pages share one set). The browser keeps both and the sidebar's scroll offsets
 * (`[top, left]`) per tab session (saved on `pagehide`); a VSCode tab keeps its page set in its webview state (saved by
 * `render`). `prune` keeps only keys of existing branches.
 */
const folds = { nav: new Map<string, boolean>(), page: new Set<string>() };
let navScroll = [0, 0];
try {
  const ui = (embed ? vs!.getState() : JSON.parse(sessionStorage.getItem('plandown-ui') ?? 'null')) ?? {};
  folds.nav = new Map(ui.nav); folds.page = new Set(ui.page); if (ui.scroll) navScroll = [...ui.scroll].map(Number);
} catch { /* not persisted, or malformed */ }
/** Stored UI state without defaults (empty sets, no scroll): JSON drops the undefined fields. */
const uiState = () => ({ nav: folds.nav.size ? [...folds.nav] : undefined, page: folds.page.size ? [...folds.page] : undefined, scroll: navScroll.some(Boolean) ? navScroll : undefined });
if (!embed) addEventListener('pagehide', () => {
  try {
    const ui = JSON.stringify(uiState());
    if (ui === '{}') sessionStorage.removeItem('plandown-ui'); else sessionStorage.setItem('plandown-ui', ui);
  } catch { /* not persisted */ }
});

/**
 * Runs an operation, adopts the returned state and tells whether it succeeded. Only editor saves clear `dirty`;
 * only saves and top-level creates move the selection; a new group becomes the picked tree node.
 */
async function run(op: Op, fromEditor = false): Promise<boolean> {
  let ok = false;
  try {
    const r = await api.op(op);
    db = r.db;
    if (r.error) toast(r.error);
    else {
      ok = true;
      if (fromEditor) dirty = false;
      if (op.op === 'delete' && op.id === sel) { sel = null; dirty = false; }
      else if ((op.op === 'group' || (op.op === 'move' && op.path !== undefined)) && r.id && !db.tasks[r.id]) {
        // A moved node takes its open page (or one below it) along
        if (op.op === 'move' && node !== null && (node === op.path || node.startsWith(op.path + '/'))) node = r.id + node.slice(op.path!.length);
        pickOne({ key: r.id + '\0', near: r.id });
      } else if (r.id && db.tasks[r.id] && !dirty && (fromEditor || op.op === 'move' || (op.op === 'create' && !op.parent))) {
        sel = r.id;
        node = null;
        // A moved task is picked and revealed at its new row
        if (op.op === 'move') pickSel = true;
      }
    }
  } catch (e) {
    toast((e as Error).message);
  }
  transition(render);
  return ok;
}

/** Click handler running `f` for plain clicks only; modified clicks (new tab or window) stay with the browser, as middle clicks do. */
const inApp = (f: () => void) => (e: MouseEvent) => { if (e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return; e.preventDefault(); f(); };

/**
 * Link to a task's view: a real `href` gives it the browser's link controls; plain clicks `select` in-app (or run
 * `props.onclick`). `data-id` serves middle clicks inside VSCode (see below).
 */
const taskLink = (id: string, props: Record<string, unknown>, ...kids: (Node | string | null)[]) =>
  h('a', { href: db.tasks[id] && viewUrl(db.tasks[id]), 'data-id': id, onclick: inApp(() => select(id)), ...props }, ...kids);

/**
 * Reference to a task wherever one is mentioned outside the tree (link lists, Time tab, header timers): a chip in the
 * type's color opening with its type bubble, then the title and `extra`. A link to a missing task shows its raw id.
 */
const taskRef = (id: string, ...extra: (Node | string | null)[]) => {
  const t = db.tasks[id];
  return typed(taskLink(id, { className: `ref${t && isDone(t) ? ' done' : ''}`, title: id },
    badge(t?.type ?? ''), titleSpan(t?.title ?? id), ...extra), t?.type ?? '');
};

/** Title of a reference; `--len` (its length) lets list tables keep it to a few lines (CSS). */
function titleSpan(s: string): HTMLElement {
  const e = h('span', { className: 'title' }, s);
  e.style.setProperty('--len', String(s.length));
  return e;
}

/** Sets one property merged onto the latest state, so concurrent file edits survive; undefined removes it. */
/** Properties of `type` shown as plain fields: the done and timer roles have their own controls (checkbox, timer). */
function fieldSchema(type: string): Record<string, PropSchema> {
  const { props = {}, roles = {} } = db.format.types[type] ?? {};
  return Object.fromEntries(Object.entries(props).filter(([k]) => k !== roles.done && k !== roles.timer));
}
const setProp = (id: string, k: string, v: unknown) => run({ op: 'update', id, props: { ...db.tasks[id].props, [k]: v } });
/** Done checkbox committing on change; null when `t`'s type has no done role. */
const doneBox = (t: Task, attrs: Record<string, unknown> = {}) => {
  const k = roleKey(t, 'done');
  if (!k) return null;
  const cb: HTMLInputElement = h('input', { type: 'checkbox', checked: isDone(t), title: 'Done', onchange: () => setProp(t.id, k, cb.checked || undefined), ...attrs });
  return cb;
};

// A webview has no browser tabs: inside VSCode a middle click on a task link asks for a pinned tab (not a preview one)
if (embed) document.addEventListener('auxclick', e => {
  const a = (e.target as Element).closest<HTMLElement>('a[data-id], a[data-node]');
  if (e.button === 1 && a) { e.preventDefault(); vs!.postMessage(a.dataset.id ? { t: 'open', id: a.dataset.id, pin: true } : { t: 'openNode', path: a.dataset.node, pin: true }); }
});

/** Navigates to a task; returns false (without rendering) when unsaved edits block it. */
function select(id: string): boolean {
  if (embed) { if (id !== sel) vs!.postMessage({ t: 'open', id }); return true; }
  if (dirty && id !== sel) { toast('Save or revert your changes first'); return false; }
  if (id !== sel) revealedLinkKinds = new Set();
  sel = id;
  node = null;
  tab = 'Tasks';
  go();
  return true;
}

/**
 * On-disk target of a task (`id`) or tree node (`path`), relative to the database folder: the task's file when it is
 * merged with it (the tree's file node), else the file plus `#<fragment>` (its section); a node's file, else its folder.
 * Kept equal to the extension's `linkOf`, which makes it relative to the workspace folder instead.
 */
function diskLink(to: { id: string } | { path: string }): string | undefined {
  if ('path' in to) { const n = findNode(db.tree, to.path); return n && (n.file ?? n.path); }
  const t = db.tasks[to.id];
  return t && (findNode(db.tree, t.home.file.replace(/(\.plandown)?\.md$/, ''))?.task === t.id ? t.home.file : `${t.home.file}#${t.fragment}`);
}

/**
 * Button copying `diskLink`; inside VSCode the host copies it (relative to the workspace folder, see the extension's
 * `linkOf`). `label` adds the text (the collapsed sidebar hides it). The icon turns into a check for a moment.
 */
function copyButton(to: { id: string } | { path: string }, label = false): HTMLButtonElement {
  const ico = (n: 'check' | 'copy') => { b.firstElementChild!.replaceWith(icon(n)); appear(b); };
  const done = () => { ico('check'); setTimeout(() => ico('copy'), 1500); };
  const b = h('button', {
    type: 'button', className: 'neutral', title: 'Copy link', onclick: async () => {
      if (vs) return (await ask({ t: 'copy', ...to })).link ? done() : toast('Cannot copy this link');
      const link = diskLink(to);
      if (!link) return toast('This task no longer exists');
      navigator.clipboard.writeText(link).then(done, () => toast('Cannot access the clipboard'));
    },
  }, icon('copy'), label && h('span', {}, 'Copy link'));
  return b;
}

/** Navigates to a group or file page, as `select` does to a task. */
function selectNode(path: string): boolean {
  if (embed) { if (path !== node) vs!.postMessage({ t: 'openNode', path }); return true; }
  if (dirty) { toast('Save or revert your changes first'); return false; }
  sel = null;
  node = path;
  tab = 'Tasks';
  go();
  return true;
}

/** Link to a group or file page; `data-node` serves middle clicks inside VSCode, as `data-id` for tasks. */
const nodeLink = (n: TreeNode, props: Record<string, unknown>, ...kids: (Node | string | null)[]) =>
  h('a', { href: nodeUrl(n.path), 'data-node': n.path, title: n.file ?? n.path + '/', onclick: inApp(() => selectNode(n.path)), ...props }, ...kids);

// ---- Routing ----

const viewUrl = (t: Task) => '/view/' + encodeURIComponent(t.anchor);
const nodeUrl = (path: string) => '/group/' + path.split('/').map(encodeURIComponent).join('/');

/** Path naming the current view: `/view/<id>` (selected task), `/group/<path>` (group or file page), `/graph`, `/time`, or `/`. */
function url(): string {
  if (tab !== 'Tasks') return '/' + tab.toLowerCase();
  if (node !== null) return nodeUrl(node);
  const t = sel ? db.tasks[sel] : undefined;
  return t ? viewUrl(t) : '/';
}

/** The view `location` names. `sel` and `node` are absent for tab paths, which keep the current selection. */
function route(p = location.pathname): { tab: typeof tab; sel?: string | null; node?: string | null } {
  const m = /^\/view\/([^/]+)$/.exec(p), g = /^\/group\/(.+)$/.exec(p);
  if (p === '/graph') return { tab: 'Graph' };
  if (p === '/time') return { tab: 'Time' };
  let a = '', path: string | null = null;
  try { a = m ? decodeURIComponent(m[1]) : ''; path = g && g[1].split('/').map(decodeURIComponent).join('/'); } catch { /* malformed %-escape: no task */ }
  return { tab: 'Tasks', sel: a ? byAnchor(db, a) ?? null : null, node: path };
}

/** User navigation adds a history entry; state changes from data (renames, deletes, refreshes) only replace it in `render`. */
function go() {
  if (!embed && url() !== location.pathname) history.pushState(null, '', url());
  transition(render);
}

/** Back/forward. Unsaved edits block leaving the task, as `select` does, by restoring the URL. */
addEventListener('popstate', () => {
  const r = route();
  if (r.sel !== undefined && (r.sel !== sel || r.node !== node)) {
    if (dirty) { toast('Save or revert your changes first'); history.pushState(null, '', url()); return; }
    sel = r.sel;
    node = r.node!;
    revealedLinkKinds = new Set();
  }
  tab = r.tab;
  transition(render);
});

document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); if (dirty) currentSubmit?.(); }
});

// ---- Zoom ----

/**
 * Ctrl+wheel zoom in VSCode tabs (a webview has no page zoom of its own; a browser does). CSS `zoom` on <html>, kept per
 * tab in its webview state (saved by `render`). Exponential in `deltaY`, so a mouse notch and a touchpad pinch both feel right.
 */
let zoom = 1;
if (embed) {
  try { zoom = Number(vs!.getState()?.zoom) || 1; } catch { /* default */ }
  document.documentElement.style.zoom = String(zoom);
  addEventListener('wheel', e => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    zoom = Math.min(3, Math.max(.5, zoom * Math.exp(-e.deltaY * .0015)));
    document.documentElement.style.zoom = String(zoom);
    vs!.setState({ ...vs!.getState(), zoom });
  }, { passive: false });
}

// ---- Theme ----

/** Cycles auto → light → dark. Stored per browser; storage may throw (private mode), so it only ever degrades to auto. */
const THEMES = ['auto', 'light', 'dark'] as const, THEME_ICON = { auto: '◐', light: '☀', dark: '☾' };
function applyTheme(t: typeof THEMES[number]) {
  if (t === 'auto') delete document.documentElement.dataset.theme; else document.documentElement.dataset.theme = t;
  const b = $('theme');
  b.textContent = THEME_ICON[t];
  b.title = `Theme: ${t}`;
  b.onclick = () => {
    const next = THEMES[(THEMES.indexOf(t) + 1) % THEMES.length];
    try { localStorage.setItem('plandown-theme', next); } catch { /* not persisted */ }
    applyTheme(next);
  };
}
if (embed) {
  // VSCode marks its theme kind on <body> and changes it live; `light-dark()` fallbacks follow it
  const sync = () => { document.documentElement.dataset.theme = /\bvscode(-high-contrast)?-light\b/.test(document.body.className) ? 'light' : 'dark'; };
  sync();
  new MutationObserver(sync).observe(document.body, { attributes: true, attributeFilter: ['class'] });
} else {
  let savedTheme: string | null = null;
  try { savedTheme = localStorage.getItem('plandown-theme'); } catch { /* auto */ }
  applyTheme(THEMES.find(t => t === savedTheme) ?? 'auto');
}

// ---- Header ----

function header() {
  const tabIcon = { Tasks: 'list', Graph: 'graph', Time: 'clock' } as const;
  $('tabs').replaceChildren(...(['Tasks', 'Graph', 'Time'] as const).map(n => h('button', { className: n === tab ? 'on' : '', onclick: () => { tab = n; go(); } }, icon(tabIcon[n]), n)));
  $('timers').replaceChildren(...Object.values(db.tasks).filter(t => !isNaN(startedAt(t))).map(t => {
    const st = startedAt(t);
    return taskRef(t.id, icon('clock'), h('span', { 'data-started': st }, clock(Date.now() - st)));
  }));
  const errors = db.diagnostics.filter(d => d.severity === 'error').length, warnings = db.diagnostics.length - errors;
  const dt = $('diag-toggle');
  dt.replaceChildren(icon('alert'), `${errors} errors, ${warnings} warnings`);
  dt.className = `link ${errors ? 'error' : warnings ? 'warning' : ''}`;
  dt.onclick = () => show($('diags'));
  $('diags').replaceChildren(...db.diagnostics.map(d => h('div', { className: d.severity }, `${d.file}:${d.line + 1}: ${d.message}`)));
}

// ---- Tasks tab: sidebar ----

function sidebar(): HTMLElement {
  const handle = h('div', { className: 'sidebar-resize' }), head = paneHead(panes.nav, 'Navigation', 'right');
  makeResizable(panes.nav, handle, '.sidebar', 1);
  if (panes.nav.collapsed) return h('aside', { className: 'sidebar collapsed' }, handle, head, createSection());
  // Clicking empty tree space drops the tree selection (new items then go to the root); navigation stays
  const tree = h('div', {
    id: 'tree', onclick: (e: Event) => { if (e.target === tree) { pickOne(null); fillTree(tree); } }, onscroll: () => { navScroll = [tree.scrollTop, tree.scrollLeft]; },
  });
  dropZone(tree, e => dropAt(e, tree, null), moveOp);
  const search = h('input', { type: 'search', placeholder: 'Filter tasks', value: filter, oninput: () => { filter = search.value; fillTree(tree); } });
  fillTree(tree);
  const aside = h('aside', { className: 'sidebar' }, handle, head, search, tree, createSection());
  aside.style.width = `${panes.nav.width}px`;
  return aside;
}

/**
 * Filtered: a flat list of matches. Otherwise the `outline` of the tree without collapsed branches, and the create row
 * after the subtree of the node it targets (inside an unmerged node, which therefore opens; beside a merged one).
 */
function fillTree(tree = $('tree')) {
  const q = filter.toLowerCase();
  if (q) {
    const rows: HTMLElement[] = [];
    for (const t of Object.values(db.tasks)) if (`${t.id}\n${t.body.filter(x => typeof x === 'string').join('\n')}`.toLowerCase().includes(q)) {
      const e: Entry = { key: '', depth: 0, near: stem(t.home.file), t }, r = row(t, 0, e.near);
      drops.set(r, { e, flat: true });
      rows.push(r);
    }
    tree.replaceChildren(...rows);
    return report();
  }
  const all = outline(db.tree), isCur = (e: Entry) => sel ? e.t?.id === sel : node !== null && e.n?.path === node;
  prune(all, folds.nav);
  // Picked rows that vanished (deleted, renamed, merged) are dropped; a vanished anchor no longer names a target
  const keys = new Set(all.map(e => e.key));
  for (const k of picks) if (!keys.has(k)) picks.delete(k);
  if (pick && !keys.has(pick.key)) pick = null;
  // A page opened on a task picks the task's first row (once, so dropping the pick later sticks)
  if (pickSel) {
    pickSel = false;
    const e = all.find(isCur);
    if (e) pickOne({ key: e.key, near: e.near });
  }
  // Open rows: the expanded ones; while a page is shown, the branches above its row (the picked one, else the first) not
  // collapsed by the user; the create row's node and its ancestors. Only the user's choices are stored
  const open = new Set([...folds.nav].filter(([, v]) => v).map(([k]) => k));
  const i = Math.max(all.findIndex(e => e.key === pick?.key && isCur(e)), 0), c = all.findIndex((e, j) => j >= i && isCur(e));
  if (c >= 0) for (let j = c - 1, d = all[c].depth; j >= 0 && d > 0; j--) if (all[j].depth < d) { d = all[j].depth; if (folds.nav.get(all[j].key) !== false) open.add(all[j].key); }
  if (adding && pick) for (const e of all) if ((e.n || e.merged) && (pick.near + '/').startsWith(e.near + '/')) open.add(e.key);
  const vis = visible(all, k => !open.has(k));
  // Each entry's parent entry (the nearest shallower one above it): the context of drops next to its row
  const up = new Map<Entry, Entry | undefined>(), path: Entry[] = [];
  for (const e of all) { path.length = e.depth; up.set(e, path[e.depth - 1]); path[e.depth] = e; }
  const rows = vis.map(({ e, kids }) => {
    const o = open.has(e.key), tw = twisty(o, kids, v => { folds.nav.set(e.key, v); fillTree(); });
    // A click on the current, expanded row collapses it back to unset; any other click on a branch expands it for good
    const click = () => { if (o && isCur(e)) folds.nav.delete(e.key); else if (kids) folds.nav.set(e.key, true); };
    const r = e.n ? nodeRow(e.n, e.depth, tw, click) : row(e.t!, e.depth, e.near, e.merged, tw, click);
    drops.set(r, { e, up: up.get(e) });
    return r;
  });
  if (adding) {
    let at = rows.length, depth = 0;
    const i = pick ? vis.findIndex(({ e }) => e.near === pick!.near && (e.n || e.merged)) : -1;
    if (i >= 0) {
      const d = vis[i].e.depth;
      for (at = i + 1; at < vis.length && vis[at].e.depth > d; at++);
      depth = vis[i].e.merged ? d : d + 1;
    }
    rows.splice(at, 0, addRow(depth));
  }
  tree.replaceChildren(...rows);
  report();
}

/**
 * Tree row click: a plain one picks the row alone and runs `open`; Ctrl (Cmd) adds or removes the row, Shift picks the
 * shown rows from the anchor to it (added to the picks with Ctrl too), as VSCode's tree does; neither navigates. Middle
 * and Alt clicks stay with the browser.
 */
const rowClick = (key: string, near: string, open: () => void) => (e: MouseEvent) => {
  if (e.button || e.altKey) return;
  e.preventDefault();
  const add = e.ctrlKey || e.metaKey;
  if (e.shiftKey) {
    // Keys in shown order (the create row has none); an anchor scrolled out by folding starts the range at the row itself
    const keys = Array.from($('tree').querySelectorAll<HTMLElement>('.row[data-key]'), r => r.dataset.key!);
    const b = keys.indexOf(key), a = pick ? keys.indexOf(pick.key) : -1, range = keys.slice(Math.min(a < 0 ? b : a, b), Math.max(a, b) + 1);
    picks = new Set([...add ? picks : [], ...range]);
    pick ??= { key, near };
  } else if (!add) { pickOne({ key, near }); return open(); }
  // Removing the anchor hands it to the row picked last before it
  else if (picks.delete(key)) { if (pick?.key === key) { const k = [...picks].pop(); pick = k === undefined ? null : { key: k, near: k.split('\0')[0] }; } }
  else { picks.add(key); pick = { key, near }; }
  fillTree();
};

/**
 * Reports the page and the picked rows (a row key is `near\0id` or `path\0`) to the server, for agents (the MCP `focus`
 * tool). Batched per task, so a render reports the final state once; sent only on changes, unless `used` (the window got
 * the focus: the time of use counts).
 */
let reported = '', reporting = false;
function report(used = false) {
  if (used) reported = '';
  if (reporting) return;
  reporting = true;
  queueMicrotask(() => {
    reporting = false;
    const view: OpenTarget | undefined = tab !== 'Tasks' ? { view: tab === 'Graph' ? 'graph' : 'time' } : sel ? { id: sel } : node !== null ? { path: node } : undefined;
    // A task shown in several rows is listed once
    const ids = new Set<string>(), selection: Target[] = [];
    for (const k of picks) {
      const [path, id] = k.split('\0');
      if (!id) selection.push({ path });
      else if (!ids.has(id)) { ids.add(id); selection.push({ id }); }
    }
    const f = JSON.stringify({ view, selection });
    if (f !== reported) { reported = f; api.focus({ view, selection }); }
  });
}
if (!embed) addEventListener('focus', () => report(true));

// ---- Drag and drop ----

/** Folders that dropped file paths may name or be relative to, the database folder first (see `resolveLink`); none: only page links resolve. */
let bases: string[] = [];

/** Outline entry of each row (sidebar rows, group page items) and its parent entry, the context of drops before and after it (none: the root); `flat`: a filter match, which only takes drops into it. */
const drops = new WeakMap<Element, { e: Entry; up?: Entry; flat?: boolean }>();

/** Task shown by each link list item (drops go before or after it). */
const linkItems = new WeakMap<Element, string>();

/** Element of `map` holding the drag event's target, up to `zone` (some engines target drag events at text nodes, which have no `closest`). */
function rowAt<T>(map: WeakMap<Element, T>, target: EventTarget | null, zone?: Element): [HTMLElement, T] | undefined {
  for (let el = target instanceof Element ? target : (target as Node | null)?.parentElement ?? null; el && el !== zone; el = el.parentElement) {
    const c = map.get(el);
    if (c) return [el as HTMLElement, c];
  }
}

/** Where the pointer is on row `r`: its top / bottom fraction `edge` mean before / after it, the rest null. */
function edgeOf(e: DragEvent, r: Element, edge: number): 'before' | 'after' | null {
  const b = r.getBoundingClientRect(), y = (e.clientY - b.top) / b.height;
  return y < edge ? 'before' : y > 1 - edge ? 'after' : null;
}

/**
 * Makes `zone` take any dropped task or node link (see `dragged`): `at` names the drop under the pointer and the element
 * showing it; `act` turns the link's target into an op (null: nothing to do; a string: why it cannot be done).
 */
function dropZone<D>(zone: HTMLElement, at: (e: DragEvent) => { mark: HTMLElement; cls: string; to: D }, act: (src: Target, to: D) => Op | string | null) {
  zone.classList.add('drop-zone');
  zone.addEventListener('dragover', e => {
    if (!e.dataTransfer?.types.some(t => t === 'text/uri-list' || t === 'text/plain')) return;
    e.preventDefault();
    const d = at(e);
    markDrop(d.mark, d.cls);
  });
  zone.addEventListener('dragleave', e => { if (!zone.contains(e.relatedTarget as Node | null)) markDrop(null); });
  zone.addEventListener('drop', e => {
    e.preventDefault();
    markDrop(null);
    const src = dragged(e.dataTransfer!), r = src ? act(src, at(e).to) : 'This link names no task or group of this database';
    if (typeof r === 'string') toast(r);
    else if (r) run(r);
  });
}

/** Shows the drop indicator on `el` (none: hidden). */
let dropMark: HTMLElement | null = null;
function markDrop(el: HTMLElement | null, cls = '') {
  if (dropMark && (dropMark !== el || !dropMark.classList.contains(cls))) dropMark.classList.remove('drop-into', 'drop-before', 'drop-after');
  dropMark = el;
  el?.classList.add(cls);
}

/** Task or node a dropped link names (its first URI; see `resolveLink` for the forms). */
function dragged(dt: DataTransfer): Target | undefined {
  const l = (dt.getData('text/uri-list') || dt.getData('text/plain')).split(/\r?\n/).find(l => l.trim() && !l.startsWith('#'));
  return l ? resolveLink(db, l, bases) : undefined;
}

/** Task or node dragged from this page and the task its row sits under: the old parent a moved node's link leaves (`from`). */
let dragFrom: { src: Target; parent?: string } | null = null;

/**
 * Every task and node link is draggable (a plain `<a>`). Inside VSCode its URI becomes the file's (`diskLink` under the
 * root's URI), which names the database exactly and opens the file when dropped on the editor area.
 */
document.addEventListener('dragstart', e => {
  const a = e.target instanceof Element ? e.target.closest<HTMLElement>('a[data-id], a[data-node]') : null;
  if (!a || !e.dataTransfer) return;
  const id = a.dataset.id, to: Target = id ? { id } : { path: a.dataset.node! }, n = 'path' in to ? findNode(db.tree, to.path) : undefined;
  dragFrom = { src: n?.task ? { id: n.task } : to, parent: rowAt(drops, a)?.[1].up?.t?.id };
  const l = embed && diskLink(to), [f, anchor] = l ? l.split('#') : [];
  if (!l) return;
  const uri = `${document.body.dataset.rootUri}/${f.split('/').map(encodeURIComponent).join('/')}${anchor ? '#' + encodeURIComponent(anchor) : ''}`;
  e.dataTransfer.setData('text/uri-list', uri);
  e.dataTransfer.setData('text/plain', uri);
});
document.addEventListener('dragend', () => { dragFrom = null; });

// ---- Drag and drop: outlines (sidebar, group pages) ----

/** Where an outline drop goes: into an entry (null: the root), or next to a task row under its parent entry `up`. */
type Drop = { into: Entry | null } | { sibling: Entry; up?: Entry; after: boolean };

/**
 * Drop under the pointer and the element showing it. A task row's top and bottom quarters mean before and after it; the
 * rest of it, a whole folder or file row (merged ones too) and a whole filter match mean into the row. Empty space (or the
 * create row) means `base` (null: the root). Folder and file rows have no edge zones: next to them, an item could only go into their parent
 * (they are ordered by name), which made half of every folder row drop elsewhere.
 */
function dropAt(e: DragEvent, zone: HTMLElement, base: Entry | null): { mark: HTMLElement; cls: string; to: Drop } {
  const hit = rowAt(drops, e.target, zone);
  if (!hit) return { mark: zone, cls: 'drop-into', to: { into: base } };
  const [r, c] = hit, edge = edgeOf(e, r, .25);
  if (edge && !c.flat && c.e.t && !c.e.merged) return { mark: r, cls: `drop-${edge}`, to: { sibling: c.e, up: c.up, after: edge === 'after' } };
  return { mark: r, cls: 'drop-into', to: { into: c.e } };
}

/** The `move` for a drop, or null for a drop onto itself: the target is a task row's task, else a node (the root: ''). */
function moveOp(src: Target, to: Drop): Op | null {
  const at = 'sibling' in to ? to.up : to.into, from = dragFrom && 'id' in src && 'id' in dragFrom.src && dragFrom.src.id === src.id ? dragFrom.parent : undefined;
  const op: Extract<Op, { op: 'move' }> = {
    op: 'move', ...'id' in src ? { id: src.id, from } : { path: src.path },
    ...at?.t ? { parent: at.t.id } : { near: at?.near ?? '' },
    ...'sibling' in to ? { sibling: to.sibling.t!.id, after: to.after } : {},
  };
  return op.id === op.parent || op.id === op.sibling || (op.path !== undefined && op.path === op.near) ? null : op;
}

// ---- Drag and drop: link lists ----

/** Makes link group `el` (of `t`'s link `kind`) take dropped tasks: before or after an item's upper or lower half, else at the end (see `linkOp`). */
function linkZone(el: HTMLElement, t: Task, kind: string): HTMLElement {
  dropZone(el, (e): { mark: HTMLElement; cls: string; to: { sibling?: string; after?: boolean } } => {
    const hit = rowAt(linkItems, e.target, el), edge = hit && (edgeOf(e, hit[0], .5) ?? 'after');
    return hit ? { mark: hit[0], cls: `drop-${edge}`, to: { sibling: hit[1], after: edge === 'after' } } : { mark: el, cls: 'drop-into', to: {} };
  }, (src, to) => linkOp(t, kind, src, to));
  return el;
}

/**
 * The op for dropping `src` into `t`'s list of link `kind` next to `sibling`'s item (none: at the end): a new link; for a
 * task already listed, a Subtask nested as a heading moves (`move`), an item `t` declares moves (`link` reorder), and an
 * item declared by the other task stays (only its own list orders it).
 */
function linkOp(t: Task, kind: string, src: Target, to: { sibling?: string; after?: boolean }): Op | string | null {
  if (!('id' in src)) return 'Only tasks can be linked';
  const id = src.id;
  if (id === t.id || id === to.sibling) return null;
  const e = db.edges.find(e => (e.from === t.id && e.to === id && e.type === kind) || (e.to === t.id && e.from === id && (e.reverse ?? `${e.type} (reverse)`) === kind));
  if (!e) return { op: 'link', from: t.id, type: kind, to: id, ...to };
  if (e.heading) return e.from === t.id ? { op: 'move', id, parent: t.id, ...to } : 'This link comes from heading nesting; move the heading instead';
  if (!(e.from === t.id ? e.at : e.back)) return 'The other task declares this link; reorder it in its own list';
  return to.sibling ? { op: 'link', from: t.id, type: kind, to: id, ...to } : null;
}

const nodeIcon = (n: TreeNode) => h('span', { className: 'icon' }, n.folder ? '📁' : '📄');

/**
 * Expand/collapse toggle of an outline row with children, which `set`s the new state and redraws (in a transition); rows
 * without children get an empty spacer, keeping titles aligned. Its clicks never reach the row (no navigation).
 */
function twisty(open: boolean, kids: boolean, set: (open: boolean) => void): HTMLElement {
  const toggle = (e: Event) => {
    e.preventDefault(); e.stopPropagation();
    transition(() => set(!open));
  };
  return kids
    ? h('span', { className: `twisty${open ? ' open' : ''}`, role: 'button', tabIndex: 0, ariaExpanded: String(open), ariaLabel: open ? 'Collapse' : 'Expand',
      onclick: toggle, onkeydown: (e: KeyboardEvent) => { if (e.key === 'Enter' || e.key === ' ') toggle(e); } }, icon('right'))
    : h('span', { className: 'twisty' });
}

/** Task row under tree node `near`; `merged` is the node the task is merged with (shown with its icon). Clicking runs `click` (expansion) and opens the task. */
function row(t: Task, depth: number, near: string, merged?: TreeNode, tw: HTMLElement | null = null, click = () => {}): HTMLElement {
  const done = isDone(t), tot = db.totals[t.id], key = `${near}\0${t.id}`;
  const cb = doneBox(t, { onclick: (e: Event) => e.stopPropagation() });
  const r = taskLink(t.id, {
    className: `row${done ? ' done' : ''}${picks.has(key) ? ' sel' : ''}${t.id === sel ? ' cur' : ''}`, title: merged?.file ? `${t.id}\n${merged.file}` : t.id, 'data-key': key,
    onclick: rowClick(key, near, () => { click(); if (!select(t.id)) fillTree(); }),
  }, tw, badge(t.type), h('span', { className: 'title' }, t.title), cb, merged ? nodeIcon(merged) : null,
    tot.effort || tot.spent ? h('span', { className: 'muted' }, `${hours(tot.spent)}/${hours(tot.effort)} h`) : null);
  r.style.paddingLeft = `${4 + depth * 10}px`;
  return r;
}

/** Folder and/or file row; clicking runs `click` (expansion), opens its page and sets where new items go. */
function nodeRow(n: TreeNode, depth: number, tw: HTMLElement, click: () => void): HTMLElement {
  const key = n.path + '\0';
  const r = nodeLink(n, {
    className: `row node${n.done ? ' done' : ''}${picks.has(key) ? ' sel' : ''}${n.path === node ? ' cur' : ''}`, 'data-key': key,
    onclick: rowClick(key, n.path, () => { click(); if (!selectNode(n.path)) fillTree(); }),
  }, tw, h('span', { className: 'title' }, base(n.path)), nodeIcon(n));
  r.style.paddingLeft = `${4 + depth * 10}px`;
  return r;
}

/** Inline name input for the open create action; Enter creates near the picked node, Escape cancels. Survives tree refreshes. */
function addRow(depth: number): HTMLElement {
  const a = adding!, near = pick?.near ?? '';
  const input = h('input', {
    type: 'text', className: 'add-input', value: a.text, placeholder: a.type ? 'Title' : 'Group name',
    oninput: () => { a.text = input.value; },
    onkeydown: async (e: KeyboardEvent) => {
      if (e.key === 'Escape') { adding = null; fillTree(); }
      if (e.key !== 'Enter' || !input.value.trim()) return;
      adding = null;
      // On failure (toasted) the row comes back with the typed text
      if (!await run(a.type ? { op: 'create', type: a.type, title: input.value, near } : { op: 'group', name: input.value, near })) { adding = a; focusAdd = true; fillTree(); }
    },
  });
  // The previous row is still in the document here: keep focus across refreshes
  const opened = focusAdd;
  if (focusAdd || document.activeElement?.classList.contains('add-input')) { focusAdd = false; setTimeout(() => input.focus()); }
  const r = h('div', { className: 'row add-row' }, a.type ? badge(a.type) :h('span', { className: 'icon' }, '📁'), input);
  r.style.paddingLeft = `${4 + depth * 10}px`;
  if (opened) appear(r);
  return r;
}

/**
 * "Create a new..." buttons: a group, separated from one button per task type. Each opens the create row near the picked node.
 * Also shown in the collapsed sidebar, where a click expands it.
 */
function createSection(): HTMLElement {
  const b = (label: string, type: string | null) => typed(h('button', {
    type: 'button', title: `New ${type ?? 'group'}`,
    onclick: () => {
      adding = { type, text: adding?.text ?? '' };
      focusAdd = true;
      // The create row lives in the unfiltered, expanded tree
      if (panes.nav.collapsed) { filter = ''; panes.nav.collapsed = false; transition(render); }
      else if (filter) { filter = ''; transition(render); } else fillTree();
    },
  }, icon(type ? 'plus' : 'folderPlus'), label), type ?? '');
  return h('div', { className: 'create' }, h('h3', {}, 'Create a new...'),
    h('div', { className: 'actions' }, b('Group', null), h('span', { className: 'sep' }), ...Object.keys(db.format.types).map(t => b(t, t))));
}

// ---- Tasks tab: editor ----

/**
 * Input for one schema property and a getter of its raw text; plain strings get a line-mode Markdown editor.
 * Unchanged inputs are never written back, so values the widget cannot show are safe.
 */
function field(s: PropSchema, v: unknown, mark: () => void): { el: HTMLElement; value: () => string } {
  const str = v == null ? '' : String(v);
  if (s.enum || s.type === 'boolean') {
    const opts = s.enum ? s.enum.map(String) : ['true', 'false'];
    if (str && !opts.includes(str)) opts.push(str);
    const sel = h('select', { value: str, title: s.description, onchange: mark }, h('option', { value: '' }, '(none)'), ...opts.map(o => h('option', { value: o }, o)));
    return { el: sel, value: () => sel.value };
  }
  if (s.type === 'string') {
    const ed = mdEditor({ mode: 'line', parts: [str], label: s.description, placeholder: 'Empty', onInput: mark });
    return { el: ed.el, value: () => ed.texts()[0] };
  }
  const fits = s.type === 'number' ? typeof v === 'number' : s.type === 'date' ? typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) : true;
  const type = !fits && str ? 'text' : s.type === 'number' ? 'number' : s.type === 'date' ? 'date' : 'text';
  const input = h('input', { type, step: s.type === 'number' ? 'any' : undefined, value: str, title: s.description, oninput: mark });
  return { el: type === 'number' ? spinbox(input, mark) : input, value: () => input.value };
}

/** Number input with own spin buttons (native ones cannot be styled); `onInput` also runs on spins, which fire no input event. */
function spinbox(input: HTMLInputElement, onInput: () => void): HTMLElement {
  // Manual math, since stepUp() throws on step="any"
  const spin = (d: number, label: string) => h('button', { type: 'button', tabIndex: -1, onclick: () => { input.value = String((Number(input.value) || 0) + d); onInput(); } }, label);
  return h('span', { className: 'spin' }, input, spin(1, '▲'), spin(-1, '▼'));
}

function read(raw: string, s: PropSchema): unknown {
  const v = raw.trim();
  if (!v) return undefined;
  if (s.enum) return s.enum.find(e => String(e) === v) ?? v;
  if (s.type === 'number') return Number.isFinite(Number(v)) ? Number(v) : v;
  if (s.type === 'boolean') return v === 'true' ? true : v === 'false' ? false : v;
  return v;
}

/** Description slot marking one task-list block at its place in the text; its groups render below the description. */
interface Slot { el: HTMLElement; kinds: string[] }
interface Form { form: HTMLElement; props: HTMLElement; slots: Slot[] }

/**
 * The editable fields: title row (with page-wide Save/Revert), description, and a separate props list for the sidebar.
 * Saving sends only touched fields, merged onto the latest state, so concurrent file edits survive.
 */
function taskForm(t: Task): Form {
  formFor = t.id;
  dirty = false;
  const touched = new Set<string>();
  const mark = (key: string) => () => {
    touched.add(key);
    dirty = true;
    show(save, true); show(revert, true);
  };
  const schema = fieldSchema(t.type);

  // Title's type bubble follows the unsaved Type choice
  let typeBadge = badge(t.type);
  const type = h('select', { value: t.type, onchange: () => { mark('type')(); const b = badge(type.value); typeBadge.replaceWith(b); typeBadge = b; appear(b); } }, ...[...new Set([t.type, ...Object.keys(db.format.types)])].map(n => h('option', {}, n)));
  const title = mdEditor({ mode: 'line', parts: [t.title], multiline: false, label: 'Title', className: 'task-title', onInput: mark('title') });
  const doneKey = roleKey(t, 'done'), { effort: effortKey, spent: spentKey } = db.format.types[t.type]?.roles ?? {};
  const done = h('input', { type: 'checkbox', checked: isDone(t), onchange: mark('p:done') });
  const fields = Object.entries(schema).map(([k, s]) => ({ k, s, el: field(s, t.props[k], mark('p:' + k)) }));
  // Description: each link list keeps its place in the text as a placeholder (refilled by `live`) pointing to the
  // lists below the description; trailing ones (only whitespace after them) need none, so they hide
  const slots = t.body.filter(x => typeof x !== 'string').map(x => ({ el: h('div', { className: 'list-ph' }), kinds: x.links }));
  let n = 0;
  const trail = (anim: boolean) => {
    const texts = desc.texts();
    slots.forEach((s, i) => {
      const on = texts.slice(i + 1).some(x => x.trim());
      if (anim) show(s.el, on); else s.el.hidden = !on;
    });
  };
  const desc = mdEditor({ mode: 'block', parts: t.body.map(x => typeof x === 'string' ? x : slots[n++].el), label: 'Description', placeholder: 'Description', onInput: () => { mark('body')(); trail(true); },
    onRef: a => { const id = byAnchor(db, a); if (id) select(id); else toast(`No task #${a}`); } });
  trail(false);
  const extra = Object.keys(t.props).filter(k => !(k in schema) && k !== doneKey && k !== roleKey(t, 'timer'));
  const save = h('button', { className: 'good', hidden: true, title: 'Ctrl+S', onclick: () => submit() }, icon('check'), 'Save');
  const revert = h('button', { hidden: true, onclick: () => { dirty = false; transition(render); } }, icon('undo'), 'Revert');

  const submit = () => {
    const cur = db.tasks[t.id];
    if (!cur) return toast('This task no longer exists');
    const op: Extract<Op, { op: 'update' }> = { op: 'update', id: t.id };
    if (touched.has('type')) op.type = type.value;
    if (touched.has('title')) op.title = title.texts()[0];
    if (touched.has('body')) op.body = desc.texts();
    const props = { ...cur.props };
    if (touched.has('p:done') && doneKey) props[doneKey] = done.checked || undefined;
    for (const { k, s, el } of fields) if (touched.has('p:' + k)) props[k] = read(el.value(), s);
    if ([...touched].some(k => k.startsWith('p:'))) op.props = props;
    run(op, true);
  };

  const f = h('div', { className: 'title-desc' },
    h('div', { className: 'title-row' }, typeBadge, title.el, save, revert),
    desc.el);
  currentSubmit = submit;

  const props = h('div', { className: 'props-sidebar' },
    h('div', { className: 'prop' }, h('label', {}, 'Type'), type),
    doneKey && h('div', { className: 'prop' }, h('label', {}, 'Done'), done),
    ...fields.map(({ k, s, el }) => h('div', { className: 'prop' }, h('label', { title: s.description ?? '' }, k === effortKey || k === spentKey ? `${k} (h)` : k), k === spentKey && logAdd(t), el.el)),
    ...extra.map(k => h('div', { className: 'prop' }, h('label', { className: 'muted' }, k), h('span', { className: 'muted' }, `${JSON.stringify(t.props[k])} (not in the schema; edit it in the file)`))));
  return { form: f, props, slots };
}

/** Compact, label-less prop values short enough for the collapsed sidebar; long values are dropped rather than truncated into noise. */
function compactProps(t: Task): HTMLElement[] {
  const schema = fieldSchema(t.type);
  const vals = [
    { k: 'Type', v: t.type },
    { k: 'Done', v: isDone(t) ? '✓' : '' },
    ...Object.keys(schema).map(k => ({ k, v: t.props[k] == null ? '' : String(t.props[k]) })),
  ];
  return vals.filter(({ v }) => v && v.length <= 6).map(({ k, v }) => h('div', { className: 'prop-compact', title: `${k}: ${v}` }, v));
}

/**
 * Start/stop button for `t`'s timer, shared by the editor, the Time tab and task widgets; a running one ticks through
 * `data-started`. `iconOnly` drops the label and the clock (the title still names the action).
 */
function timerButton(t: Task, iconOnly = false): HTMLButtonElement | null {
  const started = startedAt(t);
  return !hasTimer(t) ? null : isNaN(started)
    ? h('button', { title: 'Start timer', onclick: () => run({ op: 'start', id: t.id }) }, icon('play'), !iconOnly && 'Start timer')
    : h('button', { className: 'warn', title: 'Stop timer', onclick: () => run({ op: 'stop', id: t.id }) }, icon('stop'), !iconOnly && 'Stop timer ', !iconOnly && h('span', { 'data-started': started }, clock(Date.now() - started)));
}

/**
 * `t`'s role properties, editable in place without opening the task: done, effort and spent (each committing on
 * change, i.e. blur or Enter), a "+h" button opening a spinbox of hours to add to spent, and the timer.
 * Roles the type lacks leave their controls out. Shared by link lists and any view listing tasks.
 */
function taskControls(t: Task): HTMLElement {
  const done = doneBox(t, { 'data-col': 'done' });
  // A stored value that is no number stays visible as text; an emptied field removes the property.
  // A span, not a label: a label would forward clicks on its text to the "+h" button, its first labelable element
  // Column and label: the role, so lists align across types naming the property differently
  const hoursIn = (role: 'effort' | 'spent', pre?: HTMLElement | null) => {
    const k = roleKey(t, role);
    if (!k) return null;
    const v = t.props[k];
    const el = h('input', {
      type: v == null || typeof v === 'number' ? 'number' : 'text', step: 'any', value: v == null ? '' : String(v), placeholder: '-', ariaLabel: `${k} (hours)`,
      onchange: () => {
        const n = el.value.trim() ? Number(el.value) : undefined;
        if (n === undefined || Number.isFinite(n)) setProp(t.id, k, n); else toast(`${k} must be a number of hours`);
      },
    });
    // The name shows as a hover bubble (CSS, from data-label); the unit sits inside the box
    return h('span', { className: 'hours', 'data-label': k, 'data-col': role }, pre, el, h('span', { className: 'unit' }, 'h'));
  };
  const timer = timerButton(t, true);
  if (timer) timer.dataset.col = 'timer';
  // Each control names its column (`data-col`): `columns` aligns equal ones across a list
  return h('div', { className: 'controls' }, done, hoursIn('effort'), hoursIn('spent', logAdd(t)), timer);
}

/**
 * Aligns the task widgets of one list as a table: one grid column per control name (`data-col`), in first-seen order,
 * between the references (first) and the row ends (last). Rows lacking a control leave its cell empty. The CSS
 * subgrids rows and widgets down to the controls, so every column takes its widest cell.
 */
function columns(list: HTMLElement): HTMLElement {
  const els = Array.from(list.querySelectorAll<HTMLElement>('[data-col]')), keys = [...new Set(els.map(e => e.dataset.col!))];
  // Numeric lines: the widget subgrid starts at the list's first column, so numbers mean the same column in both
  for (const e of els) e.style.gridColumn = String(keys.indexOf(e.dataset.col!) + 2);
  list.style.gridTemplateColumns = `repeat(${keys.length + 2}, auto)`;
  return list;
}

/** `taskRef` and `taskControls` in one bubble. Siblings, not nested: an anchor may not hold controls (and their clicks would navigate). */
const taskRefControls = (t: Task) => typed(h('span', { className: 'ref-box' }, taskRef(t.id), taskControls(t)), t.type);

/**
 * "+h" button toggling a popup bubble under it, with a spinbox of hours to add to `t`'s spent (negative ones correct it).
 * Enter or Add logs them; Escape, or focus moving to another control, closes it. Shared by the props pane and `taskControls`.
 */
function logAdd(t: Task): HTMLElement | null {
  if (!roleKey(t, 'spent')) return null;
  const input = h('input', { type: 'number', step: 'any', placeholder: 'Hours to add' });
  const pop = h('form', {
    className: 'log-pop', hidden: true,
    onsubmit: (e: Event) => { e.preventDefault(); if (input.valueAsNumber) run({ op: 'log', id: t.id, hours: input.valueAsNumber }); },
    onkeydown: (e: KeyboardEvent) => { if (e.key === 'Escape') { show(pop, false); plus.focus(); } },
  }, spinbox(input, () => {}), h('button', {}, icon('plus'), 'Add'));
  const plus = h('button', { type: 'button', title: 'Add hours to spent', onclick: () => { const open = pop.hidden; show(pop, open); if (open) input.focus(); } }, '+h');
  // A null relatedTarget (a click on bare page, or on a button some browsers do not focus) keeps it open
  const wrap = h('span', { className: 'log-add', onfocusout: (e: FocusEvent) => { const to = e.relatedTarget as Node | null; if (to && !wrap.contains(to)) show(pop, false); } }, plus, pop);
  return wrap;
}

/** Parts of the editor that act immediately (timer, links, subtasks, deletion); rebuilt on every refresh, refilling the form's link slots. */
function live(t: Task, slots: Slot[]) {
  // Time
  const tot = db.totals[t.id], timerBtn = timerButton(t);
  const lapBtn = !isNaN(startedAt(t)) && h('button', {
    className: 'warn', title: 'Add the elapsed time to spent and restart the timer', onclick: () => run({ op: 'lap', id: t.id }),
  }, icon('check'), 'Log elapsed');
  const timeSummary = `Including subtasks: ${hours(tot.spent)} h spent of ${hours(tot.effort)} h estimated`;

  // Edges keyed by the kind as seen from this task: its own type when outgoing, its reverse name when incoming.
  // A relation is stored once from whichever side was parsed first, so both directions must land in one list per kind.
  const byKind = new Map<string, { other: string; e: Edge }[]>();
  const add = (k: string, x: { other: string; e: Edge }) => byKind.set(k, [...byKind.get(k) ?? [], x]);
  for (const e of db.edges) {
    if (e.from === t.id) add(e.type, { other: e.to, e });
    if (e.to === t.id) add(e.reverse ?? `${e.type} (reverse)`, { other: e.from, e });
  }
  // Removal: none for Subtask/Parent (moved via the tree and files). A link declared by this task (as the edge's `from`,
  // or as `to` stating it back) is deleted here only, so a declaration by the other task survives and the row turns
  // incoming; an incoming one is unlinked by editing the other task
  const withItem = (id: string, el: HTMLElement) => { linkItems.set(el, id); return el; };
  const li = ({ other, e }: { other: string; e: Edge }) => {
    const out = e.from === t.id, own = out ? e.at : e.back;
    return withItem(other, h('li', {},
      db.tasks[other] ? taskRefControls(db.tasks[other]) : taskRef(other), ' ',
      e.type !== SUBTASK && (own
        ? h('button', {
          className: 'bad', title: `Delete link (declared at ${own.file}:${own.line + 1})`,
          onclick: () => run({ op: 'unlink', from: t.id, type: out ? e.type : e.reverse!, to: other }),
        }, icon('x'))
        : h('button', {
          className: 'bad', title: `Unlink: removes this link from the linked task (declared at ${e.at.file}:${e.at.line + 1})`,
          onclick: () => run({ op: 'unlink', from: e.from, type: e.type, to: e.to }),
        }, icon('unlink')))));
  };

  // One target-picker row per link kind, appended as the last list item instead of a separate form with a type combobox.
  const linkTypes = db.format.types[t.type]?.links ?? {};
  const addRow = (kind: string, focus: boolean) => {
    const allowed = kind in linkTypes ? Object.keys(linkTypes[kind]) : null;
    const listId = `plandown-targets-${t.id}-${kind}`.replace(/\W+/g, '_');
    const ids = new Set(Object.values(db.tasks).filter(o => o.id !== t.id && (!allowed || allowed.includes(o.type))).map(o => o.id));
    const targets = h('datalist', { id: listId }, ...[...ids].map(id => h('option', { value: id })));
    // The Link button appears only once the input names a valid target
    const btn = h('button', { hidden: true }, icon('link'), 'Link');
    const target = h('input', { type: 'text', list: listId, placeholder: 'search to link', oninput: () => show(btn, ids.has(target.value)) });
    const form = h('form', { className: 'inline link-add', onsubmit: (e: Event) => { e.preventDefault(); if (ids.has(target.value)) run({ op: 'link', from: t.id, type: kind, to: target.value }); } },
      target, targets, btn);
    if (focus) setTimeout(() => target.focus(), 0);
    return h('li', {}, form);
  };

  // Subtasks always get a list (even empty); its last row is a title input that reveals one "Make it a <type>" button per type.
  // Enter submits through the first type button (implicit submission).
  const subTypes = h('div', { className: 'sub-types', hidden: true }, h('span', { className: 'muted' }, 'Make it a'),
    ...Object.keys(db.format.types).map(n => typed(h('button', { value: n }, n), n)));
  const subTitle = h('input', { type: 'text', placeholder: 'New subtask', required: true, oninput: () => show(subTypes, !!subTitle.value.trim()) });
  const subAddLi = h('li', {}, h('form', { className: 'sub-add', onsubmit: (e: SubmitEvent) => { e.preventDefault(); run({ op: 'create', type: (e.submitter as HTMLButtonElement | null)?.value ?? t.type, title: subTitle.value, parent: t.id }); } },
    subTitle, subTypes));
  // One group per link kind; only kinds this task's type declares get an add row. Incoming one-directional kinds
  // (Parent included) are created from the other task's page
  const group = (kind: string, focus: boolean) => linkZone(h('div', { className: 'link-group' }, h('b', {}, kind),
    columns(h('ul', {}, ...(byKind.get(kind) ?? []).map(li), kind === SUBTASK ? subAddLi : kind in linkTypes && addRow(kind, focus)))), t, kind);

  // Every kind gets exactly one place: a group (kinds with a list block in the file first, in file order; then Subtask,
  // the format's kinds and any other linked ones) or, while empty and unopened, a reveal button after all groups
  const slotKinds = new Set(slots.flatMap(s => s.kinds));
  const placed = new Map<string, HTMLElement>(), linkRevealBtns: HTMLElement[] = [];
  for (const kind of new Set([...slotKinds, SUBTASK, ...Object.keys(linkTypes), ...byKind.keys()])) {
    const has = byKind.has(kind);
    if (has || kind === SUBTASK || slotKinds.has(kind) || revealedLinkKinds.has(kind)) placed.set(kind, group(kind, !has && revealedLinkKinds.has(kind)));
    else linkRevealBtns.push(h('button', { type: 'button', onclick: () => { revealedLinkKinds.add(kind); transition(render); } }, icon('link'), kind));
  }

  // Description slots: one bubble per kind, scrolling to its group
  for (const s of slots) s.el.replaceChildren(...[...new Set(s.kinds)].map(k => h('button', {
    type: 'button', className: 'ph-bubble nav', onclick: () => {
      const g = placed.get(k)!;
      g.scrollIntoView({ behavior: still() ? 'auto' : 'smooth', block: 'nearest' });
      appear(g);
    },
  }, icon('link'), `"${k}" task list is below`)));

  // Delete: two clicks instead of confirm(), which webviews block. The collapsed sidebar hides labels, so the title warns too
  const deleteLbl = h('span', {}, 'Delete');
  const deleteBtn = h('button', {
    type: 'button', className: 'bad', title: 'Delete',
    onclick: () => {
      if (deleteBtn.classList.contains('armed')) return run({ op: 'delete', id: t.id });
      deleteBtn.classList.add('armed');
      deleteLbl.textContent = deleteBtn.title = 'Click again: deletes every occurrence with all nested content';
      appear(deleteBtn);
      setTimeout(() => { deleteBtn.classList.remove('armed'); deleteLbl.textContent = deleteBtn.title = 'Delete'; appear(deleteBtn); }, 4000);
    },
  }, icon('trash'), deleteLbl);

  // In VSCode each occurrence opens the file at its line
  const occurrences = t.occurrences.map(o => {
    const text = `${o.file}:${o.line + 1}${o.file === t.home.file && o.line === t.home.line ? ' (properties and description)' : ''}`;
    return embed ? h('button', { type: 'button', className: 'link', onclick: () => vs!.postMessage({ t: 'reveal', file: o.file, line: o.line }) }, text) : h('div', { className: 'muted' }, text);
  });

  return { timerBtn, lapBtn, timeSummary, linkBlocks: [...placed.values()], linkRevealBtns, occurrences, deleteBtn };
}

// ---- Tasks tab: group and file pages ----

/** Page of a group or unmerged file: its tasks and child nodes as an outline of task widgets, indented by depth, branches collapsible. */
function nodePage(n: TreeNode): HTMLElement {
  const all: Entry[] = [];
  taskEntries(n, n.task ? [n.task] : n.tasks, 0, all);   // a merged node (only reachable by address) lists its task
  outline(n.kids, 0, all);
  // `--depth` indents the widget (CSS); the toggle sits left of it, like the link lists' bullets
  prune(all, folds.page, n.path);
  // Drops: entries' parents as in the sidebar; the top level's parent and empty space are the page's own node (or its task)
  const top: Entry = n.task ? { key: '', depth: -1, near: n.path, t: db.tasks[n.task], merged: n } : { key: '', depth: -1, near: n.path, n };
  const up = new Map<Entry, Entry>(), path: Entry[] = [];
  for (const e of all) { path.length = e.depth; up.set(e, path[e.depth - 1] ?? top); path[e.depth] = e; }
  const items = visible(all, k => folds.page.has(k)).map(({ e, kids }) => {
    const li = h('li', {}, twisty(!folds.page.has(e.key), kids, v => { if (v) folds.page.delete(e.key); else folds.page.add(e.key); render(); }),
      e.n ? nodeLink(e.n, { className: `ref node${e.n.done ? ' done' : ''}` }, nodeIcon(e.n), titleSpan(base(e.n.path))) : taskRefControls(e.t!));
    li.style.setProperty('--depth', String(e.depth));
    drops.set(li, { e, up: up.get(e) });
    return li;
  });
  const zone = h('div', { className: 'link-group outline' }, items.length ? columns(h('ul', {}, ...items)) : h('p', { className: 'muted' }, 'Nothing here yet.'));
  dropZone(zone, e => dropAt(e, zone, top), moveOp);
  return h('div', { className: 'editor-main' },
    h('div', { className: 'title-row', title: n.file ?? n.path + '/' }, nodeIcon(n), h('span', { className: 'task-title' }, base(n.path)), copyButton({ path: n.path })),
    zone);
}

// ---- Graph tab ----

function graph(): HTMLElement {
  const toggle = h('label', {}, h('input', { type: 'checkbox', checked: showSubtasks, onchange: () => { showSubtasks = !showSubtasks; transition(render); } }), ' Show subtask links');
  const edges = db.edges.filter(e => showSubtasks || e.type !== SUBTASK);
  const ids = [...new Set(edges.flatMap(e => [e.from, e.to]))];
  if (!ids.length) return h('div', { className: 'view' }, toggle, h('p', { className: 'muted' }, 'No links to show.'));

  // Columns: DFS marks back edges (cycles); longest path over the remaining DAG gives each task its column
  const out = new Map<string, Edge[]>(ids.map(i => [i, []]));
  for (const e of edges) out.get(e.from)!.push(e);
  const state = new Map<string, number>(), back = new Set<Edge>(), order: string[] = [];
  const dfs = (v: string) => {
    state.set(v, 1);
    for (const e of out.get(v)!) { if (state.get(e.to) === 1) back.add(e); else if (!state.has(e.to)) dfs(e.to); }
    state.set(v, 2);
    order.push(v);
  };
  for (const v of ids) if (!state.has(v)) dfs(v);
  const layer = new Map<string, number>();
  for (const v of order.reverse()) {
    const l = layer.get(v) ?? 0;
    layer.set(v, l);
    for (const e of out.get(v)!) if (!back.has(e)) layer.set(e.to, Math.max(layer.get(e.to) ?? 0, l + 1));
  }

  // Rows: one barycenter pass orders each column by the mean row of its predecessors (fewer crossings)
  const cols: string[][] = [], row = new Map<string, number>(), preds = new Map<string, string[]>();
  for (const v of ids) (cols[layer.get(v)!] ??= []).push(v);
  for (const e of edges) if (!back.has(e)) preds.set(e.to, [...preds.get(e.to) ?? [], e.from]);
  const bary = (v: string) => { const p = preds.get(v) ?? []; return p.length ? p.reduce((a, u) => a + row.get(u)!, 0) / p.length : 0; };
  cols.forEach((col, c) => { if (c) col.sort((a, b) => bary(a) - bary(b)); col.forEach((v, i) => row.set(v, i)); });

  // Drawing
  const W = 210, H = 34, GX = 80, GY = 14, PX = 10, PY = 40;
  const x = (v: string) => PX + layer.get(v)! * (W + GX), y = (v: string) => PY + row.get(v)! * (H + GY);
  const width = 2 * PX + cols.length * (W + GX) - GX, height = PX + PY + Math.max(...cols.map(c => c.length)) * (H + GY) - GY;
  const svg = s('svg', { class: 'graph', width, height, viewBox: `0 0 ${width} ${height}` });
  for (const e of edges) {
    const x1 = x(e.from) + W, y1 = y(e.from) + H / 2, x2 = x(e.to), y2 = y(e.to) + H / 2, c = hue(e.type), dx = Math.max(40, Math.abs(x2 - x1) / 2);
    // Edges skipping columns (and back edges) arc through the gap above their rows instead of crossing boxes in between.
    // shortcut: diagonal long edges may still cross boxes of other rows; add dummy nodes per column if graphs get dense
    const long = back.has(e) || layer.get(e.to)! - layer.get(e.from)! > 1, cy = Math.min(y1, y2) - (H + GY) / 1.5;
    svg.append(s('path', { d: `M${x1},${y1} C${x1 + dx},${long ? cy : y1} ${x2 - dx},${long ? cy : y2} ${x2},${y2}`, fill: 'none', stroke: c, 'stroke-width': 1.5, 'stroke-dasharray': back.has(e) ? '5 4' : 'none' },
      s('title', {}, `${e.from}  ${e.type}  ${e.to}`)), s('path', { d: `M${x2},${y2} l-8,-4 v8 z`, fill: c }));
  }
  for (const v of ids) {
    const t = db.tasks[v];
    const a = s('a', { href: viewUrl(t), 'data-id': v, transform: `translate(${x(v)},${y(v)})` },
      s('rect', { width: W, height: H, rx: 6, class: isDone(t) ? 'done' : '' }),
      s('text', { x: 8, y: H / 2 + 4 }, trunc(v, 30)), s('title', {}, v));
    a.addEventListener('click', inApp(() => select(v)));
    svg.append(a);
  }

  const legend = h('div', { className: 'legend' }, toggle, ...[...new Set(edges.map(e => e.type))].map(n => {
    const sw = h('span', { className: 'swatch' });
    sw.style.background = hue(n);
    return h('span', {}, sw, n);
  }), h('span', { className: 'muted' }, 'Dashed: link closing a cycle. Click a task to edit it.'));
  return h('div', { className: 'view' }, legend, svg);
}

// ---- Time tab ----

function time(): HTMLElement {
  const n = (v: number) => h('td', { className: 'n' }, v ? hours(v) : '');
  // A task's own value: a missing property shows a gray "-", so it stands apart from an explicit 0
  const own = (t: Task, k: 'effort' | 'spent') => roleVal(t, k) == null
    ? h('td', { className: 'n unset', title: `No ${k} property` }, '-')
    : h('td', { className: 'n' }, hours(Number(roleVal(t, k)) || 0));
  const rows: HTMLElement[] = [], byType = new Map<string, { count: number; done: number; effort: number; spent: number }>();
  walk((t, d) => {
    const tot = db.totals[t.id];
    const name = h('td', {}, taskRef(t.id));
    name.style.paddingLeft = `${8 + d * 16}px`;
    rows.push(h('tr', { className: [tot.effort && tot.spent > tot.effort && 'over', t.id === sel && 'sel'].filter(Boolean).join(' ') }, name,
      own(t, 'effort'), own(t, 'spent'), n(tot.effort), n(tot.spent),
      h('td', {}, tot.effort ? h('progress', { max: tot.effort, value: Math.min(tot.spent, tot.effort), title: `${Math.round(100 * tot.spent / tot.effort)}%` }) : ''),
      h('td', { className: 'row-time' }, timerButton(t))));
  });
  for (const t of Object.values(db.tasks)) {
    const b = byType.get(t.type) ?? { count: 0, done: 0, effort: 0, spent: 0 };
    b.count++;
    b.done += isDone(t) ? 1 : 0;
    b.effort += Number(roleVal(t, 'effort')) || 0;
    b.spent += Number(roleVal(t, 'spent')) || 0;
    byType.set(t.type, b);
  }
  const th = (t: string, num = false) => h('th', { className: num ? 'n' : '' }, t);
  return h('div', { className: 'view' },
    h('table', {}, h('thead', {}, h('tr', {}, th('Task'), th('Effort', true), th('Spent', true), th('Σ Effort', true), th('Σ Spent', true), th('Progress'), th(''))), h('tbody', {}, ...rows)),
    h('p', { className: 'muted' }, 'Hours. Σ columns include every subtask once. Red rows have spent more than estimated.'),
    h('table', {}, h('thead', {}, h('tr', {}, th('Type'), th('Tasks', true), th('Done', true), th('Effort', true), th('Spent', true))),
      h('tbody', {}, ...[...byType].map(([type, b]) => h('tr', {}, h('td', {}, type), n(b.count), n(b.done), n(b.effort), n(b.spent))))));
}

// ---- Main ----

/**
 * Title row of a pane with its Hide/expand button: "Hide" with an arrow when expanded; collapsed, the title goes and
 * only the arrow towards `expand` stays, at the same place (CSS keeps the toggle on the pane's outer edge).
 */
function paneHead(pane: Pane, title: string, expand: 'left' | 'right'): HTMLElement {
  const toggle = h('button', {
    type: 'button', className: 'nav pane-toggle', title: pane.collapsed ? `Expand ${title.toLowerCase()}` : `Hide ${title.toLowerCase()}`,
    onclick: () => { pane.collapsed = !pane.collapsed; transition(render); },
  }, icon(pane.collapsed ? expand : expand === 'left' ? 'right' : 'left'), pane.collapsed ? null : 'Hide');
  return h('div', { className: 'pane-head' }, pane.collapsed ? null : h('h3', {}, title), toggle);
}

/**
 * Drag the pane's inner edge (`dir` 1: right edge, -1: left edge) to resize. A collapsed pane expands once dragged out
 * to the minimum width; that re-renders it, so the pane is looked up by `sel` on every move. Document listeners keep
 * tracking even if the cursor leaves the handle.
 */
function makeResizable(pane: Pane, handle: HTMLElement, sel: string, dir: 1 | -1) {
  handle.onpointerdown = e => {
    e.preventDefault();
    // Pointer moves are in screen px; widths are in zoomed CSS px (VSCode tab zoom)
    const startX = e.clientX, startWidth = handle.parentElement!.offsetWidth, z = handle.currentCSSZoom;
    const onMove = (ev: PointerEvent) => {
      const w = startWidth + dir * (ev.clientX - startX) / z;
      if (pane.collapsed && w < 160) return;
      pane.width = Math.min(600, Math.max(160, w));
      if (pane.collapsed) { pane.collapsed = false; render(); }
      document.querySelector<HTMLElement>(sel)!.style.width = `${pane.width}px`;
    };
    const onUp = () => { document.removeEventListener('pointermove', onMove); document.removeEventListener('pointerup', onUp); };
    document.addEventListener('pointermove', onMove);
    document.addEventListener('pointerup', onUp);
  };
}

function render() {
  // In VSCode the host restores closed tabs from this state (the task follows renames)
  // A vanished group page falls back to no selection (a VSCode tab says it is gone)
  if (!embed && node !== null && !findNode(db.tree, node)) node = null;
  report();
  if (embed) vs!.setState({ ...document.body.dataset, task: sel ?? undefined, page: uiState().page, zoom: zoom === 1 ? undefined : zoom });
  else if (url() !== location.pathname) history.replaceState(null, '', url());
  // Every collapse change ends in a render
  try { sessionStorage.setItem('plandown-collapsed', Object.entries(panes).filter(([, p]) => p.collapsed).map(([k]) => k).join(',')); } catch { /* not persisted */ }
  if (!embed) header();
  const main = $('main');
  if (tab === 'Graph') return main.replaceChildren(graph());
  if (tab === 'Time') return main.replaceChildren(time());
  const t = sel ? db.tasks[sel] : undefined, n = node !== null ? findNode(db.tree, node) : undefined;
  const nav = embed ? [] : [sidebar()];
  // The rebuilt tree gets its scroll offsets back once attached, shifted so the picked row stays put while rows above it
  // fold or unfold (the old page's revealed branches close). Rows are found by key: it holds `\0`, which selectors can't
  const rowTop = (tree: Element | null) => pick && tree && Array.from(tree.querySelectorAll<HTMLElement>('.row')).find(r => r.dataset.key === pick!.key)?.getBoundingClientRect().top;
  const attach = (page: HTMLElement) => {
    const before = rowTop(document.getElementById('tree'));
    main.replaceChildren(...nav, page);
    if (embed || panes.nav.collapsed) return;
    const tree = $('tree');
    [tree.scrollTop, tree.scrollLeft] = navScroll;
    const after = rowTop(tree);
    if (before != null && after != null) tree.scrollTop += after - before;
  };
  if (n) return attach(h('section', { className: 'editor' }, h('div', { className: 'editor-row' }, nodePage(n))));
  if (!t) { sel = null; dirty = false; }
  if (!t) return attach(h('section', { className: 'editor muted' }, embed ? `This ${embed === 'node' ? 'group' : 'task'} no longer exists.` : 'Select a task, or add one in the sidebar.'));

  const keep = dirty && formBundle && formFor === sel;
  const bundle = keep ? formBundle! : (formBundle = taskForm(t));
  const lv = live(t, bundle.slots), copyBtn = copyButton({ id: t.id }, true);

  const sidebarContent = panes.props.collapsed
    ? [...compactProps(t), lv.timerBtn, lv.lapBtn, copyBtn, lv.deleteBtn]
    : [
        bundle.props,
        h('div', { className: 'sidebar-section' }, h('h3', {}, 'Time'), h('div', { className: 'actions' }, lv.timerBtn, lv.lapBtn, h('span', { className: 'muted' }, lv.timeSummary))),
        h('div', { className: 'sidebar-section' }, h('h3', {}, 'Stored in'), ...lv.occurrences),
        h('div', { className: 'sidebar-section actions' }, copyBtn, lv.deleteBtn),
      ];

  const resizeHandle = h('div', { className: 'sidebar-resize' });
  const panel = h('aside', { className: `sidebar-panel${panes.props.collapsed ? ' collapsed' : ''}` },
    resizeHandle, paneHead(panes.props, 'Properties', 'left'), h('div', { className: 'sidebar-scroll' }, ...sidebarContent));
  if (!panes.props.collapsed) panel.style.width = `${panes.props.width}px`;
  makeResizable(panes.props, resizeHandle, '.sidebar-panel', -1);

  const editorMain = h('div', { className: 'editor-main' }, bundle.form,
    h('div', { className: 'links' }, h('h3', {}, 'Links'), ...lv.linkBlocks, ...lv.linkRevealBtns));

  attach(h('section', { className: 'editor' }, h('div', { className: 'editor-row' }, editorMain, panel)));
}

setInterval(() => document.querySelectorAll<HTMLElement>('[data-started]').forEach(el => { el.textContent = clock(Date.now() - Number(el.dataset.started)); }), 1000);
[db, bases] = await Promise.all([api.state(), api.bases()]);
if (embed) { tab = embed === 'graph' ? 'Graph' : embed === 'time' ? 'Time' : 'Tasks'; sel = document.body.dataset.task ?? null; node = document.body.dataset.node ?? null; }
else ({ tab, sel = null, node = null } = route());
render();
api.subscribe(async () => { db = await api.state(); render(); });
