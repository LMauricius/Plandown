/**
 * Plandown for VSCode: finds databases in the workspace, marks their files as Plandown files, lists them in the activity bar tree, opens tasks, the graph and
 * the time view in webview tabs running the standalone GUI, and reports diagnostics in the Problems view.
 * The extension host loads CommonJS while the library is ESM, so the library is loaded with a dynamic `import()`.
 */
import * as vscode from 'vscode';
import { mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { Focus, Host, Op, Plandown } from 'plandown' with { 'resolution-mode': 'import' };
import { basesOf, TaskTree, typeDecorations, type Item } from './tree.js';
import { Panels, linkOf, type Page } from './panels.js';

/** One loaded database: the folder holding a `plandown-format.md`. */
export interface Root {
  uri: vscode.Uri; pd: Plandown; diags: vscode.DiagnosticCollection; unwatch(): void; server?: Promise<{ url: string; close(): void; focus(): Focus | undefined }>;
  host?: Promise<{ close(): void } | undefined>;   // the root's host socket, through which its MCP servers reach this window
}

/** Applies an operation to a root and refreshes every view of it; throws as `Plandown.apply` does. */
export type Apply = (root: Root, op: Op) => Promise<string | undefined>;

// ---- Utilities ----

/**
 * Database folders of the workspace: every `plandown-format.md` at most `plandown.searchDepth` folders below a workspace
 * folder. `findFiles` honors `files.exclude`; hidden folders are skipped as the library skips them. A root inside
 * another root is dropped, since the library reads only its root's format file (nested ones are reserved for sub-formats).
 */
async function findRoots(): Promise<vscode.Uri[]> {
  const depth = vscode.workspace.getConfiguration('plandown').get('searchDepth', 3);
  const dirs = (await vscode.workspace.findFiles('**/plandown-format.md', '**/node_modules/**')).flatMap(u => {
    const ws = vscode.workspace.getWorkspaceFolder(u), parts = ws ? relative(ws.uri.fsPath, u.fsPath).split(sep) : [];
    return parts.length && parts.length - 1 <= depth && !parts.some(p => p.startsWith('.')) ? [dirname(u.fsPath)] : [];
  });
  return dirs.filter(d => !dirs.some(o => d.startsWith(o + sep))).sort().map(d => vscode.Uri.file(d));
}

/**
 * Per-root file associations in workspace settings (VSCode can't scope them to "folders holding plandown-format.md"):
 * every `.md` of a root is the `plandown` language (its icon) and opens in the `plandown.file` editor, except the format
 * file (text editor). Globs start with `**` + the workspace folder's name, so no machine-specific path is stored.
 * Entries are recognized as ours by their shape and value and rewritten as a whole; settings are written only on change.
 * (`*.plandown.md` and `plandown-format.md` anywhere are associated statically, in package.json.)
 */
async function associate(roots: vscode.Uri[]): Promise<void> {
  const dirs = roots.flatMap(u => { const ws = vscode.workspace.getWorkspaceFolder(u); return ws ? ['**/' + relative(dirname(ws.uri.fsPath), u.fsPath).split(sep).join('/')] : []; });
  const want: Record<string, [string, string][]> = {
    'files.associations': dirs.map(d => [`${d}/**/*.md`, 'plandown']),
    'workbench.editorAssociations': dirs.flatMap((d): [string, string][] => [[`${d}/**/*.md`, 'plandown.file'], [`${d}/plandown-format.md`, 'default']]),
  };
  const ours = (k: string, v: string) => k.startsWith('**/')
    && (k.endsWith('/**/*.md') && (v === 'plandown' || v === 'plandown.file') || k.endsWith('/plandown-format.md') && v === 'default');
  const conf = vscode.workspace.getConfiguration();
  for (const [key, entries] of Object.entries(want)) {
    const cur = conf.inspect<Record<string, string>>(key)?.workspaceValue ?? {};
    const next = { ...Object.fromEntries(Object.entries(cur).filter(([k, v]) => !ours(k, v))), ...Object.fromEntries(entries) };
    if (JSON.stringify(next) !== JSON.stringify(cur))
      await conf.update(key, Object.keys(next).length ? next : undefined, vscode.ConfigurationTarget.Workspace);
  }
}

/** Mirrors `db.diagnostics` of one root into the Problems view (whole lines). */
function report(root: Root): void {
  const byFile = new Map<string, vscode.Diagnostic[]>();
  for (const d of root.pd.db.diagnostics) {
    const sev = d.severity === 'error' ? vscode.DiagnosticSeverity.Error : vscode.DiagnosticSeverity.Warning;
    byFile.set(d.file, [...byFile.get(d.file) ?? [], new vscode.Diagnostic(new vscode.Range(d.line, 0, d.line, Number.MAX_SAFE_INTEGER), d.message, sev)]);
  }
  root.diags.clear();
  root.diags.set([...byFile].map(([f, list]) => [vscode.Uri.joinPath(root.uri, f), list]));
}

/** Elapsed time as `hh:mm:ss`, the GUI's timer format. */
const clock = (ms: number) => { const t = Math.floor(ms / 1000); return [t / 3600, (t / 60) % 60, t % 60].map(x => String(Math.floor(x)).padStart(2, '0')).join(':'); };

const isItem = (a: unknown): a is Item => typeof a === 'object' && a !== null && 'kind' in a && 'root' in a;

/** A server entry of Claude Code's MCP configuration (`.mcp.json`, `~/.claude.json`); read from files others write, so every field is checked. */
type McpEntry = { command?: unknown; args?: unknown };

/** Text of a file, or undefined when it doesn't exist; other read errors throw (the caller must then not overwrite the file). */
const readText = (path: string) => readFile(path, 'utf8').catch(e => { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw e; });

/** Parsed JSON of an optional config file someone else owns: undefined when missing, unreadable or invalid (only read, never written back). */
const readJson = async (path: string): Promise<any> => { try { const t = await readText(path); return t === undefined ? undefined : JSON.parse(t); } catch { return undefined; } };

/** Whether a parsed JSON value is an object (not null or an array): config files are checked before their fields are used. */
const obj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Whether `path` is `dir` or inside it. */
const under = (path: string, dir: string) => path === dir || path.startsWith(dir + sep);

/** Whether Claude Code is used on this machine: its VSCode extension is installed, or its CLI has made its home folder. */
const claudeUsed = async () => !!vscode.extensions.getExtension('anthropic.claude-code') || !!(await stat(join(homedir(), '.claude')).catch(() => undefined))?.isDirectory();

/** Shell quoting for the copied `claude mcp add` lines: POSIX single quotes, double quotes on Windows. */
const quote = (s: string) => process.platform === 'win32' ? `"${s}"` : `'${s.replace(/'/g, `'\\''`)}'`;

/**
 * Launcher for MCP clients outside VSCode: runs the `cli.js` whose path the extension writes next to it on every
 * activation, so a registration made once keeps working across extension updates (the install folder changes).
 */
const SHIM = `// Plandown MCP launcher, written by the Plandown VSCode extension: runs its current cli.js (path in ./cli-path).
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
await import(pathToFileURL(readFileSync(new URL('./cli-path', import.meta.url), 'utf8').trim()).href);
`;

// ---- Activation ----

export async function activate(ctx: vscode.ExtensionContext) {
  const { Plandown, serve, findNode, fileStem, resolveLink, hostSocket, slug, taskAt } = await import('plandown');
  let roots: Root[] = [], loading = Promise.resolve();

  // ---- Databases ----

  const changed = (r: Root) => { report(r); tree.refresh(); panels.changed(r); showTimers(); setPaths(); };
  /** Context key `plandown.paths`: every folder and task file of every root (absolute), so Explorer menus and keys show only on them. */
  const setPaths = () => vscode.commands.executeCommand('setContext', 'plandown.paths',
    roots.flatMap(r => [...r.pd.db.folders, ...r.pd.db.files].map(p => join(r.uri.fsPath, ...p.split('/')))));
  const apply: Apply = async (r, op) => { try { return await r.pd.apply(op); } finally { changed(r); } };
  const close = (r: Root) => { r.unwatch(); r.diags.dispose(); panels.drop(r); r.server?.then(s => s.close(), () => {}); r.host?.then(h => h?.close()); };

  /** Rescans the workspace: opens new roots, closes vanished ones. Rescans run one at a time. */
  // shortcut: a plandown-format.md created later is found only on a rescan trigger; add a file watcher if that matters
  const load = () => loading = loading.then(async () => {
    const found = await findRoots(), keep = (r: Root) => found.some(u => u.fsPath === r.uri.fsPath);
    roots.filter(r => !keep(r)).forEach(close);
    roots = roots.filter(keep);
    for (const uri of found) {
      if (roots.some(r => r.uri.fsPath === uri.fsPath)) continue;
      try {
        const r: Root = { uri, pd: await Plandown.open(uri.fsPath), diags: vscode.languages.createDiagnosticCollection('plandown'), unwatch: () => {} };
        r.unwatch = r.pd.watch(() => changed(r));
        r.host = hostSocket(uri.fsPath, hostOf(r)).catch(e => {
          vscode.window.showWarningMessage(`Plandown: agents cannot reach this window for ${uri.fsPath}: ${(e as Error).message}`);
          return undefined;
        });
        roots.push(r);
        report(r);
      } catch (e) {
        vscode.window.showErrorMessage(`Plandown: cannot load ${uri.fsPath}: ${(e as Error).message}`);
      }
    }
    roots.sort((a, b) => a.uri.fsPath < b.uri.fsPath ? -1 : 1);
    // Several roots: create/view/browser buttons move from the view title to the root rows (section headers)
    vscode.commands.executeCommand('setContext', 'plandown.multi', roots.length > 1);
    tree.refresh();
    showTimers();
    setPaths();
    mcpChanged.fire();
    await associate(roots.map(r => r.uri)).catch(e => vscode.window.showWarningMessage(`Plandown: cannot associate .md files: ${(e as Error).message}`));
  });

  // ---- Status bar: running timers ----

  /** One item per running timer (timer role property set) of every root, as the GUI header lists them; click opens the task. */
  let timers: { item: vscode.StatusBarItem; started: number; title: string }[] = [];
  const tick = () => timers.forEach(t => t.item.text = `$(clock) ${t.title} ${clock(Date.now() - t.started)}`);
  const showTimers = () => {
    timers.forEach(t => t.item.dispose());
    timers = roots.flatMap(r => Object.values(r.pd.db.tasks).flatMap(t => {
      const k = r.pd.db.format.types[t.type]?.roles.timer, started = k ? Date.parse(String(t.props[k] ?? '')) : NaN;
      if (isNaN(started)) return [];
      const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left);
      item.tooltip = `Running timer: ${t.id}`;
      item.command = { title: 'Open task', command: 'plandown.open', arguments: [r, t.id] };
      item.show();
      return [{ item, started, title: t.title.length > 30 ? t.title.slice(0, 29) + '…' : t.title }];
    }));
    tick();
  };
  const ticker = setInterval(tick, 1000);

  // ---- Views ----

  const tree = new TaskTree(() => roots, apply, resolveLink);
  const view = vscode.window.createTreeView('plandown.tree', { treeDataProvider: tree, dragAndDropController: tree, canSelectMany: true });
  // `require.resolve` finds the installed copy of the library (refreshed by `npm run build`), whose `dist/gui` the webviews load
  const panels = new Panels(vscode.Uri.file(join(dirname(require.resolve('plandown')), 'gui')), () => loading.then(() => roots), apply, (r, page) => {
    // Expands the tree down to the active tab's row, as the Explorer's auto reveal. `reveal` would open a hidden view, and a
    // selected row already showing the page (the clicked occurrence of a task listed twice) stays
    const sel = view.selection[0];
    if (!view.visible || (sel && tree.hits(sel, r, page))) return;
    const item = tree.find(r, page);
    if (item) view.reveal(item, { select: true, focus: false }).then(undefined, () => {});
  });
  ctx.subscriptions.push(view, vscode.window.registerFileDecorationProvider(typeDecorations),
    vscode.window.registerCustomEditorProvider('plandown.file', panels, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerCustomEditorProvider('plandown.own', panels, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerCustomEditorProvider('plandown.task', panels, { webviewOptions: { retainContextWhenHidden: true } }),
    vscode.window.registerWebviewPanelSerializer('plandown.view', panels),
    vscode.workspace.onDidChangeWorkspaceFolders(load),
    vscode.workspace.onDidChangeConfiguration(e => { if (e.affectsConfiguration('plandown.searchDepth')) load(); if (e.affectsConfiguration('plandown.mcp.readOnly')) mcpChanged.fire(); }),
    { dispose: () => { roots.forEach(close); clearInterval(ticker); timers.forEach(t => t.item.dispose()); } });

  // ---- MCP: host sockets and server registration ----

  /** When this window was last focused: MCP servers talk to the window of a root active most recently. */
  let lastActive = Date.now();
  ctx.subscriptions.push(vscode.window.onDidChangeWindowState(s => { if (s.focused) lastActive = Date.now(); }));

  /**
   * What a root's MCP servers may ask of this window (requests arrive from a local socket: targets are checked). The
   * browser GUI this window serves for the root shares its socket (one per process), so its focus answers when used later.
   */
  function hostOf(r: Root): Host {
    return {
      async focus() {
        const at = vscode.window.state.focused ? Date.now() : lastActive, page = (await r.server?.catch(() => undefined))?.focus();
        if (page && page.at > at) return page;
        const t = panels.active(), v = t?.root === r ? t.view : undefined;
        const selection = view.selection.flatMap(i => i.root !== r || i.kind === 'root' ? [] : [i.kind === 'task' ? { id: i.id } : i.node.task ? { id: i.node.task } : { path: i.node.path }]);
        const ed = vscode.window.activeTextEditor, rel = ed ? relative(r.uri.fsPath, ed.document.uri.fsPath) : '..';
        const file = rel.split(sep).join('/'), line = ed?.selection.active.line ?? 0;
        return {
          view: v && (v.kind === 'task' ? { id: v.id } : v.kind === 'node' ? { path: v.path } : { view: v.kind }),
          selection,
          editor: ed && rel && !rel.startsWith('..') && !isAbsolute(rel) ? { file, line: line + 1, id: taskAt(r.pd.ctx, file, line) } : undefined,
          at,
        };
      },
      // A target the MCP process wrote a moment ago may be unknown until this window's watcher reloads: reload once
      async open(target, pin, reveal) {
        const t = target as Record<string, unknown>;
        const known = () => typeof t?.id === 'string' ? !!r.pd.db.tasks[t.id] : typeof t?.path === 'string' ? !!findNode(r.pd.db.tree, t.path) : t?.view === 'graph' || t?.view === 'time';
        if (!known()) { await r.pd.reload(); changed(r); }
        if (!known()) throw new Error(`No such task, tree path or view: ${JSON.stringify(target)}`);
        if (t.view === 'graph' || t.view === 'time') return panels.openView(r, t.view, true);
        const page: Page = typeof t.id === 'string' ? { kind: 'task', id: t.id } : { kind: 'node', path: t.path as string };
        if (page.kind === 'task') panels.openTask(r, page.id, pin, true); else panels.openNode(r, page.path, pin, true);
        const item = reveal ? tree.find(r, page) : undefined;
        if (item) await view.reveal(item, { select: true, focus: false });
      },
    };
  }

  /** MCP server names, one per root: `plandown-<folder slug>`, numbered on collision. */
  const serverNames = () => {
    const seen = new Map<string, number>();
    return roots.map(r => {
      const base = `plandown-${slug(basename(r.uri.fsPath)) || 'root'}`, n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      return n > 1 ? `${base}-${n}` : base;
    });
  };
  const readOnly = () => vscode.workspace.getConfiguration('plandown').get('mcp.readOnly', true);
  const cli = join(dirname(require.resolve('plandown')), 'cli.js'), shim = join(ctx.globalStorageUri.fsPath, 'mcp.mjs');
  // VSCode agents: one stdio server per root, run by VSCode's own Node (Electron as Node), so no Node install is needed.
  // VSCode may ask before the first scan ends (it activates the extension for this provider): answer after it, not with none.
  // `version` changes with the tool list (extension update, read-only toggle), so VSCode drops its cached tools and offers a restart
  const mcpChanged = new vscode.EventEmitter<void>();
  ctx.subscriptions.push(mcpChanged, vscode.lm.registerMcpServerDefinitionProvider('plandown', {
    onDidChangeMcpServerDefinitions: mcpChanged.event,
    provideMcpServerDefinitions: async () => {
      await loading;
      const ro = readOnly(), version = `${ctx.extension.packageJSON.version}${ro ? '-ro' : ''}`;
      return serverNames().map((name, i) => new vscode.McpStdioServerDefinition(name, process.execPath,
        [cli, 'mcp', roots[i].uri.fsPath, ...ro ? ['--read-only'] : []], { ELECTRON_RUN_AS_NODE: 1 }, version));
    },
  }));
  // Other clients (Claude Code): the launcher and the current cli.js path in global storage; failures only affect registrations outside VSCode
  mkdir(ctx.globalStorageUri.fsPath, { recursive: true }).then(() => Promise.all([writeFile(shim, SHIM), writeFile(join(ctx.globalStorageUri.fsPath, 'cli-path'), cli)]))
    .catch(e => vscode.window.showWarningMessage(`Plandown: cannot write the MCP launcher: ${(e as Error).message}`));

  // ---- MCP: Claude Code registration in .mcp.json ----

  // Plandown entries run `mcp` through our shim, or through anything under a `plandown-` name (older launchers, hand-made
  // entries). The extension changes them only with the user's consent, and never touches other entries
  const isPlandown = ([name, e]: [string, McpEntry]) => Array.isArray(e?.args) && e.args[1] === 'mcp' && (e.args[0] === shim || name.startsWith('plandown-'));
  const entryOf = (r: Root) => ({ command: 'node', args: [shim, 'mcp', r.uri.fsPath, ...readOnly() ? ['--read-only'] : []] });
  const folderOf = (r: Root) => vscode.workspace.getWorkspaceFolder(r.uri)?.index;
  const nameOf = (r: Root) => serverNames()[roots.indexOf(r)];
  let mcpWrites = Promise.resolve();

  /** A workspace folder's `.mcp.json` (Claude Code reads it from the folder it starts in): text (undefined when missing) and entries; throws when it isn't an MCP configuration. */
  const readMcp = async (ws: vscode.WorkspaceFolder) => {
    const path = join(ws.uri.fsPath, '.mcp.json'), text = await readText(path), file = text === undefined ? {} : JSON.parse(text);
    if (!obj(file) || file.mcpServers !== undefined && !obj(file.mcpServers)) throw new Error('not an MCP configuration');
    return { path, text, file, cur: (file.mcpServers ?? {}) as Record<string, McpEntry> };
  };

  /** A folder's Plandown entries as they should be: one per root they name that is still a root of this folder, under its current name and with current args (other keys kept; the first of duplicates wins). */
  const wanted = (ws: vscode.WorkspaceFolder, cur: Record<string, McpEntry>) => {
    const out: Record<string, McpEntry> = {};
    for (const [, e] of Object.entries(cur).filter(isPlandown)) {
      const r = roots.find(r => r.uri.fsPath === (e.args as unknown[])[2] && folderOf(r) === ws.index);
      if (r) out[nameOf(r)] ??= { ...e, ...entryOf(r) };
    }
    return out;
  };

  /** Names of a folder's Plandown entries that differ from `wanted`: vanished root, duplicate, old name or old args. */
  const staleOf = (cur: Record<string, McpEntry>, want: Record<string, McpEntry>) => Object.entries(cur).filter(isPlandown)
    .filter(([n, e]) => !want[n] || e.command !== want[n].command || JSON.stringify(e.args) !== JSON.stringify(want[n].args)).map(([n]) => n);

  /**
   * Replaces a folder's entries with `f` of them. Writes run one at a time on a fresh read; a file is written only when its
   * text changes, and deleted once it holds nothing. A file that can't be read or parsed is left alone.
   */
  const updateMcp = (ws: vscode.WorkspaceFolder, f: (cur: Record<string, McpEntry>) => Record<string, McpEntry>) => mcpWrites = mcpWrites.then(async () => {
    try {
      const { path, text, file, cur } = await readMcp(ws), next = f(cur), out: Record<string, unknown> = { ...file, mcpServers: next };
      if (!Object.keys(next).length) delete out.mcpServers;
      const outText = Object.keys(out).length ? JSON.stringify(out, null, 2) + '\n' : undefined;
      if (outText !== text) await (outText === undefined ? unlink(path) : writeFile(path, outText));
    } catch (e) {
      vscode.window.showWarningMessage(`Plandown: cannot update .mcp.json of ${ws.name}: ${(e as Error).message}`);
    }
  });

  /** Puts `add` into `entries`, skipping (with a warning) names taken by entries that aren't to be replaced. */
  const merge = (entries: Record<string, McpEntry>, add: Record<string, McpEntry>) => {
    for (const [n, e] of Object.entries(add))
      if (n in entries) vscode.window.showWarningMessage(`Plandown: .mcp.json already has an MCP server named ${n}; it was left as it is.`);
      else entries[n] = e;
    return entries;
  };

  /**
   * Root paths Claude Code already starts a server for: an entry whose args name the root, in a workspace folder's
   * `.mcp.json`, or in `~/.claude.json` (user scope, or local scope of a folder holding the root; `claude mcp add` writes there).
   */
  const registered = async () => {
    const home = await readJson(join(homedir(), '.claude.json'));
    const scopes: [string, unknown][] = [['', home?.mcpServers], ...Object.entries(home?.projects ?? {}).map(([dir, p]): [string, unknown] => [dir, (p as any)?.mcpServers])];
    for (const ws of vscode.workspace.workspaceFolders ?? []) scopes.push(['', (await readJson(join(ws.uri.fsPath, '.mcp.json')))?.mcpServers]);
    return (root: string) => scopes.some(([dir, s]) => (!dir || under(root, dir)) && obj(s)
      && Object.values(s).some((e: McpEntry) => Array.isArray(e?.args) && e.args.includes(root)));
  };

  /** Prompt keys the user declined for this workspace (stored) or dismissed in this session: root paths, or a file's stale entries. */
  const declined = new Set(ctx.workspaceState.get<string[]>('plandown.mcp.declined', [])), dismissed = new Set<string>();
  const asked = (key: string) => declined.has(key) || dismissed.has(key);
  /** Asks; true on `yes`, else remembers `keys` (stored on "Don't Ask Again"). */
  const consent = async (message: string, yes: string, keys: string[]) => {
    const pick = await vscode.window.showInformationMessage(message, yes, "Don't Ask Again");
    if (pick === yes) return true;
    for (const k of keys) (pick ? declined : dismissed).add(k);
    if (pick) await ctx.workspaceState.update('plandown.mcp.declined', [...declined]);
    return false;
  };
  let asking = false;

  /** Offers to fix outdated Plandown entries of each `.mcp.json`, then to add the roots Claude Code has no server for (when it is used here); one prompt at a time. */
  const askClaude = async () => {
    if (asking) return;
    asking = true;
    try {
      await mcpWrites;
      // Outdated entries: the key holds them as found, so the same entries changed later are asked about again
      for (const ws of vscode.workspace.workspaceFolders ?? []) {
        const m = await readMcp(ws).catch(() => undefined);   // unreadable files are reported when written
        const bad = m ? staleOf(m.cur, wanted(ws, m.cur)) : [], key = m && `${m.path}\n${JSON.stringify(bad.map(n => [n, m.cur[n]]))}`;
        if (!bad.length || asked(key!)) continue;
        if (await consent(`Plandown: ${vscode.workspace.asRelativePath(m!.path, true)} has outdated or obsolete Plandown MCP servers (${bad.join(', ')}). Update them?`, 'Update', [key!]))
          await updateMcp(ws, cur => merge(Object.fromEntries(Object.entries(cur).filter(x => !isPlandown(x))), wanted(ws, cur)));
      }
      // Roots without a server
      if (!roots.length || !await claudeUsed()) return;
      const known = await registered();
      const ask = roots.filter(r => folderOf(r) !== undefined && !known(r.uri.fsPath) && !asked(r.uri.fsPath));
      if (!ask.length || !await consent(`Plandown: let Claude Code use ${ask.map(r => vscode.workspace.asRelativePath(r.uri, true)).join(', ')} through MCP${readOnly() ? ' (read-only)' : ''}? This adds ${ask.length > 1 ? 'servers' : 'a server'} to .mcp.json.`, 'Add', ask.map(r => r.uri.fsPath))) return;
      for (const ws of vscode.workspace.workspaceFolders ?? [])
        await updateMcp(ws, cur => merge({ ...cur }, Object.fromEntries(ask.filter(r => roots.includes(r) && folderOf(r) === ws.index).map(r => [nameOf(r), entryOf(r)]))));
    } finally { asking = false; }
  };
  // Roots or the read-only setting changed: offer what .mcp.json lacks
  ctx.subscriptions.push(mcpChanged.event(askClaude));

  // ---- Commands ----

  /** Runs an operation, showing failures (stale file, invalid input) as the GUI toasts them. */
  const run = (r: Root, op: Op) => apply(r, op).catch(e => { vscode.window.showErrorMessage((e as Error).message); return undefined; });

  /** Root for a command: the focused Plandown tab's, else the only one, else a quick pick. */
  const pickRoot = async (): Promise<Root | undefined> => {
    if (!roots.length) { vscode.window.showInformationMessage('Plandown: no plandown-format.md found in the workspace.'); return; }
    return panels.active()?.root ?? (roots.length === 1 ? roots[0]
      : (await vscode.window.showQuickPick(roots.map(r => ({ label: vscode.workspace.asRelativePath(r.uri), r })), { placeHolder: 'Plandown database' }))?.r);
  };

  /** Where new items go: next to the tree item the command came from or the selected one (as the GUI's picked row), else a root's top. */
  const where = async (arg: unknown): Promise<{ root: Root; near: string } | undefined> => {
    const item = isItem(arg) ? arg : view.selection[0];
    if (item) return { root: item.root, near: item.kind === 'node' ? item.node.path : item.kind === 'task' ? item.near : '' };
    const root = await pickRoot();
    return root && { root, near: '' };
  };

  const filter = (text: string) => {
    tree.filter = text;
    view.description = text ? `Filter: ${text}` : undefined;
    vscode.commands.executeCommand('setContext', 'plandown.filtered', !!text);
    tree.refresh();
  };

  const reg = (name: string, f: (...a: any[]) => unknown) => ctx.subscriptions.push(vscode.commands.registerCommand(name, f));
  reg('plandown.create', async (arg?: unknown) => {
    const at = await where(arg);
    const type = at && await vscode.window.showQuickPick(Object.keys(at.root.pd.db.format.types), { placeHolder: 'Task type' });
    const title = type && await vscode.window.showInputBox({ prompt: `New ${type}`, placeHolder: 'Title' });
    const id = title?.trim() && await run(at!.root, { op: 'create', type: type!, title, near: at!.near });
    if (id) panels.openTask(at!.root, id);
  });
  reg('plandown.createGroup', async (arg?: unknown) => {
    const at = await where(arg);
    const name = at && await vscode.window.showInputBox({ prompt: 'New group', placeHolder: 'Group name' });
    if (name?.trim()) await run(at!.root, { op: 'group', name, near: at!.near });
  });
  for (const kind of ['graph', 'time'] as const)
    reg(`plandown.${kind}`, async (arg?: unknown) => { const r = isItem(arg) ? arg.root : await pickRoot(); if (r) panels.openView(r, kind); });
  reg('plandown.filter', async () => { const text = await vscode.window.showInputBox({ prompt: 'Filter tasks by title or description', value: tree.filter }); if (text !== undefined) filter(text.trim()); });
  reg('plandown.clearFilter', () => filter(''));
  reg('plandown.done', (item: Item) => tree.setDone(item, true));
  reg('plandown.undone', (item: Item) => tree.setDone(item, false));
  reg('plandown.refresh', load);
  // One `claude mcp add` line per root, for registrations outside the workspace's .mcp.json (user scope, other projects)
  reg('plandown.copyMcpCommands', async () => {
    if (!roots.length) return vscode.window.showInformationMessage('Plandown: no plandown-format.md found in the workspace.');
    const names = serverNames();
    await vscode.env.clipboard.writeText(roots.map((r, i) => `claude mcp add ${names[i]} -- node ${quote(shim)} mcp ${quote(r.uri.fsPath)}${readOnly() ? ' --read-only' : ''}`).join('\n'));
    vscode.window.showInformationMessage(`Plandown: copied ${roots.length} command${roots.length > 1 ? 's' : ''}; run them in a terminal to register the folders with Claude Code.`);
  });
  // One GUI server per root, started on first use on a free port (4848 may be taken by the CLI server) and closed with the root
  reg('plandown.openBrowser', async (arg?: unknown) => {
    const r = isItem(arg) ? arg.root : await pickRoot();
    if (!r) return;
    try { await vscode.env.openExternal(vscode.Uri.parse((await (r.server ??= serve(r.pd, 0, basesOf(r)))).url)); }
    catch (e) { r.server = undefined; vscode.window.showErrorMessage(`Plandown: cannot start the GUI server: ${(e as Error).message}`); }
  });
  // Opening the same page twice within 500 ms (a double click on a tree row) pins its tab, as the Explorer does for files.
  // A click from the tree (`item`) expands its row, or toggles it when its page is already shown (`cur`), as the Explorer
  // toggles folders; unless pinning, the focus stays in the tree. VSCode has no API to collapse an item: `list.toggleExpand`
  // acts on the focused row, which is the clicked one. The toggle waits out the double click window: a second click (pinning,
  // or another row) cancels it
  let last = { r: undefined as Root | undefined, key: '', at: 0 }, toggle: NodeJS.Timeout | undefined;
  const clicked = (r: Root, key: string, cur: boolean, item?: Item) => {
    const pin = last.r === r && last.key === key && Date.now() - last.at < 500;
    last = { r, key, at: Date.now() };
    clearTimeout(toggle);
    if (isItem(item) && !pin) {
      if (cur) toggle = setTimeout(() => vscode.commands.executeCommand('list.toggleExpand'), 500);
      else view.reveal(item, { expand: true }).then(undefined, () => {});
    }
    return pin;
  };
  reg('plandown.open', (r: Root, id: string, item?: Item) => { const pin = clicked(r, id, panels.shows(r, { kind: 'task', id }), item); panels.openTask(r, id, pin, isItem(item) && !pin); });
  reg('plandown.openNode', (r: Root, path: string, item?: Item) => { const pin = clicked(r, '/' + path, panels.shows(r, { kind: 'node', path }), item); panels.openNode(r, path, pin, isItem(item) && !pin); });
  /**
   * Explorer item's page: a folder's or file's group page, or the task merged with it. The context menu passes the item;
   * the keybinding passes nothing, and the Explorer selection is read with `copyFilePath` through the clipboard (VSCode
   * has no selection API). The clipboard's text is restored; other content (images, rich text) is lost.
   */
  reg('plandown.openInPlandown', async (arg?: unknown) => {
    let path = arg instanceof vscode.Uri ? arg.fsPath : undefined;
    if (!path) {
      const saved = await vscode.env.clipboard.readText();
      await vscode.env.clipboard.writeText('');
      await vscode.commands.executeCommand('copyFilePath');
      path = (await vscode.env.clipboard.readText()).split(/\r?\n/)[0];   // first of a multi-selection
      await vscode.env.clipboard.writeText(saved);
    }
    const r = path ? roots.find(x => path.startsWith(x.uri.fsPath + sep)) : undefined;
    const n = r && findNode(r.pd.db.tree, fileStem(relative(r.uri.fsPath, path!).split(sep).join('/')));
    if (!n) return vscode.window.showInformationMessage('Plandown: not a folder or task file of a database.');
    if (n.task) panels.openTask(r!, n.task); else panels.openNode(r!, n.path);
  });
  // Copies the link of a tree item (its context menu), an editor tab (the tab's context menu passes its URI) or the focused Plandown tab
  reg('plandown.copyLink', async (arg?: unknown) => {
    const link = !isItem(arg) ? await panels.link(arg instanceof vscode.Uri ? arg : undefined)
      : arg.kind === 'task' ? linkOf(arg.root, { kind: 'task', id: arg.id })
      : arg.kind === 'node' ? linkOf(arg.root, arg.node.task ? { kind: 'task', id: arg.node.task } : { kind: 'node', path: arg.node.path }) : undefined;
    if (!link) return;
    await vscode.env.clipboard.writeText(link);
    vscode.window.setStatusBarMessage(`Plandown: copied ${link}`, 3000);
  });
  reg('plandown.openPinned', (item: Item) => {
    if (item.kind === 'node' && !item.node.task) return panels.openNode(item.root, item.node.path, true);
    const id = item.kind === 'node' ? item.node.task : item.kind === 'task' ? item.id : undefined;
    if (id) panels.openTask(item.root, id, true);
  });

  await load();
}

export function deactivate() {}
