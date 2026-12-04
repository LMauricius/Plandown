---
name: plandown-tasks
description: Write and edit tasks in Plandown Markdown files (`[Type] Title` headings, YAML property blocks, subtask and labeled link lists of references) so they stay valid against `plandown-format.md`. Use whenever creating, editing, moving, linking or deleting tasks in any `.md` file of a folder whose root holds `plandown-format.md`.
---

# Writing Plandown task files

A Plandown folder is a task database: every `.md` file under it (except hidden ones and the root `plandown-format.md`) holds tasks, and all files together form one database. The files are the only source of truth; there is no index to update.

**When a Plandown MCP server for the folder is connected** (tools such as `find`, `get` and `update` of a server named `plandown-…`), prefer its tools over editing files: they keep every occurrence, file name and link list consistent and report new problems. This skill applies when editing the files directly.

**First, read `plandown-format.md`** (see the `plandown-format` skill). Use only the task types, properties and link types it declares, plus the built-in `Subtask` / `Parent` links. Properties under the format's `[*]` heading belong to every type.

## Tasks and identity

A heading whose text starts with `[<Type>]` is a task; the rest of the line is its title. **Every task needs its own heading.** A bullet starting with `[<Type>]` is only a reference to a task (used in subtask and link lists); a bullet naming a task without a heading anywhere is an error and its link is dropped.

```markdown
# [Task] Pantry 1.0
## [Bug] Imported recipes lose their photos

- [Task] A reference
1. [Task] Numbered references work too
- [x] [Task] A checkbox before the type is allowed
```

- **Identity is `[Type] Title`.** The same pair anywhere in the folder is the same task. Titles must be unique per type; two different tasks with the same type and title get merged. Before creating a task, search the folder for the exact `[Type] Title` to avoid accidental merges or duplicates.
- Spelling matters exactly (case, spaces, punctuation). A typo creates a new, separate task.
- A checkbox is decoration only. Completion is the `done` property.
- Not tasks: `- [x] Buy milk`, `- [docs](https://...)`, anything in fenced code.

### Ids and `#id` references

Every task also has a short id: its `id` property if set (lower-case letters, digits and `_` joined by single hyphens), else its title slugged without the type (`[Bug] C++ crash` → `c-crash`). Two tasks with the same id are an error on both; give one an `id` property.

A reference may name a task by id: `- #c-crash`, or `- #c-crash [Bug] C++ crash` (`- [x] #c-crash` works too). Anything else after the id makes the bullet plain text. A written type or title that differs from the task's is a warning. Prefer `#id [Type] Title` for new references: it survives renames and stays readable.

## Home occurrence

Each place a task appears (heading or reference bullet) is an *occurrence*. The first heading (in natural file order, then line order) that has properties or a description is its **home**, else its first heading. Properties and description live **only there**. Other occurrences may add links.

- To change a task's properties or description, find and edit its home.
- Never add a property block to a second heading (it is ignored and warned about).
- To mention an existing task in a list, write just its `[Type] Title` bullet. Never nest properties, description or task bullets under a reference bullet: they are ignored (with a warning).

## Properties

A YAML block indented by four spaces, directly below the heading:

```markdown
## [Task] Offline mode
    Due-date: 2026-12-01
    Priority: 1
    effort: 16

Description text starts here, at the left margin.
```

Rules:

- A heading's block ends at the first line indented less than its first line (any indentation is read; write four spaces), or at a `---` / `...` line (indented or not), which belongs to the block. Keep nested YAML indented relative to the block's indentation. Leave a blank line between the block and the description (optional, but the default style).
- A fenced ```` ```yaml ```` block (or `~~~`, `yml`) is accepted too, but write the indented style; always close a fence.
- The first block of a task's section is always its properties: never start a description with a code block when the task has no property block.
- Blocks delimited by `---` lines are the old style: convert them to the current style when you edit them.
- Use only properties declared for the task's type (including the `[*]` ones), with values of the declared type: `date` as `YYYY-MM-DD`, `datetime` as ISO 8601, `number` unquoted, `boolean` as `true`/`false`, `enum` values exactly as listed.
- Do not write or edit `started` by hand (the timer manages it).
- Omit the block entirely when there are no properties.
- Keep existing YAML comments and key order.

## Description

Free text after the heading (and property block). It runs until the next task heading or the next heading of the same or higher level. Ordinary sub-headings (`### Notes`) stay part of the description. Lists of task references inside it are not description; they are subtasks or links.

## Subtasks

Two ways, both equivalent:

1. **Sub-heading:** a task heading nested under a task heading (ordinary headings in between are fine). This is how a new subtask is defined.
2. **Unlabeled list:** a list of references with no `<Link type>:` line above it, for subtasks defined by headings elsewhere (e.g. in their own files).

```markdown
# [Task] Pantry 1.0

## [Task] Offline mode

- [Task] Account system

### [Task] Design the sync protocol
```

A list labeled `Parent:` declares parents explicitly. Write subtask lists unlabeled, except right after another list with the same marker: label those `Subtask:`, or they continue the list above.

**Add subtasks by editing the parent**, not by writing a `Parent:` list in the child. When a child lives in its own file, append an unlabeled list of bare `[Type] Title` references to the parent (e.g. under a `## Tasks` sub-heading), in work order. This keeps the hierarchy readable from the parent. Use `Parent:` only when the user asks for it.

## Links

Put a `<Link type>:` paragraph line above the list (directly above is the default style; a blank line between is allowed). Never use a heading as the label (`### Blocked by:` makes the list a subtask list, with a warning):

```markdown
## [Task] Offline mode

Blocked by:
- [Task] Account system
- [Bug] Imported recipes lose their photos
```

- The link name must be declared by the **source** task's type, and must allow the **target**'s type. Check the format file each time.
- An entry only references its target, which must have its own heading. Verify exact titles; to link a new task, add its heading too.
- Write each relation once. `Blocked by: [Task] B` under A equals `Blocks: [Task] A` under B; do not write both.
- A task must not link to itself.
- Lists follow CommonMark: blank lines between items do not end a list. A list ends at the next non-list line (such as another label) or at a bullet with a different marker (`-`, `*`, `+`).
- A labeled list outside any task is warned about; keep lists under their task.

## Editing safely

Make surgical edits; leave all unrelated lines byte for byte unchanged.

| Action | How |
|---|---|
| Rename / retype | Change the `[Type] Title` line in **every** occurrence across all files, including the type and title of `#id [Type] Title` references. Check that the new identity does not already exist. If the type changes, check its properties and links are valid for the new type. If the task has no `id` property and the new title slugs differently, add `id: <old id>` so URLs and `#id` references keep working. |
| Change id | Set the `id` property and rewrite every `#old-id` reference to the new id. |
| Edit properties / description | Edit the home occurrence only. |
| Add link | Append to the matching labeled list in the home occurrence; create the `<Link>:` list if missing. |
| Remove link | Delete the list entry declaring it (it may be on either side, under either name). |
| Change parent | Move the heading, or edit the `Parent:` / subtask list entry. |
| Delete task | Remove every occurrence: heading sections (with what is nested inside) and references. Ask before deleting nested tasks. |
| Mark done | Set `done: true` in the home's property block (create the block if missing). |

## Checklist before finishing

1. Every type, property, value and link is allowed by `plandown-format.md`.
2. Every referenced task has its own heading; no accidental merges from reused titles.
3. Properties exist only at the home occurrence; every block is closed.
4. Every link list has its label above it, and no list accidentally continues another one.
5. If the `plandown` CLI is available, run `plandown check <folder>`; fix every error it reports for lines you touched (`file:line` diagnostics, non-zero exit on errors).
