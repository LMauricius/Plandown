---
name: plandown-writing
description: How to create, edit, link, complete, move and improve Plandown tasks, through the Plandown MCP write tools or the files, and what makes a task well written. Use whenever changing anything in a Plandown folder.
---

# Writing Plandown tasks

Before the first write, read the format (`format` tool, or `plandown-format`). Use only its types, properties and link types, plus `Subtask` / `Parent`. If something needed is missing, ask before extending the format instead of improvising.

With a `plandown-…` MCP server that lists write tools, use them as below. Otherwise edit the files as `plandown-files` describes; the quality rules here apply either way. Tell the user if you must edit the files directly, when setting up an MCP server would be a better long-term idea.

## Tools

Tools name tasks by short ids, taken from `find`, `outline`, `get` or `focus`. A rename changes the id unless the type has an `id` role; the write then returns the new id, which later calls must use.

| Action | Call |
|---|---|
| Create | `create` with `type`, `title`, `parent` (or `near` / `file`), `props`, `description`. First search the title (`find` with `type`, `text`, `fields: ["title"]`): an existing `[Type] Title` would merge. |
| Small text change (a sentence, a property line, a link bullet) | `update` with `old` / `new`, copied from `get` `text`. The title reads as `# [Type] Title` and description headings start at `##`, whatever their levels on disk. `old` must match once, unless `all` is set; it cannot be combined with other `update` fields. |
| Properties | `update` with `props`, a merge patch: a value sets a key, `null` deletes it, other keys stay. |
| Mark done | `update` with `props: { <done property>: true }` (the property `format` lists with `role done`). |
| Rewrite the whole description | `update` with `description`. Text between or after link lists moves above them. |
| Rename or retype | `update` with `title` / `type`; every occurrence and a merged file or folder follow. |
| Link / unlink | `link` / `unlink` with `from`, `type`, `to`. The type must be declared by `from`'s type (or be `Subtask` / `Parent`); for a one-directional link seen from the target, swap `from` and `to` and use the declared name. |
| Move or reparent | `move` with `parent`, `near` (tree path), `before` or `after` (a sibling id). |
| New folder | `group` with `name` and `near`. |
| Time | `track` with `start`, `stop`, `lap`, or `log` and `hours`. Never write the timer property. |
| Delete | `delete`, only after the user agreed. It removes nested subtask sections too: check `outline` with `under` first. |
| One change to many tasks | `update` with `ids` (up to 200); failures do not stop the others. |
| Several different changes | `batch` with `ops: [{ "tool": "create", ... }, { "tool": "link", ... }]`, run in order, stopping at the first error. A created task's id is its title's slug unless taken: refer to it in later ops only when `get` showed that id unknown beforehand. |

After each write:

- `"OK"` means nothing to report. Otherwise the result holds `id` (the task's new id), `removed` (ids that no longer exist) and `diagnostics` (problems this write introduced).
- Fix every reported diagnostic: problems are reported, not refused, so a bad property or link is already on disk.
- An unexpected `removed` id means a subtask heading was dropped (usually by `description` or `old` / `new`): restore it.
- An `old` that no longer matches means the user changed the task meanwhile: read `text` again and retry. Never guess.
- To show the result in VSCode, `open` it; the keyboard focus stays with the user.

## What a good task looks like

```markdown
## [Task] Cache recipe photos offline
    effort: 6

Offline mode shows broken images, because photos are fetched on demand.
Human beings cook without a server connection, so a recipe must be complete once saved.

### Completion criteria

A saved recipe shows all its photos in airplane mode.
Store resized copies (max 1080 px) next to the recipe; skip photos over 10 MB.

Blocked by:
- #local-recipe-cache [Task] Local recipe cache

Related:
- #imported-recipes-lose-their-photos [Bug] Imported recipes lose their photos
```

### Titles

The title is what the user scans in the tree, in link widgets and in the graph. Write it as a short label of a few words, in the style of a bullet point: `Cache recipe photos offline`, not `We should probably look into caching the photos so that offline mode works`. It must still say what the task is about without its parents: `Photos` alone means nothing in a link list three files away. Keep it unique within its type.

If a file is supposed to contain only one top-level task, make the file name match the task's id (the title slug, or the `id` property if the type has one).

### Descriptions

The description is where the knowledge lives. Cover:

- **Why:** the problem, its cause, who needs it.
- **What:** the expected result, ideally a check that tells when it is done.
- **How:** the approach, constraints, decisions taken and rejected alternatives.

Write for someone who opens only this task: spell out names and context, and link to tasks instead of saying "see above". When a description outgrows a screen, move parts out: separate steps become subtasks, background knowledge becomes its own task (a note-like type if the format has one) linked from here.

### Links

A task with links is findable from many directions; a lonely task gets lost. Whenever writing or reading a task, connect it:

- to its parent (if it isn't written as a sub-chapter in the same file),
- to what blocks it and what it blocks,
- to related bugs, decisions and notes, with the most specific link type the format declares,
- to where it was discovered, when the format records provenance.

Use several link types where they fit. Write each relation once, from the side that declares it.

### Properties

Fill what the format offers and the work tells you: effort estimates on new work, priorities, due dates, severity. Leave out what is unknown rather than guessing. Never write the timer property.

## Keeping tasks current

- **Mark done immediately.** The moment a task's work is finished (by you or as the user reports), set its done property if its type has one, and log spent time if it is tracked. A stale tree misleads the next reader.
- **Update as you learn.** Add findings, decisions and changed plans to the description while working, not afterwards.
- **Improve what you touch.** Sharpen a vague title, add a missing why, link an obviously related task. Keep the author's intent and wording where they work; for larger restructuring, propose first. Avoid minor rewordings.
- **Prefer small edits.** `update` with `old` / `new` over rewriting a description, so concurrent user edits survive.

## Never lose knowledge

Ask the user before deleting a task, a group, a description part or a link, and before an edit that drops text, even when it looks obsolete. Offer the alternative that keeps the knowledge: mark it done, move it, or link it as superseded. Renames and moves keep the content, but say what you renamed or moved.

## Before finishing

Run `check` (or `plandown check <folder>`) on what you touched and fix every new diagnostic. Then tell the user briefly what changed, naming tasks by title.
