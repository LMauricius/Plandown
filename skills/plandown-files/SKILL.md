---
name: plandown-files
description: The Markdown syntax and folder layout of a Plandown database (tasks, ids, properties, descriptions, subtasks, links, how files and folders merge into one tree), enough to read and edit the files directly. Use before reading or writing Plandown files without the MCP tools, or to understand what those tools write.
---

# Plandown files

**Prefer the MCP tools.** A `plandown-…` server with write tools does every edit below safely (see `plandown-writing`); its read tools find anything below faster than reading files (see `plandown-reading`). Edit files by hand only when no such server is available. Either way, know the folder's format first (`plandown-format`).

## The folder

- Every `.md` file under the root is read, in natural name order (`2.md` before `10.md`). Hidden files and folders (starting with `.`) are skipped; symbolic links are not followed.
- `plandown-format.md` at the root is the schema, not a task file. In a subfolder, that name means nothing special.
- `name.plandown.md` is read like `name.md` and is named `name` everywhere. When both exist, `name.md` stands for the name in the tree.
- All files form one database. Folders only organize files; a task's identity does not depend on where it is stored.
- Tree paths are `/`-separated stems relative to the root: `work/plan` is both `work/plan.md` and the folder `work/plan/`; `""` is the root.

## The tree

The GUIs and the MCP `outline` show folders, files and their top-level tasks as one tree, merged so no name repeats:

- **File + folder:** `design.md` next to `design/` form one node; the file's tasks come first, then the folder's contents.
- **File + task:** a file holding a single top-level task named like the file is shown as that task. The comparison ignores case and punctuation: `fix-login.md`, `Fix login.md` and `[Task] Fix login.md` all match `[Task] Fix login`. Renaming the task renames the file and its same-named folder. This is desirable, so make sure to sync the file name to the task's id (or title slug if no `id` property). MCP tools do this automatically; if editing by hand, rename the file too.
- So `login.md` holding `# [Task] Login` plus a `login/` folder of subtask files reads as one task with its subtasks. This is the usual way to give a large task its own folder.
- **Top-level tasks** are tasks not nested under another task heading (a task under a plain `# Notes` heading is top-level too). A task whose parent lives in another file is listed under that parent, and only there when its file sits directly inside the parent's node.
- **New files** are named after the task title, minus characters file systems reject (`/ \ : * ? " < > |`).

## Tasks and identity

A heading whose text starts with `[<Type>]` is a task; the rest of the line is its title. **Every task needs its own heading.** A bullet starting with `[<Type>]` only refers to a task (in subtask and link lists); a bullet naming a task with no heading anywhere is an error and its link is dropped.

```markdown
# [Task] Pantry 1.0
## [Bug] Imported recipes lose their photos

- [Task] A reference
1. [Task] Numbered references work too
- [x] [Task] A checkbox before the type is allowed
```

- **Identity is `[Type] Title`.** The same pair anywhere in the folder is the same task, which is how files interweave: a notes file may repeat a roadmap task's heading to add subtasks or links to it. Two different tasks with the same type and title merge, so search the folder for the exact pair before creating one.
- Spelling matters exactly (case, spaces, punctuation). A typo creates a separate task.
- A checkbox is decoration only. Completion is the done property.
- Not tasks: `- [x] Buy milk`, `- [docs](https://...)`, anything in fenced code.

### Ids and `#id` references

Every task has a short id: its `id` property if set (lower-case letters, digits and `_` joined by single hyphens), else its title slugged without the type (`[Bug] C++ crash` → `c-crash`). Two tasks with the same id are an error on both; give one an `id` property. Id features (keeping ids across renames, numbering clashes) need the `id` role in the format.

A reference may name a task by id: `- #c-crash`, or `- #c-crash [Bug] C++ crash` (`- [x] #c-crash` works too). Anything else after the id makes the bullet plain text (`- #todo buy milk`). A written type or title that differs from the task's is a warning. Write new references as `#id [Type] Title`: it survives renames and stays readable.

## Home occurrence

Each place a task appears (heading or reference bullet) is an *occurrence*. The first heading (in natural file order, then line order) that has properties or a description is its **home**, else its first heading. Properties and description live **only there**; other occurrences may only add links.

- Edit properties and descriptions at the home.
- Never add a property block to a second heading (ignored, with a warning).
- Never nest properties, description or task bullets under a reference bullet: content under a bullet is plain text, and Plandown warns about lost blocks.

## Properties

A YAML block indented by four spaces, directly below the heading:

```markdown
## [Task] Offline mode
    Due-date: 2026-12-01
    Priority: 1
    effort: 16

Description text starts here, at the left margin.
```

- The block ends at the first line indented less than its first line (any indentation is read; write four spaces), or at a `---` / `...` line, which belongs to the block. Keep nested YAML indented relative to the block. Leave a blank line after it.
- A fenced ```` ```yaml ```` block (or `~~~`, `yml`) is read too, but write the indented style and always close a fence.
- The first block of a task's section is always its properties: never start a description with a code block when the task has no property block (put an empty fenced `yaml` block above it).
- Blocks between two `---` lines are the old style (warned about): convert them when editing.
- Use only properties the format declares for the type (including `[*]` ones), with matching values: `date` as `YYYY-MM-DD`, `datetime` as ISO 8601, `number` unquoted, `boolean` as `true`/`false`, `enum` values exactly as listed.
- Never write the timer property (`started` by default) by hand.
- Omit the block when there are no properties. Keep existing YAML comments and key order.

## Description

Free text after the heading and property block, up to the next task heading or the next heading of the same or higher level. Plain sub-headings (`### Notes`) are sub-chapters of the description. Lists of task references inside it are not description: they are subtasks or links, and the description may continue after them (but prefer having links at the end).

## Subtasks

Two equivalent ways:

1. **Sub-heading:** a task heading nested under a task heading (plain headings in between are fine). This defines a new subtask.
2. **Unlabeled list:** references with no `<Link type>:` line above them, for subtasks defined by headings elsewhere (for example in their own files).

```markdown
# [Task] Pantry 1.0

## [Task] Offline mode

- [Task] Account system

### [Task] Design the sync protocol
```

`Offline mode` is a subtask of `Pantry 1.0`; `Account system` and `Design the sync protocol` are subtasks of `Offline mode`.

- **Add subtasks on the parent's side.** For a child in its own file, append an unlabeled list of `#id [Type] Title` references to the parent, in work order. Write a `Parent:` list in the child only when the user asks for it.
- A list right after another list with the same marker continues it: label such a subtask list `Subtask:`.
- Headings deeper than level 6 are read, but other viewers show them as text. Instead, make the subtask a level-1 heading at the end of the file and reference it from the parent.

## Links

A `<Link type>:` paragraph line labels the list below it (directly above is the default; a blank line between is allowed). Never use a heading as a label: `### Blocked by:` makes the list a subtask list, with a warning.

```markdown
## [Task] Offline mode

Blocked by:
- #account-system [Task] Account system
- [Bug] Imported recipes lose their photos
```

- The link name must be declared by the **source** task's type and allow the **target**'s type (`plandown-format`). `Subtask` and `Parent` link any two tasks.
- Each entry only references its target, which needs its own heading. To link a new task, add its heading too.
- Write each relation once: `Blocked by: [Task] B` under A equals `Blocks: [Task] A` under B.
- A task must not link to itself.
- Lists follow CommonMark: blank lines between items do not end a list. A list ends at the next non-list line (such as another label) or at a bullet with a different marker (`-`, `*`, `+`, `1.`, `1)`).
- Keep labeled lists inside their task's section; one outside any task is warned about.

## Editing by hand

Make surgical edits and leave every unrelated line byte for byte unchanged. Plandown edits files the same way, so formatting and comments survive.

| Action | By hand | MCP tool |
|---|---|---|
| Create | Add a heading under the parent (or a new file named after the title). Check the `[Type] Title` and its id are free. | `create` |
| Edit properties / description | At the home occurrence only. | `update` (`props`, `description`, `old`/`new`) |
| Rename / retype | Change the `[Type] Title` in **every** occurrence, `#id [Type] Title` references included, plus a merged file and folder name. Check the new identity is free and, for a new type, that properties and links stay valid. Without an `id` property, add `id: <old id>` when the new title slugs differently. | `update` (`title`, `type`) |
| Change id | Set the `id` property and rewrite every `#old-id` reference. | `update` (`props`) |
| Mark done | Set the done property to `true` at the home (create the block if missing). | `update` (`props`) |
| Add link | Append to the matching labeled list at the home; create the list if missing. | `link` |
| Remove link | Delete the entry declaring it (on either side, under either name). | `unlink` |
| Move / reparent | Move the heading section (shifting nested headings by the same levels), or edit the subtask / `Parent:` list entry. | `move` |
| New folder | Create the directory. | `group` |
| Track time | Add hours to the spent property; leave the timer property alone. | `track` |
| Delete | Remove every occurrence: heading sections with everything nested, and all references. Ask the user first. | `delete` |

## Checklist

1. Every type, property, value and link is allowed by the format.
2. Every referenced task has its own heading; no reused title merged two tasks.
3. Properties only at the home occurrence; every block closed.
4. Every link list labeled; no list accidentally continues another.
5. Every file that isn't a group has its filename match its single top-level task's id (or title slug if no `id` property).merg
6. Run the MCP `check` (it reloads changed files by itself) or `plandown check <folder>`, and fix every diagnostic on the lines you touched.
