The core library would own all of the MCP logic, and each host only plugs in what it alone knows (what you're looking at, and how to open views). This is the same seam idea as the GUI's `api` object.

## Shape

```mermaid
flowchart LR
  P[Plandown store] --> M[mcp.ts handlers]
  H[Host hooks: focus, open] --> M
  M --> S[stdio: cli.js mcp dir]
  M --> W[HTTP: /mcp on server.ts]
  W --> E[VSCode extension]
  W --> B[Browser GUI via serve]
```

- **`src/mcp.ts`**: `mcp(pd, host?)`, where `host = { focus?(): Focus | undefined; open?(target): void }`. Without a host (stdio), it still serves data and edits.
- **Transports:**
  - `cli.js mcp <dir>` over stdio, which works with no VSCode.
  - An `/mcp` route mounted on the existing `server.ts`, so the GUI and MCP share one port and one `Plandown`.
- **Focus also works in the browser:** the GUI reports its current view through `api` (e.g. `POST /focus`), so plain `serve` gets "current task" as well.

## Functionality

**Resources** (things you can @-mention in Claude Code):
- `plandown://format`: the effective format (types, property schemas, link types and reverses, `$meta.roles`). This replaces most of the `plandown-format` skill at runtime, because it's the *resolved* format, built-in fallback included.
- `plandown://task/{id}`: a resolved task (home location, props, description, edges in both directions, time rollup, diagnostics).
- `plandown://focus`: the focused tab or view, plus the tasks selected in the tree. This is the answer to your original question.
- `plandown://diagnostics` and `plandown://tree`.
- Change notifications through resource subscriptions, driven by the store's watcher. I haven't checked how much of this Claude Code honors.

**Tools:**
- Read:
  - `query`, which reuses the filter logic in `tree.ts`.
  - `graph`, which returns a task's neighbourhood to depth n.
  - `time`, which returns rollups and the timeline over a date range.
  - `check`.
- Write: `apply(op)`, mapped 1:1 onto the existing `Op` union (update, create, group, move, delete, link, unlink, start/stop/lap, log). The schema comes straight from the type. The server handles stale-edit retries, so Claude never patches line ranges itself. This is the biggest win: writes are validated and safe against concurrent edits.
- Host-only (shown only when the host provides the hook): `open(target)` to open a task tab, graph or timeline. Claude can *show* you the result instead of describing it.

**Prompts** (these become slash commands such as `/mcp__plandown__focus`):
- `focus`: pull the focused task into context.
- `breakdown`: plan subtasks for the focused task, then `apply` them.
- `status`: a progress and time report for a subtree.

## Extension controls

- A setting such as `plandown.mcp.enabled`, plus a status-bar item to start or stop the server and show its port.
- One server per window, on a random port with a random token.
- **Registration:**
  - For VSCode's own agents: `vscode.lm.registerMcpServerDefinitionProvider` (standard API, no config files).
  - For Claude Code: a command that runs or copies `claude mcp add --transport http plandown <url> --header "Authorization: Bearer <token>"`, scoped to this project only.
- Several roots per window: one server for the window, with a `root` argument on tools and resources (the same pattern as `?root=` in the virtual URIs).

## What the skills become

- `plandown-format`: mostly superseded by `plandown://format`. Keep a short version for editing the format file itself.
- `plandown-tasks`: still needed when Claude edits `.md` files directly (no server running). With MCP it shrinks to "prefer `apply`".

## Must-haves

- **Auth on `/mcp`:** a bearer token plus `Host` and `Origin` checks (DNS rebinding). Add the same checks to the GUI routes, because `server.ts` is exposed today too. I'll note that as a known issue if you agree.
- **Read-only mode** (`--read-only` and a setting), for people who want Claude to look but not touch.
- **Size limits:** `query` and `graph` need paging and depth caps, so a big folder can't flood the context.

Unresolved questions:
- Use the official MCP SDK (one dependency, keeps up with spec changes) or hand-roll JSON-RPC (no dependency, but protocol drift becomes your debt)? I'd go with the SDK.
- Writes on by default, or opt-in?
- Should the browser GUI report focus too, or only the extension?
- Should the extension register itself with Claude Code automatically (it would write user config), or only offer a copy command?

I didn't check how Claude Code handles resource subscriptions or @-mentions of HTTP resources. Test both before relying on `plandown://focus` updating live.