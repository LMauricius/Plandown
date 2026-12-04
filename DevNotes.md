# Dev notes (local, not for release)

## Architecture

```mermaid
flowchart LR
  md[markdown.ts: lines to nodes + ranges] --> fmt[format.ts: types, schemas, link flips]
  md --> db[db.ts: merge occurrences, edges, validation, totals]
  fmt --> db
  db --> edit[edit.ts: Op to line edits, pure]
  edit --> store[store.ts: Plandown class, I/O, queue, watch]
  store --> server[server.ts: HTTP + SSE]
  server --> gui[gui/app.ts: DOM GUI]
```

- Identity = `[Type] Title`. Home occurrence = first with props/desc.
- Edits are line-range replacements computed from the last parse; store refuses if disk text differs.
- `Parent` edges are normalized to `Subtask` (flipped) in `db.edges`.
- GUI imports types only; `api` object is the single transport seam.

## Decisions taken without asking

- Lists follow CommonMark (user choice, 2026-11-11, replacing "a blank line ends a list"): blank lines allowed after a label and between items; a list ends at a non-list line or a different marker kind (`sameMarker`). Reason: Prettier inserts those blank lines and lost 9 of the demo's 22 links. Appending an unlabeled list after a `-` list writes an explicit `Subtask:` label (`endsList`), since it would otherwise join that list; `addItem` treats `Subtask:` and unlabeled lists as the same list. Breaking for files that separated lists with a blank line only. Removal tidies blank lines (loose items, whole labeled lists).
- Tasks are headings only (user choice, 2026-11-11). A bullet is a reference: `Node` kept with empty body fields (no `indent`), nested content is plain text, not scanned; a nested ```yaml fence or task bullet warns (old bullet tasks would lose data silently). A `[Type] Title` without any heading is no task: error per bullet, edges dropped, removed from `occ` (no placeholder tasks, so every edit op can assume a heading home). `create` with `parent` writes a sub-heading (`subSlot`, shared with move; past level 6: level-1 heading at the file end + reference). Labels must be paragraph lines: a heading ending in `:` above a task list is no label (warning, list becomes Subtask); non-task heading sections are scanned from the heading line so this is seen.
- Non-colon text directly above a task list still yields Subtask (lenient).
- Undeclared `[X]` prefixes are tasks with an error, not ignored.
- Property blocks (user choices, 2026-11-11): headings use a 4-space indented block (MultiMarkdown-like, renders as indented code), bullets a ```` ```yaml ```` / `~~~yml` fence (after Slidev's "block frontmatter"). Headings accept fences too. (Bullets once needed fences: GFM and Prettier merge indented lines into an item's title, tested with Prettier 3.3.3.) Blank lines may precede the block because Prettier inserts one after headings and in loose list items; a demo copy run through Prettier keeps every property. `---` blocks: a closer turns the YAML into a setext H2 (Prettier rewrites it as ATX), so they are legacy, read with a warning and converted on the next props edit. A heading's indented block may end with a `---`/`...` line (indented or not, blank lines before it allowed), kept on rewrite. Indented blocks take any width (user choice, 2026-11-26): the first line sets it (a bullet or fence there opens a list/fence instead), writes keep it (4 spaces for converted blocks). Writes add a blank line after the block. One `propsAt` serves pass 1 and `readProps`. Top-of-file frontmatter as task props was discussed and postponed (open: which task it attaches to, precedence, move/delete must carry it since it lies outside `block`).
- Timer state stored in md (`started`), not in GUI memory.
- Default format lives in `src/plandown-format.md` (copied to `dist/`, read by `store.ts` each load), not code (user choice, 2026-11-11): `[*]` props (`done`, `effort`, `spent`, `started`, hours) + plain `[Task]`. A folder's own format file replaces it, `[*]` included (user choice), except roles. `[*]` is parsed first, merged into every type's props (first), removed from `types` (unknown as link target), links under it rejected.
- Roles (user choices, 2026-11-11): `$meta.roles` maps role → prop name (`done`, `effort`, `spent`, `timer`; type fixed per role in `ROLES`); no code reads props by name. `[*]` roles merge under a type's own, then one role per prop (checked after merge), then fallback: unset role → same-named prop as the built-in `[*]` roles name (built-in `[*]` only, user choice), if type fits and prop is free. `Format.roles` = the file's `[*]` roles (the fallback source). Missing role = feature off (no checkbox/fields/timer; timer ops throw; nodes count only tasks with a done role). GUI and VSCode read roles inline (`roleKey`/`roleVal` in app.ts; they import library types only); library uses `roleValue`. `taskControls` columns are keyed by role, so lists align across differently named props.
- Recursive folders (hidden ones skipped, symlinks not followed); natural sort on relative paths. Nested `plandown-format.md` ignored (reserved for sub-formats).
- Sidebar tree (`tree.ts`) is built with the db, not in the GUI, so a VSCode TreeView can reuse it. Merges: file+folder by stem; file+single top-level task by slug (title or id). Top-level is per file (parents homed elsewhere ignored), so a subtask in its own file still merges; a merged node's `tasks` holds its task's subtasks minus those its kids show, so front ends never draw the same task as both a row and a kid node. A task-merged node counts as a task for placement (new tasks and groups go next to it). Renaming a merged task renames its file and folder; collisions refuse the rename.
- Tree selection (`pick`) is separate from navigation (`sel`, or `node` for a group/file page); `.sel` marks the picked row, `.cur` the open page.
- Sidebar and group pages share one traversal (`outline` → `visible` in app.ts). Fold state keyed by row key (`near\0id`, `path\0`): sidebar stores user overrides (Map, true/false; default collapsed; current row's unset ancestors open transiently), group pages a collapsed set; browser: sessionStorage on `pagehide` (user choice), with the tree's scroll offset; VSCode tab: webview state. Group pages in VSCode reuse the `plandown.task` custom editor (`?node=` URIs; user choice). Tree clicks expand via `reveal` (needs `getParent`, so items carry `parent`); a click on the row of the page already shown in the active group toggles it with `list.toggleExpand` (no collapse API; acts on the focused row).
- Moving (`move` op, user choices): only the home block moves (list references elsewhere stay), plus same-file subtree roots (descendants homed at the file's top level) when the file changes. A task merged with a node always moves as the node (`moveNode`), and its Subtask link moves too (old parent: `from`, the dragged row's parent, else the task merged with the parent node; new: target task, else the target node's task). Nodes go into any node; a task target means its merged node, else its home file's node. Homes are headings: nest under the parent with shifted levels; next to a sibling's reference bullet or past level 6, level 1 at the end of the file plus a reference bullet. Drops: into a row's middle, before/after a task row's top/bottom quarter, node rows are into-only over their whole height (edge zones meaning "into the parent" made half of each folder row drop elsewhere; reported as a bug). Sources are any link `resolveLink` (`src/gui/links.ts`) understands, so no private drag format. Files left blank by a task move are deleted (`Plan.prune`, user request); folders emptied by node moves stay (they are groups). VSCode tree: drops into rows only (no between-row API).
- Drag and drop (user choices, 2026-11-12): one resolver `resolveLink(db, link, bases)` in `src/gui/links.ts` (types-only imports, so the page loads it; re-exported by the library for the extension). Forms: tab virtual URI (`?id=`/`?node=`, `root=` must equal `bases[0]`), `/view/`/`/group/` paths of any origin (a miss falls through to files), file paths/`file:`/`vscode://file/` with `#anchor`. Absolute and workspace-relative paths only with `bases` (root, workspace folder): VSCode host, its webviews (`data-bases`), and a server started by the extension (`serve(pd, port, bases)` → `/api/bases`); the CLI server sends none (no local paths leak, no suffix guessing). Drag-out URI in webviews and from the tree: file URI + `#anchor` (`diskLink` under `data-root-uri`, `dragUri` in tree.ts): exact root, opens the file on the editor area. Zones (`dropZone`): sidebar (base: root), group page outline (base: the page node; same into/before/after rules), link lists (`linkZone`: before/after by item halves, else append). Link lists only link (user choice, Subtask too): not linked → `link` with `sibling`/`after`; own bullet → `link` reorder (moves the item with nested lines, re-indented/re-marked to the target list); heading Subtask → `move`; incoming → refused (toast). Unknown links → toast (webview) / warning (tree). Empty space: `#tree::after` 3em, outline `padding-bottom`.
- Description = body (`own`) minus task-list spans → `Task.body` alternates texts and `{ links }`. Heading body runs over non-task sub-headings. `update.body` is per gap; fewer texts than gaps keep trailing gaps (lists appended meanwhile), more texts are rejected.
- Task mentions outside the tree are `taskRef` chips (type bubble first); link lists add `taskControls` (done, effort, spent, "+h" spinbox, timer; each commits immediately, own values only). Both are meant for reuse by future views.
- GUI editor (`gui/mdedit.ts`): live-preview over raw source (lossless), markers absolutely positioned outside what they mark, shown when caret near. Own undo stack (DOM is repainted per input). Tables (GFM): rows stay `div.ln` with `display: table-row`, so the anonymous table box aligns columns without breaking the 1:1 line mapping; no source re-padding (lossless). Shared fixed toolbox. Save/Revert page-wide in the title row; links save immediately into description slots refilled by `live()`.

## VSCode extension

- Native TreeView (user choice) over `db.tree`; task tabs reuse the GUI page in tab mode (`data-view`), so editor logic is not duplicated.
- Roots: `plandown-format.md` up to `plandown.searchDepth` below a workspace folder; nested roots dropped.
- Tab key = root + task id; node pages key by `/path`. A file's editor is the tab of its tree node (by stem): merged task, else node page; node/task pages with a file open on the file URI (folder-only nodes stay virtual: no custom editor takes a folder). Rename rekeys (host sees the op's returned id); delete closes.
- `retainContextWhenHidden` on (user accepted the memory) so unsaved forms survive tab switches. Tabs restored via serializer from the GUI's `setState(body.dataset)`.
- Tree checkboxes: `manageCheckboxStateManually`, else VSCode ticks children.
- Running timers lost their header spot in tabs (status bar not wanted).

## MCP server (implemented 2026-12-03, plan in MCP.md)

- SDK kept as optionalDependency (user choice over a hand-written JSON-RPC loop); `mcp.ts` imports it dynamically, `tools()` testable without it. VSCode engine bumped to ^1.101 for `lm.registerMcpServerDefinitionProvider` (user choice); definitions run `process.execPath` with `ELECTRON_RUN_AS_NODE`.
- `npm install` in `vscode/` must use `--install-links`: a plain install turns `node_modules/plandown` into a symlink to `..`, and the build script's `rmSync('node_modules/plandown/dist')` would then delete the root `dist`. npm also reformats the compact package.json files; restore the formatting by hand.
- `Plandown.write(op)` returns `{ id, files, before, after }` (taken inside the queue); `apply` wraps it. `StaleError` marks refusals safe to replan; the MCP handler retries once.
- `shiftHeads` is now parser-based (writes); reads shift from `pf.heads` with a binary search (`shifted`), so loading stays O(range) per gap.
- `get` diagnostics are numbered within the task text (1 = title line), so they point into `text`. `outline` stops counting left-out rows at 10000 (shared subtasks make deep outlines exponential). Limits are capped (find 500, outline 2000 rows / depth 10, check 1000).
- Body edits under a kept property block get a blank line (`update`, only when no props edit is planned; the GUI always sends props, so its output is unchanged).
- Skills only gained a pointer to the MCP tools/resource; they are still needed for direct file edits.

## Roadmap

- VSCode: watch for `plandown-format.md` created after activation (now only on rescan triggers); the `file:..` dependency is installed as a copy (`--install-links`, so packaging can include it); `npm run build` refreshes its `dist` from the root build.
- Graph: dummy nodes for long edges (see `shortcut:` in app.ts).
- Time log per day (`spent` is a total today) if per-day allocation reports are needed.
- Sub-formats: `plandown-format.md` inside a subfolder extending the root format for that subtree.
- Editor: list continuation on Enter, per-line repaint for long descriptions, fuller CommonMark inline subset (see `shortcut:` in mdedit.ts).
