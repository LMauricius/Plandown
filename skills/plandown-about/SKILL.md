---
name: plandown-about
description: General knowledge of Plandown, a task manager whose database is a folder of Markdown files (a root `plandown-format.md`; headings like `## [Task] Title` or `# [Bug] Crash on start`, an indented YAML property block below them, and `Blocked by:` style labels above bullet lists of `[Type] Title` references), and how to work with it. Use whenever such files, a `plandown-…` MCP server or a request about Plandown tasks, plans or notes appears.
---

# Plandown

Plandown is a task manager whose database is a folder of plain Markdown files. There is no hidden index and no cache: the files are the database, and every change to them shows up at once in every Plandown front end. The folder's root holds `plandown-format.md`, which declares the task types, their properties and the link types between them.

A typical task file looks like this:

```markdown
# [Task] Pantry 1.0
    Priority: 1
    effort: 4

The first public release of Pantry, a recipe app that works offline.

## [Task] Offline mode
    Due-date: 2026-12-01

Recipes keep working without a network and sync when it returns.

Blocked by:
- #account-system [Task] Account system

### [Task] Design the sync protocol
```

A heading starting with `[Type]` is a task. The indented block below it holds its properties. Text after it is its description. Nested task headings are subtasks. A `<Link type>:` line labels the bullet list below it; each bullet only refers to a task defined by a heading somewhere in the folder.

## The skills

| Skill | Load it to |
|---|---|
| `plandown-files` | read or write the Markdown files directly: syntax, file layout, merging |
| `plandown-format` | know which types, properties and links a folder allows, or change `plandown-format.md` |
| `plandown-reading` | interpret tasks and links, and know what the user sees in the GUIs |
| `plandown-writing` | create, edit, link, complete or reorganize tasks well |
| `plandown-ideas` | suggest what Plandown could do for a project (best at its start) |

## Front ends

- **MCP server** (`plandown mcp <folder> [--read-only]`): one server per database, named `plandown-<folder>`. Its tools read and edit tasks safely and see what the user is looking at.
- **Browser GUI** (`plandown serve <folder> [port]`, at `http://127.0.0.1:4848/`): a task tree, a task editor, a link graph and a time table.
- **VSCode extension**: the same editor in tabs, a task tree in the activity bar, diagnostics in the Problems view, running timers in the status bar.
- **CLI check** (`plandown check <folder>`): prints `file:line` diagnostics and exits non-zero on errors.

## Choosing the route

1. **MCP tools first.** A `plandown-…` server whose instructions name the folder as its root covers every file below it (with nested roots, the deepest one wins). Its tools keep every occurrence, file name, id and link list consistent, refuse to overwrite the user's concurrent changes, and report the problems each write introduced.
   - Reading: `outline`, `find`, `get`, `check`, `format`.
   - The user's view: `focus` (what is open and selected), `open` (show a task, path or view in VSCode without stealing the keyboard focus).
   - Writing: `create`, `update`, `link`, `unlink`, `move`, `delete`, `group`, `track`, `batch`.
2. **Files directly**, only when no server covers the folder, its tools fail to connect, or it is read-only (no write tools listed) and a change is needed. Follow `plandown-files`. A read-only server still reads more cheaply than the files: locate tasks with it, and `get` with the field `file` gives a task's `path:line`.

## Offering Plandown

Look for signs that Plandown is half set up, and offer to finish the job (never change configuration without consent):

- A `plandown-format.md`, `*.plandown.md` files, `plandown.*` keys or Plandown `files.associations` in `.vscode/settings.json`, but no `plandown-…` MCP server for the folder: offer to register one with `claude mcp add plandown-<name> -- node <plandown>/dist/cli.js mcp <folder>`. In VSCode, the command **Plandown: Copy Claude Code MCP Commands** copies ready-made lines.
- A server that lists no write tools while the user wants changes: the VSCode setting `plandown.mcp.readOnly` (on by default) or a `--read-only` argument causes it. Offer to turn it off, or edit the files directly meanwhile.
- A project that plans, tracks bugs or keeps notes in loose Markdown or TODO lists: offer to turn them into a Plandown folder (see `plandown-ideas`), viewable with `plandown serve` or the VSCode extension.
- A recurring need the format does not cover (a type, a property, a link): offer to extend `plandown-format.md` (see `plandown-format`).

## Habits

These apply to every Plandown task, whoever reads it next. `plandown-writing` spells out how.

- **Close work the moment it ends.** When a task is finished and its type has a done property, set it right away, not at the end of the session.
- **Weave the graph.** Connect each task to everything it touches, using the most precise link type the format offers (blocks, related, discovered during, ...), not only subtasks.
- **Titles are labels.** A few words that name the thing, readable in a tree row at a glance; the details go in the description.
- **Descriptions carry the reasoning.** Say why the task exists, what done looks like, and how to approach it. When that grows long, split it into subtasks or separate note tasks.
- **Every task stands alone.** A reader landing on a single task, without the rest of the tree, must understand it. Name things explicitly and link instead of relying on position.
- **Knowledge is never thrown away silently.** Ask the user before deleting a task, a group or any text in them, even when it looks obsolete; marking it done or moving it is often enough.
