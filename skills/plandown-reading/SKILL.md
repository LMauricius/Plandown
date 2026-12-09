---
name: plandown-reading
description: How to look up and interpret Plandown tasks (types, titles, properties and roles, descriptions, links and their reverses, time rollups, diagnostics), and how they appear to the user in the browser GUI and the VSCode extension. Use when answering questions about a Plandown folder's tasks or explaining what the user sees.
---

# Reading Plandown tasks

## Looking things up

With a `plandown-…` MCP server, read through its tools, in rising cost, and stop once the answer is clear. Tools name tasks by short ids (`c-crash`); take them from `find`, `outline`, `get` or `focus`.

| Need | Call |
|---|---|
| Overview of a folder, file or task | `outline` with `path` or `under`, a small `depth` |
| Tasks by title words | `find` with `text` and `fields: ["title"]` (one line per task) |
| Judge text matches without reading the tasks | `find` with `text` and `context: 1` or more |
| Filter | `find` with `type`, `done`, `where`, `under`, `path`; page with `offset` |
| Links | `get` with `fields: ["links"]`, or only the link type names needed |
| A few properties | `get` with `fields: ["props"]` and `props: [...]` |
| Exact text, or where it lives | `get` with `fields: ["text"]`, or `fields: ["file"]` for `path:line` |
| "This task", "these tasks", "what I'm looking at" | `focus` (the open page, the selected tree rows, VSCode's active file and line) |
| The vocabulary | `format` (see `plandown-format`) |
| Problems | `check` (folder, `file` or `id`) |
| Show the user a task, group or view | `open` (VSCode only; keeps the keyboard focus) |

Decide from titles first, then links; read descriptions only of tasks that matter. Without a server, read the files (syntax in `plandown-files`).

## Interpreting a task

- **Type** (`[Bug]`, `[Task]`, `[Note]`, ...) says what kind of thing it is. The format gives each type a short description and maybe a color; read it with `format` when a type is unfamiliar.
- **Title** names the task; with the type it is the identity. The id in URLs and `#id` references comes from the `id` property, else from the title.
- **Properties** mean what the format says, including each one's description. Some play a role:

  | Role | Meaning |
  |---|---|
  | `done` | Finished when `true`. Missing means not done. A type without this role has no notion of completion. |
  | `effort` | Estimated hours. |
  | `spent` | Logged hours. |
  | `timer` | Set while a timer runs: work is in progress right now, since that moment. |
  | `id` | Explicit id, kept across renames. |

  An undeclared property is kept but warned about: treat it as informal data.
- **Description** is Markdown: why the task exists, what is expected, and how. ```` ```mermaid ```` blocks are diagrams; a `#id` in the text points to another task. The MCP text shows the title as `# [Type] Title` and description headings from `##`, whatever their levels on disk. The headings are always relative to the task title, with the title conceptually as a top-level heading.
- **Checkboxes** on reference bullets (`- [x] [Task] X`) are decoration; only the done property counts.

## Interpreting links

- Every link has two names, one per side: if A `Blocks` B, then B is `Blocked by` A. `get` groups links by the name seen from the task you ask about, so incoming links appear under their reverse name.
- A link may be written by either task, so the file of one task does not show all its links; `get` does.
- `Subtask` / `Parent` form the hierarchy. A task may have several parents (it then appears under each in the tree). Nesting, unlabeled lists and `Parent:` lists all mean the same thing.
- A one-directional link type can only be written from its source side; the target just sees it.
- Read link types literally: `Blocked by` means the task cannot finish first; `Related` is a loose association; a type like `Discovered during` records provenance.

## Time and progress

- Tree rows and `outline` show `spent/effort` hours **including all subtasks** (each counted once), and `✓` for done tasks.
- Spent above effort means the estimate was exceeded.
- A group (folder or file) whose tasks are all done reads as finished; one without tasks never does.

## Diagnostics

Problems never stop loading; they are listed with `file:line` and a severity. Errors (an unknown type, a reference to a task with no heading, a disallowed link, bad YAML, a shared id) mean part of the data is ignored: a dropped link really is missing from the graph. Warnings (an undeclared property, an old-style block, a heading used as a label) mean the data loads but may not be what the author intended. Mention relevant ones to the user.

## What the user sees

Both GUIs run the same editor and read the same files, so they always agree. Describe things in their terms.

**Browser GUI** (`plandown serve`), three tabs:

- **Tasks:** a sidebar tree of folders (📁), files (📄) and tasks, merged as described in `plandown-files`. Each task row has a done checkbox, a type badge in the type's color, the title and `spent/effort h`. Finished groups are crossed out. Clicking a folder or file opens its group page: an outline of everything inside it.
- **Editor** of the open task: title and type at the top; done, effort and spent fields; one field per declared property (date pickers, drop-downs for enums and booleans, the property's description as a tooltip; undeclared ones read-only); the description rendered as formatted Markdown; time controls (start/stop timer, log hours); link lists grouped by the name seen from this task, each linked task as a small widget with its own checkbox and hours; **Stored in** (every file and line where the task occurs).
- **Graph:** tasks as nodes, links as arrows colored per link type (subtask links hidden unless enabled), dashed arrows closing cycles.
- **Time:** every task's effort, spent, their sums over subtasks and progress; overruns in red; totals per type.
- The header shows running timers and a diagnostics counter. Addresses: `/view/<id>`, `/group/<path>`, `/graph`, `/time`.

**VSCode extension:**

- A **Plandown** tree in the activity bar, like the GUI sidebar, with **Mark Done** on hover.
- Each task or group page opens in its own tab (the GUI editor without header and sidebar). Task files open in this view by default; **Reopen Editor With... → Text Editor** shows the Markdown. `plandown-format.md` always opens as text.
- Diagnostics appear in the **Problems** view and underline lines; running timers appear in the status bar.
- **Show Graph** and **Show Timeline** open the graph and time views.

Titles fill tree rows and widgets, so they are what the user scans; descriptions appear only once a task is open.
