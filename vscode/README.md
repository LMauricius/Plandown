<h1><img src="logo.png" alt="Plandown" height="96"><br>for VSCode</h1>

This extension brings the Plandown task manager into VSCode. It runs the same library and the same task editor as the standalone GUI described in [Usage.md](../Usage.md), so tasks behave exactly alike in both; only the surroundings change.

## Setup

Build the library first, then the extension:

```sh
npm install && npm run build                  # in the repository root
cd vscode && npm install && npm run build
code --extensionDevelopmentPath="$PWD" ../examples/demo
```

The extension is not published on the Marketplace yet, so it runs as a development extension.

## Finding databases

Every folder holding a `plandown-format.md` is a database. The extension searches each workspace folder down to the depth set by **`plandown.searchDepth`** (3 by default; 0 checks the workspace folder only). Hidden folders, `node_modules` and anything excluded by `files.exclude` are skipped. A database inside another database is ignored, because its folder already belongs to the outer one.

Changing the setting or the workspace folders triggers a new search. A `plandown-format.md` created later is picked up by **Plandown: Rescan Workspace** (the refresh button of the tree).

## The Plandown panel

The checklist icon in the activity bar opens the task tree. It holds what the GUI's navigation sidebar holds: folders, files, top-level tasks and their subtasks, merged the same way. With several databases, each one is a top-level entry.

- Click a task to open it in a preview tab. Double-click it, or choose **Open in New Tab** from its context menu, to open a regular tab.
- Click a folder or a file to open its page in the same way: the outline of everything inside it, as described in [Usage.md](../Usage.md#group-pages). Inside a page, clicking a nested folder or file opens its own page.
- Clicking a row also expands it. Clicking the row of the page already shown in the editor collapses or expands it, as clicking a folder does in the Explorer.
- Hover a task row and click **Mark Done** (or **Mark Not Done**) to change its state; subtasks keep their own state. A folder or file whose tasks are all done is crossed out and grayed, as are done tasks.
- Drag a task, file or folder onto another row to move it there, as described in [Usage.md](../Usage.md#moving-tasks-files-and-folders). The tree only drops *into* rows; to place a task before or after another one, drop it on a group page or in the GUI. Dropped onto the empty space below the rows, it moves to the top of its database.
- Besides its own rows, the tree takes any link naming a task, folder or file of a database: Plandown tabs (dragged by their title), files from the Explorer, task links from Plandown tabs, `file:` links, and absolute or workspace-relative paths, with an optional `#anchor` naming a task inside the file.
- A row dragged out of the tree carries its file's link (plus `#anchor` for a task inside a file). Dropped on the editor area, it opens that file; dropped on a group page or a link list, it moves or links the task there.
- Each row shows the task type and, when set, `spent/effort` hours including subtasks.
- Hold **Ctrl** (**Cmd** on macOS) or **Shift** while clicking to select several rows, as in the Explorer. Dragging one of them moves them all.
- **New Task** and **New Group** (in the panel title, or on a row) create next to the selected row, or at the top of the database when nothing is selected.
- **Filter Tasks** lists every task whose title or description contains the text. **Clear Filter** restores the tree.

## Task tabs

Each task opens in a tab of its own, showing the GUI's editor without its header and navigation sidebar. Opening the same task again brings its tab forward. Clicking a task in the tree, or a link to another task (in the link lists, the graph or the timeline), opens it as a preview tab, just like single-clicking a file in the Explorer: the next task opened replaces it. Double-click the tab title, or save a change in the task, to keep the tab open. Middle-click a link to open the task in a regular tab right away. A tab follows its task when you rename it and closes when you delete it.

**Alt+Left** and **Alt+Right** (**Cmd+[** and **Cmd+]** on macOS) go back and forward through the tabs you visited, preview tabs included, while a Plandown tab is focused. They run VSCode's own **Go Back** and **Go Forward**, so the history is shared with text editors.

The **Stored in** entries open the Markdown file at that line in a text editor.

Group pages and link lists take drops as in the GUI (see [Usage.md](../Usage.md#group-pages)). Drags inside one tab work as usual. To drop something coming from outside the tab (a tree row, an Explorer file, another tab), hold **Shift** while dropping: VSCode hands drops to a tab's page only then.

Tabs are restored when the window reloads.

## Plandown files

Files that belong to a database count as their own file type, **Plandown**: they get the Plandown icon in the Explorer and open in Plandown by default, which shows the same page as clicking the file in the **Tasks** view: its task when the file is merged with one, otherwise the list of its tasks. A file without tasks (for example a new, empty one) opens in the text editor instead. To edit any file as text, use **Reopen Editor With... → Text Editor**.

Two kinds of files are recognized:

- **By name, everywhere:** files ending in `.plandown.md`, and every `plandown-format.md`.
- **By location:** every `.md` file inside a database found in the workspace. VSCode can only match files by name patterns, so the extension writes one pattern per database to the workspace settings (`files.associations` and `workbench.editorAssociations`). It keeps these entries up to date as databases appear and disappear, and leaves other entries alone.

`plandown-format.md` always opens in the text editor. Because Plandown files have their own file type, the features of the `markdown` type (the built-in Markdown preview, the outline and other Markdown extensions) do not apply to them; syntax highlighting still does.

Any other Markdown file can be opened with Plandown too: right-click it and choose **Open With... → Plandown (any Markdown file)**.

## Running timers

Every running timer of every database appears in the status bar with its task title and elapsed time. Click it to open the task.

## Commands

| Command | Does |
|---|---|
| Plandown: New Task | Asks for a type and a title, creates the task and opens it |
| Plandown: New Group | Asks for a name and creates a group (a folder) |
| Plandown: Show Graph | Opens the link graph of the database |
| Plandown: Show Timeline | Opens the time table of the database |
| Plandown: Filter Tasks / Clear Filter | Filters the task tree |
| Plandown: Open in Browser | Opens the database in the standalone GUI, in the default browser |
| Plandown: Rescan Workspace | Searches the workspace for databases again |
| Plandown: Copy Claude Code MCP Commands | Copies one `claude mcp add` line per database (see below) |

**Show Graph**, **Show Timeline** and **New Task** also appear as buttons to the right of the tabs whenever a Plandown tab is focused. When a command needs a database, it uses the selected tree row, then the focused Plandown tab, and asks only when there are several candidates.

## Agents (MCP)

Every database is offered to AI agents as an MCP server named `plandown-<folder>`. VSCode's own agents find the servers automatically.

When Claude Code is in use (its VSCode extension is installed, or `~/.claude` exists) and a database has no Claude Code server yet, the extension offers to add one to the `.mcp.json` of its workspace folder. Claude Code asks you to approve the new server the next time it starts there. Later, when a Plandown entry of `.mcp.json` goes out of date (its database no longer exists or was renamed, the read-only setting changed, or it runs an older launcher), the extension offers to update it. It never changes an entry without asking, and never touches entries of other servers. To stop using a server, delete its entry. **Don't Ask Again** remembers your answer in this workspace: for a database, or for those exact outdated entries.

The entries hold paths of this machine, so `.mcp.json` is better left out of version control. To register a database elsewhere (user scope, or another project), run **Plandown: Copy Claude Code MCP Commands** and paste the copied `claude mcp add` lines into a terminal. Both kinds of registration keep working across extension updates.

The servers are read-only unless **`plandown.mcp.readOnly`** is turned off. Agents can always see what you are looking at (the focused Plandown tab, the selected tree rows and the line of the active text editor) and open tabs without taking the keyboard focus. With several VSCode windows on the same database, they talk to the one used most recently. The GUI opened with **Open in Browser** counts as well: when it was used after the window, agents see its page and selected rows instead.

## Diagnostics

Errors and warnings of every database (unknown types, disallowed links, bad YAML and so on) are listed in the **Problems** view and underline the affected lines.

## Notes

- Plandown reads files from disk. Edits in a text editor are seen once they are saved; if a Plandown save hits a file changed on disk, it is refused and can simply be repeated.
- Task tabs keep their state while hidden, so unsaved edits survive switching tabs. Each open tab costs some memory.
- Pages follow the VSCode color theme.
