# MCP server plan

Implemented as planned (2026-12-03), with these details settled during implementation: `get` numbers diagnostics within the task text; `find`, `outline` and `check` cap their limits; `outline` stops counting left-out rows at 10000; `Plandown.write` reports what a write did; the stale-edit retry covers refusals at write time only (see `KnownIssues-MCP.md`).

An MCP server lets Claude (or any MCP client) read and edit the tasks of a Plandown folder, and point the user's attention at tasks in an open VSCode window. The core library owns all MCP logic; each host only plugs in what it alone knows (what the user is looking at, and how to open views). This is the same seam idea as the GUI's `api` object.

## Constraints

- GUI code stays as it is, except for cleanup.
- Existing operations keep their behavior. The library changes below only add optional `Op` fields and new helpers, and every current test must still pass unchanged.
- Agents are expected to make many short edits, often to a part of a description, so small edits must be cheap in tokens and safe against concurrent changes by the user.

## Shape

```mermaid
flowchart LR
  C[Claude Code / MCP client] <-->|stdio| M[cli.js mcp dir: mcp.ts handlers]
  M --> R[Plandown root, own instance]
  M -->|one request per connection| E1[VSCode window A]
  M -->|one request per connection| E2[VSCode window B]
```

- **`src/mcp.ts`**: `mcp(pd: Plandown, { readOnly? })` returns the server; the host tools find hosts through the [host sockets](#host-sockets). Without a host, data and edits still work.
- **Roots:** one server per root, so no tool takes a `root` argument. Several roots appear in Claude Code as several servers, each registered under its own name (`plandown-<slug>`, where the slug comes from the folder name and gets a numeric suffix on collision). Claude Code namespaces tools per server (`mcp__plandown-work__find`), so roots never mix.
- **Transport:** `cli.js mcp <dir> [--read-only]` over stdio. The MCP client spawns it, so there is no port, token or stale registration. In this mode nothing may write to stdout except the protocol (`cli.js` logs with `console.log` in its other modes; the watcher already logs to stderr).
- **Own `Plandown` instance with its watcher running** (`pd.watch`): the process reads and writes the files directly, and reads never see a stale database. Running alongside the extension's instance is safe (stale edits are refused, the watchers reload).
- **Dependency:** the official MCP SDK as an optional dependency, loaded only by `cli.js mcp`, so library and GUI users do not install its dependency tree. The server uses the SDK's low-level `Server` with hand-written JSON Schemas (no zod); the checks in `edit.ts` remain the real validation. Server name and version come from `package.json`.

## Task text

Claude reads and writes a task as Markdown text, and every tool shares one view of it.

- **Task text:** the home occurrence's title line, property block, description and link lists: the lines from the title to the end of `node.own`, trailing blank lines dropped. Subtask sections below it belong to their own tasks and are not part of it.
- **Heading levels:** the title reads as level 1 (`# [Type] Title`) whatever its level on disk, and every other heading in the text shifts by the same amount; writes shift back. Headings come from the parser (`pf.heads` for reading, a parse of the new text for writing), so fenced code and YAML comments in property blocks never shift, as in `reshape`. A non-task heading at level 1 would end the task's section, so writes refuse it.
- **Description:** the description texts only (the gaps between link lists), joined by a blank line. Link lists are read through `get` links and changed through `link`, `unlink` or an in-place edit.
- **Subtasks in descriptions:** a task heading at level 2 or deeper inside written text is allowed. It becomes a subtask section, and the text after it (up to the next heading of its level or above) belongs to that subtask.
- **Properties** appear in the task text exactly as written on disk (an indented or fenced YAML block).

The GUI keeps its own convention (description headings relative to the title, `body` as one text per gap).

## Resources

None. The effective format is the `format` tool, since every client calls tools while few agents read resources unprompted; `get` covers per-task needs.

## Tools

General rules (stated once in the server's [instructions](#server-instructions)):
- Tools name tasks by their short ids (`Task.anchor`, see [Task ids](Database.md#task-ids)): `c-crash` for `[Bug] C++ crash`. Ids survive renames when the type has the `id` role (Plandown pins them); otherwise an id follows its title, and every write returns the id afterwards. The full `[Type] Title` form appears only in Markdown (task texts, descriptions, outline rows) and is never accepted as an id. A shared id names no task; using it is an error that points to `check`.
- A tree path is a node's `/`-separated stem relative to the root (`work/plan` for `work/plan.md` and the folder `work/plan/`); `''` is the root.
- Plain text results (`outline`, `check`, `format`, line rows of `find`, `"OK"` of writes) are text; the others are compact JSON. Errors are tool errors (`isError`) carrying the message from `edit.ts` or the store.

### Read

- **`find({ text?, type?, done?, where?, under?, path?, offset = 0, limit = 50, fields?, props?, context = 0 })`**: tasks in file order, as `{ id, match?, ...fields }` entries plus the total count.
  - `offset`: matches to skip before the page starts, so a large folder is walked in small pages.
  - Line rows: when every requested field is `type`, `title` or `file` (none counts) and `context` is 0, the result is text instead: one `id<TAB>value…` line per task in the requested field order, then `rows from-to of total` when the page does not show every match (`No tasks` when nothing matches).
  - `text`: a case-insensitive substring of the task text as written in its file (title line, property block, description, link lists).
  - `context`: with `text`, `match` holds that many lines centered on the first matching one (each cut to 200 characters), so Claude can judge relevance without reading the task. 0 shows no match.
  - `fields`, `props`: as in `get` (none by default); `fields: ["title"]` says what each task is.
  - `type`: one type name. `done`: compared with the `done` role's value; tasks whose type has no such role never match.
  - `where`: property values that must match exactly (`{ "status": "open" }`).
  - `under`: a task id (its Subtask descendants). `path`: a tree path (tasks homed in files at or below it). Separate arguments, since a task id and a tree path may be spelled alike.
  - No cursor: past the limit, Claude narrows the query.
- **`outline({ under?, path?, depth = 2, limit = 200, fields? })`**: a compact indented outline, one row per line.
  - Without `under` (or with `path`) it follows the tree: folders and files as `- name/` and `- name.md`, nodes merged with their task as the task row, then top-level tasks; task rows expand through their Subtask links. With `under` (a task id), it starts at that task.
  - Task row: `- id: [Type] Title`, then ` ✓` if done (types with the `done` role), then ` 2h/5h` (spent and effort totals from `db.totals`, when not both zero), then ` (+3)` if `depth` hides children. `fields` keeps only some of `id`, `task`, `done` and `time`.
  - Shared subtasks appear under every parent; a task already on the current path is printed once more without children (cycles).
  - Past `limit` rows, a last line says how many were left out.
- **`get({ ids, fields?, props? })`**: one entry per id, `{ id, ...fields }`; an unknown id yields `{ id, error }` instead of failing the call. At most 50 ids.
  - `fields`: any of `type`, `title`, `props`, `description`, `links`, link type names (`Subtask`, `Blocks`, `Parent`, …), `text`, `diagnostics` and `file`. Default: `props`, `description` and `links`. A name that is neither a field nor a link type of the format or of a loaded link is an error listing the known names; so are an unknown `type` or `where` property in `find` and an unknown `file` in `check`.
  - `props`: the property names to return (default all). Names the task does not have are left out.
  - `links`: every link of the task as short ids, grouped by link type name as the task itself would label it: outgoing edges under their type, incoming ones under their reverse (an incoming Subtask link is `Parent`). Link type names in `fields` (without `links`) return `links` with only those groups; a group the task lacks is an empty list.
  - `text`: the whole task text, exactly as in-place edits match it.
  - `diagnostics`: those on the task text's lines, as `line: severity: message` strings.
  - `file`: `path:line` of the task's home heading, as `check` prints locations.
- **`check({ id?, file?, limit = 50 })`**: diagnostics as `file:line: severity: message` lines (the format of `cli.js check`), plus a count of those left out.
- **`format()`**: the effective format as text shaped like `plandown-format.md`: a `# [Type] description` section per type with `- name: type, role r, one of …: description` property rows and `Link: Target, … (reverse: R)` lines. With several types, properties every type declares alike are listed once under `# [*]`.

### Write

Absent in read-only mode.

- **`update({ id | ids, title?, type?, props?, description?, old?, new?, all? })`**:
  - `ids`: up to 200 task ids instead of `id`, each changed the same way by its own write. Failures do not stop the others. The result is `"OK"`, or an object holding, by id, every result that is not (`{ error }` for failures).
  - `title`, `type`: rename or retype (every occurrence, and the merged file and folder name).
  - `props`: a merge patch (RFC 7386, recursive for nested maps): a value sets a key, `null` deletes it, omitted keys stay. An empty string deletes the key too, as `update` already does.
  - `description`: replaces the whole description. The new text goes before the first link list and the other description gaps are emptied, so text that sat between or after lists moves above them. If the new text contains task headings, the part from the first one on goes after the link lists (at the end of `node.own`), so the lists stay with this task.
  - `old`, `new`, `all`: an in-place edit of the task text, following Claude Code's Edit tool. `old` must be non-empty and match exactly (line endings normalized to `\n`), once unless `all` is set; otherwise the error says how many matches it found. `new` may be empty. The result is written literally, so whatever it adds (properties, link bullets, task headings) is parsed and validated like a hand edit, and problems come back as diagnostics.
    - A replacement that changes the title line is applied as a rename: other occurrences and the merged file and folder follow. The line must still parse as a level-1 task heading.
    - `old`/`new` cannot be combined with the other fields in one call (the in-place edit replaces the task text as one range).
- **`create({ type, title, parent?, near?, file?, props?, description? })`**: one atomic write, the new heading together with its properties and description (written in that order; task headings in the description become subtasks). Placement as in the `create` op: under `parent`, else into the file `near` picks or `file`, else the first file.
- **`move({ id, parent?, near?, before?, after? })`**: `before` and `after` take a sibling id (mapped to the op's `sibling` and `after`). At least one of `parent`, `near`, `before` or `after` is required. The op's GUI-only `path` and `from` are not exposed.
- **`delete({ id })`**: removes every occurrence; nested subtask sections go with a removed heading.
- **`link({ from, type, to })`**, **`unlink({ from, type, to })`**, **`group({ name, near? })`**: thin mappings onto their ops.
- **`track({ id, action: 'start' | 'stop' | 'lap' | 'log', hours? })`**: the timer ops in one tool; `hours` only with `log`.
- **`batch({ ops })`**: up to 200 write tool calls, each `{ tool, ...arguments }`, run in order as separate writes, so later ops see what earlier ones did (a created task's id included). It stops at the first error. The result is `"OK"` when every op returned it, else the list of results so far, the last being `{ error }` when one failed.

Each write returns only what the caller cannot predict, since bulk edits repeat the result per task: `"OK"` when there is nothing to report, else `{ id?, removed?, diagnostics? }` with the non-empty parts:
- `id`: the task afterwards, when it differs from the id given (a created task, a rename without the `id` role, an explicit `id` change; a group or moved node gives its tree path).
- `removed`: the task ids that no longer exist (a `delete`, or a description edit that dropped a subtask heading), apart from the old id of a renamed task.
- `diagnostics`: only those the write introduced (the multiset of file, severity and message before and after), so old problems do not repeat on every call.

On a stale-edit error the handler retries once. The store throws that error before writing, and every operation, the merge patch and the in-place edit included, is planned again against the reloaded state, so the retry is safe. An `old` that no longer matches after the reload is an error, never a guess.

### Host

Always registered (also in read-only mode), since a host may start later; without one they answer "no VSCode window shows this folder".

- **`focus()`**: what the user looks at in this root:
  - `view`: the active Plandown tab (`{ id }`, `{ path }` or `{ view: 'graph' | 'time' }`), if any.
  - `selection`: the selected tree tasks.
  - `editor`: the active text editor's `{ file, line, id? }`, where `id` is the innermost task whose occurrence contains the line.
  - Hosts answer with task ids (`[Type] Title`); the tool maps them to short ids, and `open` maps the other way, so the host protocol never changes with the id scheme.
- **`open({ target, pin?, reveal? })`**: `target` is `{ id }`, `{ path }` or `{ view: 'graph' | 'time' }`. Opens a preview tab without taking the keyboard focus, so the user keeps typing in Claude Code; `pin` opens a pinned tab instead, `reveal` also reveals the row in the tree.

### Annotations

The read tools and `focus` are `readOnlyHint`; `update` and `delete` are `destructiveHint`; `open` is `idempotentHint`. Claude Code's permission rules can then gate them separately.

## Server instructions

The `instructions` field carries the shared rules once, so tool descriptions stay one line each:
- The root's absolute path, so Claude picks the right server for a file it is editing.
- Ids and tree paths, as above.
- The task text view and its heading levels.
- Reading strategy: decide from titles first (`outline`, `find` with `fields: ["title"]` or `context`), then read links (`get` with `fields: ["links"]`), and read descriptions only for tasks that look relevant. Request only the properties needed.
- Editing strategy: prefer `old`/`new` for small edits, `props` patches for properties, and `link`/`unlink` for links; `description` only for full rewrites.
- Merge patch and in-place edit semantics, and the write result shape.
- `format` lists the types, properties and link types.

## Library changes

All additive; the GUI keeps sending the fields it sends today.

- **`Op.update`** gains `patch` (merge patch), `description`, and `old`/`new`/`all`. They are planned inside `edit.ts`, so they run in the store's queue against the current state: parallel tool calls on one task never lose an update, and an in-place edit whose `old` no longer matches fails instead of overwriting the user's changes. The GUI's full-set `props` and `body` stay as they are (see `KnownIssues-Edit.md`).
- **`Op.create`** gains `props` and `description`, written with the heading in one edit.
- **`markdown.ts`** gains the task text view (`taskText`, and its inverse for writing), shared by `get` and in-place edits.
- **`db.ts`** takes `subtree` from `edit.ts` (exported, used by `move`, `find` and `outline`).
- **New `query.ts`**: `find`, `outline` and the `get` field selection, pure functions over `Db` (and the parsed files for `text`), unit-tested without disk.
- **`store.ts`** creates missing parent folders of a created file (fixes the `ENOENT` in `KnownIssues-Edit.md`).
- **Short ids**: `db.ts` gives every task an id (`Task.anchor`, looked up through `Db.anchors`) and resolves `#id` references; `edit.ts` keeps ids stable (numbered on create, pinned on rename) and rewrites references when they change. See [Task ids](Database.md#task-ids).

## Host sockets

- **Endpoints:** every host (each VSCode window showing the root) listens on its own socket, `<hash>-<pid>`: in `$XDG_RUNTIME_DIR/plandown/` (fallback `os.tmpdir()/plandown-<uid>/`) on Unix, as `\\.\pipe\plandown-<hash>-<pid>` on Windows. The hash is the first 16 hex characters of SHA-256 over the root's `realpath` (lowercased on Windows, where VSCode reports drive letters in lower case), so the path stays far below the socket path limit.
- **Protocol:** one newline-delimited JSON request and one reply per connection; no long-lived connection, no request ids, no reconnect logic. Replies are `{ ok: true, ... }` or `{ ok: false, error }`.
  - `focus`: returns what `focus()` reports, plus `at` (when the window was last active).
  - `open { target, pin?, reveal? }`: if the host does not know the target yet (the MCP process wrote it a moment ago and the host's watcher has not reloaded), it reloads once before opening.
- **Host choice:** for each host tool call, the MCP process lists the endpoints for its root, asks each for `focus` (with a short timeout), and uses the one active most recently. An endpoint that refuses the connection is a leftover of a crashed host and is removed.
- **Security:** the socket directory is created with mode 0700, and refused if it already exists with another owner or wider permissions (the `os.tmpdir()` fallback is shared). Socket files are mode 0600. Node cannot set an ACL on a Windows named pipe, so other local users may connect there. This risk is accepted for now (a connection can only read what the user is looking at and open tabs) and is listed in `KnownIssues-MCP.md`.
- **Host-side API:** a small library function `hostSocket(root, { focus, open })` returning `close()`, which also unlinks the socket file, so the extension and other hosts share the implementation.

## Context budget

Tool definitions are sent with every request, and results stay in the context, so both are kept small:
- Shared rules live once in the server's instructions; tool descriptions are one line each and schemas carry no repeated prose.
- `find` returns ids with an optional matching line, `outline` is plain text, `get` returns only the requested fields and properties, writes return `"OK"` or the unpredictable parts of `{ id?, removed?, diagnostics? }`, never the database. `update ids` and `batch` fold many edits into one call.
- Read-only mode drops all write tools (8 of 14), not just rejects them.

## Extension controls

- Setting `plandown.mcp.readOnly` (on by default), passed as `--read-only` in the registered command.
- One host socket per root and window; adding or removing a root opens or closes its socket, and deactivation closes them all.
- `focus` reads `Panels.active()`, the tree view's selection and `vscode.window.activeTextEditor`; `at` updates on `window.onDidChangeWindowState`. `open` maps onto `Panels.openTask`, `openNode` and `openView` with `keep` set, so the keyboard focus stays where it is (`openView` gains the `keep` parameter the other two already have).
- Registration:
  - VSCode agents: `vscode.lm.registerMcpServerDefinitionProvider`, returning one stdio definition per root.
  - Claude Code: when Claude Code is used (its extension installed, or `~/.claude` present) and a root has no server naming it (workspace `.mcp.json`, or `~/.claude.json` user/local scope), the extension asks to add one to the workspace folder's `.mcp.json`. Plandown entries (args `<launcher> mcp <dir>`, launcher = our shim or name `plandown-*`) that differ from the wanted ones (vanished or renamed root, duplicate, old args or launcher) trigger a second prompt to update them; nothing is rewritten without consent, and other entries are never touched. Both prompts run after each rescan and read-only change. "Don't Ask Again" is stored in workspace state: per root, or per file + exact stale entries.
  - A command also copies one `claude mcp add plandown-<slug> -- node <shim> mcp <dir>` line per root, for other scopes. The shim lives in the extension's global storage and imports the current `cli.js` from a path the extension writes there on activation, so registrations survive extension updates.

## Skills

Every skill points to the MCP tools for its actions and keeps the direct file route as the fallback (no server, a failed connection, or a read-only server when a change is asked for).
- `plandown-about`: what Plandown files look like, the front ends, route choice, offering a missing setup, shared habits.
- `plandown-files`: file syntax, folder layout and tree merging; enough to edit by hand, with the MCP tool for each action.
- `plandown-format`: explains the `format` tool's output; the format file itself has no write tool, so its editing rules stay, followed by `check`.
- `plandown-reading`: read calls (cheapest first), interpreting properties, links and rollups, and what the two GUIs show.
- `plandown-writing`: write calls and their results, plus what makes a task well written and kept current.
- `plandown-ideas`: use cases with fitting formats, for the start of a project.

## Tests

- **Task text:** heading shifts for titles at levels 1 to 6; fenced code and every property block style left unshifted; read and write round-trip byte-identical.
- **`update`:** merge patch (set, delete, nested, empty string); `description` with link lists between and after gaps, and with task headings; `old`/`new` with zero, one and several matches, with `all`, across the property block and link lists, and changing the title line (rename with other occurrences and a merged file); parallel patches to one task through `Plandown.apply` keeping both.
- **`create`** with props and description, into a missing subfolder.
- **`find`, `outline`, `get`:** filters, `under` by id and by path, depth cut and `(+n)`, cycles, field and property selection, link grouping by reverse name.
- **`mcp.ts`:** handlers called directly on a temp folder: write results (new diagnostics only, `removed`), stale retry, read-only tool list.
- **Host sockets:** two hosts with different `at`, a leftover socket file, no host.

## Order of work

1. Library: task text view, the new `update` and `create` fields, `query.ts`, `subtree` move, missing parent folders; tests for each, with the existing suite unchanged.
2. `mcp.ts` with read and write tools, `cli.js mcp` over stdio, handler tests.
3. Host sockets: library `hostSocket`, client side in `mcp.ts`, host tools.
4. Extension: settings, registration and shim, host sockets.

## Future

- **Incremental reload:** after a write, parse only the written files again (from the lines just written) and rebuild the database from the cached parses; a plan with folder changes or a pruned file still does a full load. The watcher skips the reload when every changed file matches its parsed text (the store's own writes). Today every write reloads the whole folder, once in the writing process and once in every other instance.
- **GUI on the new fields:** the GUI sending props patches and in-place description edits would close the overwrite issue in `KnownIssues-Edit.md`.
- **Windows pipe access:** a per-host token in a user-only file, if the accepted risk above stops being acceptable.
- Prompts, resource subscriptions (a live `focus` resource), the browser GUI as a host, and an HTTP transport with auth for remote or shared use; the handlers are transport-agnostic.

## Known gap outside MCP

`server.ts` blocks rebinding and cross-origin writes, but any local process can read `/api/state` and `/api/events` without a token (see `KnownIssues-Server.md`).
