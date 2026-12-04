/**
 * Navigation tree in the activity bar, built from the library's `db.tree` (the same structure the GUI sidebar shows):
 * folders and files merged by stem, files merged with their single same-named task, top-level tasks and their subtasks.
 * Children are produced lazily, as VSCode asks for them.
 */
import * as vscode from 'vscode';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { resolveLink, TreeNode } from 'plandown' with { 'resolution-mode': 'import' };
import type { Apply, Root } from './extension.js';
import type { Page } from './panels.js';

const SUBTASK = 'Subtask';
/** What a drop moves: a task (and the parent its link leaves) or a tree node without a task. */
type Src = { id?: string; from?: string; path?: string };
/** Drag data of this tree's own items (VSCode's naming scheme for tree views: the view id, lower case). */
const ITEMS = 'application/vnd.code.tree.plandown.tree';
const hours = (v: number) => String(Math.round(v * 100) / 100);
/** Crossed-out label: combining strokes, since tree labels have no text styling. */
const strike = (s: string) => s.replace(/./gu, '$&\u0336');
const TYPE_SCHEME = 'plandown-type';
/** style.css theme fallbacks: an image icon can't read theme variables, so light and dark themes get one SVG each. */
const THEMES = {
  light: { surface: '#ffffff', fg: '#1d2430', accent: '#0b7f7a', gloss: '#ffffffb3' },
  dark: { surface: '#1c2128', fg: '#e4e8ee', accent: '#4cc2b8', gloss: '#ffffff1a' },
};
/** Root row icon: the activity bar's symbolic logo. An image icon can't follow the theme, so `currentColor` becomes VSCode's default icon colors. */
const LOGO = readFileSync(join(__dirname, 'symbolic.svg'), 'utf8');
const ROOT_ICON = {
  light: vscode.Uri.parse(`data:image/svg+xml;utf8,${encodeURIComponent(LOGO.replaceAll('currentColor', '#424242'))}`),
  dark: vscode.Uri.parse(`data:image/svg+xml;utf8,${encodeURIComponent(LOGO.replaceAll('currentColor', '#c5c5c5'))}`),
};
const FONT = `'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif`;

/** First node of `tree` (depth first) satisfying `hit`. */
export const findIn = (tree: TreeNode[], hit: (n: TreeNode) => boolean): TreeNode | undefined => {
  for (const n of tree) { const r = hit(n) ? n : findIn(n.kids, hit); if (r) return r; }
};

/** Folders that dropped file paths may name or be relative to (`resolveLink`'s `bases`): the root, then its workspace folder. */
export const basesOf = (root: Root) => [root.uri.fsPath, vscode.workspace.getWorkspaceFolder(root.uri)?.uri.fsPath].filter((p): p is string => !!p);

/**
 * URI a dragged row or page link carries, as the GUI's in a webview (its `diskLink` under the root's URI): a node's file or
 * folder, a task merged with a file that file, any other task its home file plus `#<fragment>`. It names the database
 * exactly, and a drop on the editor area opens the file.
 */
export function dragUri(root: Root, to: { id: string } | { path: string }): vscode.Uri | undefined {
  const db = root.pd.db, n = findIn(db.tree, n => 'id' in to ? n.task === to.id : n.path === to.path);
  if (n) return vscode.Uri.joinPath(root.uri, n.file ?? n.path);
  const t = 'id' in to ? db.tasks[to.id] : undefined;
  return t && vscode.Uri.joinPath(root.uri, t.home.file).with({ fragment: t.fragment });
}

/**
 * Icon of a task row: the GUI's `.badge` bubble (same colors, border, gloss, shade, font family) as a 16x16 square,
 * holding the type's uppercase first letter (larger and bolder than the badge's text, to read at icon size), or a
 * checkmark when done. Shared by tree rows and task tabs. The left side stays round, the right corners 4px.
 * Colors use `color-mix` like style.css, so any CSS color the renderer accepts works.
 */
export function typeIcon(type: string, color: string | undefined, done: boolean): { light: vscode.Uri; dark: vscode.Uri } {
  const c = color && /^[^<>"&]+$/.test(color) ? color : undefined;   // nothing may break out of the style attribute
  const letter = ([...type][0] ?? '').toUpperCase().replace(/[&<>]/g, x => `&#${x.charCodeAt(0)};`);
  const svg = (th: typeof THEMES.light) => {
    // Each property twice, the type's color last: a color the renderer rejects drops only that declaration, leaving the accent (as the GUI's CSS.supports check)
    const mix = (prop: string, pct: number, other: string) => [th.accent, c].filter(Boolean).map(x => `${prop}:color-mix(in srgb,${x} ${pct}%,${other})`).join(';');
    const mark = done
      ? `<path d="M4.5 8.5L7.5 11.5L13 5" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" style="${mix('stroke', 72, th.fg)}"/>`
      : `<text x="9" y="8" text-anchor="middle" dominant-baseline="central" style="font:600 13px ${FONT};${mix('fill', 72, th.fg)}">${letter}</text>`;
    // Body: fill is the background, the 1px stroke (centered on the inset path) the border over it. Clip: the padding box, where inset shadows paint.
    // The content sits 1px right of center: the badge's padding is 7px on the round side, 5px on the other.
    return `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">`
      + `<defs><clipPath id="p"><path d="M8 1H12A3 3 0 0 1 15 4V12A3 3 0 0 1 12 15H8A7 7 0 0 1 8 1Z"/></clipPath><filter id="b"><feGaussianBlur stdDeviation=".5"/></filter></defs>`
      + `<path d="M8 .5H12.5A3.5 3.5 0 0 1 15.5 4V12A3.5 3.5 0 0 1 12.5 15.5H8A7.5 7.5 0 0 1 8 .5Z" stroke-width="1" style="${mix('fill', 16, th.surface)};${mix('stroke', 28, 'transparent')}"/>`
      + `<g clip-path="url(#p)"><rect y="1" width="16" height="1" fill="${th.gloss}"/><rect y="14" width="16" height="1.5" filter="url(#b)" style="${mix('fill', 22, 'transparent')}"/></g>`
      + mark + `</svg>`;
  };
  const uri = (th: typeof THEMES.light) => vscode.Uri.parse(`data:image/svg+xml;utf8,${encodeURIComponent(svg(th))}`);
  return { light: uri(THEMES.light), dark: uri(THEMES.dark) };
}

/**
 * Type marker of task rows: a 1-2 character file decoration badge on the right, which stays visible while the label is
 * shortened. Done rows (query `done`) are grayed: the decoration's color tints label and badge, the only label styling
 * tree rows have. The row's `resourceUri` carries type and done state, so this provider is stateless.
 */
export const typeDecorations: vscode.FileDecorationProvider = {
  provideFileDecoration(uri) {
    if (uri.scheme !== TYPE_SCHEME) return;
    // VSCode rejects badges over 2 UTF-16 units: two characters, or one if either is astral (emoji)
    const type = uri.path.slice(1), cps = [...type], badge = cps.slice(0, 2).join('');
    const color = uri.query === 'done' ? new vscode.ThemeColor('disabledForeground') : undefined;
    return new vscode.FileDecoration(badge.length <= 2 ? badge : cps[0], type || undefined, color);
  },
};

/**
 * Tree element. `node`: a folder and/or file row (or a task merged into it). `task`: a task row under node path `near`
 * (new tasks and groups created from it go there, as from the GUI's picked row). `up` holds the ancestors' ids and
 * `leaf` stops expansion: a task met again below itself (a Subtask cycle) is listed but not expanded, like the GUI's
 * `walk`, and filter matches are a flat list. With more than one root, roots are the top level. `parent` serves `getParent`
 * (for `reveal`; none at the top level).
 */
export type Item =
  | { kind: 'root'; root: Root }
  | { kind: 'node'; root: Root; node: TreeNode; parent?: Item }
  | { kind: 'task'; root: Root; id: string; near: string; up: string[]; leaf: boolean; parent?: Item };

export class TaskTree implements vscode.TreeDataProvider<Item>, vscode.TreeDragAndDropController<Item> {
  /** Filter text; non-empty shows a flat list of tasks whose id or description contains it (case-insensitive), as the GUI does. */
  filter = '';
  private change = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.change.event;

  /** `resolve`: the library's `resolveLink` (loaded with the library). */
  constructor(private roots: () => Root[], private apply: Apply, private resolve: typeof resolveLink) {}

  /** Rebuilds the whole tree (after any reload; it is cheap). */
  refresh(): void { this.change.fire(); }

  getParent(item: Item): Item | undefined { return item.kind === 'root' ? undefined : item.parent; }

  /** Whether the row shows the page: its task's row (a merged node's too), or the node row of a node page. */
  hits(item: Item, root: Root, page: Page): boolean {
    if (item.root !== root || item.kind === 'root') return false;
    const id = item.kind === 'task' ? item.id : item.node.task;
    return page.kind === 'task' ? id === page.id : item.kind === 'node' && !id && item.node.path === page.path;
  }

  /** Shallowest row showing the page (breadth first over `getChildren`, so its `parent` chain serves `reveal`). */
  find(root: Root, page: Page): Item | undefined {
    for (let level = this.getChildren(); level.length; level = level.flatMap(i => i.root === root ? this.getChildren(i) : [])) {
      const hit = level.find(i => this.hits(i, root, page));
      if (hit) return hit;
    }
  }

  getChildren(item?: Item): Item[] {
    const parent = item;
    const task = (root: Root, id: string, near: string, up: string[]): Item => ({ kind: 'task', root, id, near, up, leaf: up.includes(id), parent });
    const subtasks = (root: Root, id: string, near: string, up: string[]) =>
      root.pd.db.edges.filter(e => e.type === SUBTASK && e.from === id).map(e => task(root, e.to, near, up));
    const nodes = (root: Root, list: TreeNode[]) => list.map((node): Item => ({ kind: 'node', root, node, parent }));

    if (!item) {
      const roots = this.roots(), q = this.filter.toLowerCase();
      if (q) return roots.flatMap(root => Object.values(root.pd.db.tasks)
        .filter(t => `${t.id}\n${t.body.filter(x => typeof x === 'string').join('\n')}`.toLowerCase().includes(q))
        .map((t): Item => ({ kind: 'task', root, id: t.id, near: t.home.file.replace(/(\.plandown)?\.md$/, ''), up: [], leaf: true })));
      return roots.length === 1 ? nodes(roots[0], roots[0].pd.db.tree) : roots.map(root => ({ kind: 'root', root }));
    }
    const { root } = item;
    if (item.kind === 'root') return nodes(root, root.pd.db.tree);
    if (item.kind === 'task') return item.leaf ? [] : subtasks(root, item.id, item.near, [...item.up, item.id]);
    const n = item.node;
    return [...n.tasks.map(id => task(root, id, n.path, n.task ? [n.task] : [])), ...nodes(root, n.kids)];
  }

  /**
   * Root (only with several roots): a section header like the Source Control view's repository rows: Plandown logo and
   * folder name; its inline actions (see package.json) replace the view title's create/graph/timeline/browser buttons. Node: folder/file icon and base name, click opens its page. Task (and merged node): title, type and
   * `spent/effort h` as description, Done checkbox, click opens its tab. Clicks also expand the row (the item rides along).
   * Task rows (and merged nodes) carry their type marker (see `typeDecorations`) and type icon (replacing a merged node's folder/file icon). Done
   * titles are crossed out with combining strokes (tree labels have no text styling) and grayed (see `typeDecorations`). Ids follow the path from the root, so expansion survives refreshes.
   */
  getTreeItem(item: Item): vscode.TreeItem {
    const { root } = item, db = root.pd.db, none = vscode.TreeItemCollapsibleState.None, closed = vscode.TreeItemCollapsibleState.Collapsed;
    if (item.kind === 'root') {
      const ti = new vscode.TreeItem(basename(root.uri.fsPath), vscode.TreeItemCollapsibleState.Expanded);
      return Object.assign(ti, { id: root.uri.fsPath, iconPath: ROOT_ICON, tooltip: root.uri.fsPath, contextValue: 'root' });
    }
    const id = item.kind === 'node' ? item.node.task : item.id;
    const hasSubtasks = !!id && db.edges.some(e => e.type === SUBTASK && e.from === id);
    let ti: vscode.TreeItem;
    if (item.kind === 'node') {
      const n = item.node;
      ti = new vscode.TreeItem(basename(n.path), n.kids.length || n.tasks.length ? closed : none);
      Object.assign(ti, { id: `${root.uri.fsPath}\0${n.path}`, contextValue: n.task ? 'nodeTask' : 'node', iconPath: new vscode.ThemeIcon(n.folder ? 'folder' : 'file'), tooltip: n.file ?? n.path + '/' });
      if (!n.task) ti.command = { command: 'plandown.openNode', title: 'Open', arguments: [root, n.path, item] };
      if (!n.task && n.done) { ti.label = strike(basename(n.path)); ti.resourceUri = vscode.Uri.from({ scheme: TYPE_SCHEME, path: '/', query: 'done' }); ti.accessibilityInformation = { label: `${basename(n.path)}, done` }; }
    } else {
      ti = new vscode.TreeItem('', !item.leaf && hasSubtasks ? closed : none);
      Object.assign(ti, { id: `${root.uri.fsPath}\0${item.near}\0${[...item.up, id].join('\0')}`, contextValue: 'task' });
    }
    const t = id ? db.tasks[id] : undefined;
    if (!t) return ti;
    const tot = db.totals[t.id];
    const doneKey = db.format.types[t.type]?.roles.done, done = !!doneKey && t.props[doneKey] === true;
    ti.label = done ? strike(t.title) : t.title;
    if (done) ti.accessibilityInformation = { label: `${t.title}, done` };   // screen readers would spell the strokes
    ti.description = tot.effort || tot.spent ? `${t.type} · ${hours(tot.spent)}/${hours(tot.effort)} h` : t.type;
    ti.tooltip = `${t.id}\n${t.home.file}`;
    // Picks the hover-only Done toggle (`plandown.done` / `plandown.undone`); none when the type has no done role
    if (!doneKey) ti.contextValue += ' nodone';
    else if (done) ti.contextValue += ' done';
    ti.command = { command: 'plandown.open', title: 'Open', arguments: [root, t.id, item] };
    ti.iconPath = typeIcon(t.type, db.format.types[t.type]?.color, done);
    ti.resourceUri = vscode.Uri.from({ scheme: TYPE_SCHEME, path: '/' + t.type, query: done ? 'done' : '' });
    return ti;
  }

  readonly dragMimeTypes = ['text/uri-list'];
  readonly dropMimeTypes = [ITEMS, 'text/uri-list'];

  /** Own items for drops in this tree; `dragUri`s for every other target (webview tabs, the editor area, text editors). */
  handleDrag(items: readonly Item[], dt: vscode.DataTransfer): void {
    dt.set(ITEMS, new vscode.DataTransferItem(items));
    const uris = items.map(i => i.kind === 'root' ? i.root.uri : dragUri(i.root, i.kind === 'node' ? { path: i.node.path } : { id: i.id }));
    dt.set('text/uri-list', new vscode.DataTransferItem(uris.filter(u => u).join('\r\n')));
  }

  /**
   * Moves what is dropped into the target, as the GUI's drops into a row (VSCode trees have no drops between rows): under a
   * task row's task (a merged node's too), else into the node (a root, or empty space: the top). The library moves a task
   * merged with a node as that node, and a node without a task into a target task's node. A dragged task row's parent row
   * is the old parent its link leaves (`from`). Other drags carry URIs (page tabs, files, webview links; see `resolveLink`),
   * resolved in the target's root (empty space: the first root naming it). A move never crosses databases: own items of
   * another root are ignored, and absolute paths must lie in the root.
   */
  async handleDrop(target: Item | undefined, dt: vscode.DataTransfer): Promise<void> {
    const node = (n: TreeNode): Src => n.task ? { id: n.task } : { path: n.path };
    const items = (dt.get(ITEMS)?.value ?? []) as Item[];
    const roots = target ? [target.root] : this.roots();
    const srcs: { root: Root; src: Src }[] = items.length
      ? items.flatMap(i => !roots.includes(i.root) || i.kind === 'root' ? [] : [{ root: i.root, src: i.kind === 'node' ? node(i.node)
        : { id: i.id, from: i.parent?.kind === 'task' ? i.parent.id : i.parent?.kind === 'node' ? i.parent.node.task ?? undefined : undefined } }])
      : (await dt.get('text/uri-list')?.asString() ?? '').split(/\r?\n/).filter(l => l.trim() && !l.startsWith('#')).flatMap(l => {
        for (const root of roots) { const src = this.resolve(root.pd.db, l, basesOf(root)); if (src) return [{ root, src }]; }
        return [];
      });
    if (!items.length && !srcs.length) vscode.window.showWarningMessage('Plandown: the dropped link names no task or group of this database');

    const tid = target?.kind === 'task' ? target.id : target?.kind === 'node' ? target.node.task ?? undefined : undefined;
    const where = tid ? { parent: tid } : { near: target?.kind === 'node' ? target.node.path : '' };
    for (const { root, src } of srcs) {
      if ('id' in src ? src.id === tid : src.path === where.near) continue;
      await this.apply(root, { op: 'move', ...src, ...where }).catch(err => vscode.window.showErrorMessage((err as Error).message));
    }
  }

  /** Done toggle (hover-only inline action): one update of the row's task, as the GUI's row checkbox. */
  async setDone(item: Item, done: boolean): Promise<void> {
    const db = item.root.pd.db, id = item.kind === 'node' ? item.node.task : item.kind === 'task' ? item.id : null, t = id ? db.tasks[id] : undefined;
    const k = t && db.format.types[t.type]?.roles.done;
    if (k) await this.apply(item.root, { op: 'update', id: t.id, props: { ...t.props, [k]: done || undefined } })
      .catch(err => vscode.window.showErrorMessage((err as Error).message));
  }
}
