---
name: plandown-format
description: Interpret and edit a Plandown format (task types, property schemas, roles, link types and their reverses) and derive what it allows in task files. Use before writing properties or links in a Plandown folder, or when changing its `plandown-format.md`.
---

# Understanding `plandown-format.md`

The file `plandown-format.md` at the **root** of a Plandown folder is its schema. A file with that name in a subfolder is ignored and treated as nothing special.

**With a Plandown MCP server for the folder** (a `plandown-…` server whose instructions name the folder as its root), call its `format` tool instead of reading the file. It returns the effective format already interpreted, built-in fallback and roles included:

- `Subtask/Parent link any two tasks.` heads the text.
- `# [Type] description` opens each type; `# [*]` lists the properties every type declares alike.
- `- name: type, role r, one of a, b: description` is a property row (the role, allowed values and description appear only when set).
- `Link: Target, Target (reverse: R)` is a link type with its allowed target types and the name the target sees.

The server has no tool that changes the format: edit `plandown-format.md` directly as described below, then run the server's `check` without a `file` argument (format file problems appear there; the server reloads changed files by itself).

Always know the format before writing tasks. Nothing outside it is allowed, apart from the built-in `Subtask` / `Parent` links. A folder without the file uses the built-in format: the `[*]` section below plus a plain `[Task]` type.

## Structure

The format file uses the same Markdown shape as task files, with a different meaning.

```markdown
# [Task] A unit of planned work
    $meta:
      color: '#2f6fbf'
    Due-date: date
    Priority:
      type: number
      enum: [1, 2, 3]
      description: 1 is the most urgent

Blocks:
- [Task] Blocked by
- [Bug] Blocked by

Related:
- [Task] Related
```

| Element | Meaning |
|---|---|
| `# [<Type>] <text>` heading | Declares task type `<Type>`. The text after it is only a description. |
| Property block (indented by four spaces, right below the heading) | The type's property schema. |
| `<Link>:` line directly above a list | Declares link type `<Link>` for tasks of this type. |
| List entry `- [<Target>] <Reverse>` | Tasks of this type may link via `<Link>` to tasks of type `<Target>`; the target sees the link as `<Reverse>`. |

Names are case sensitive and compared exactly (`Blocked by` is not `Blocked By`).

## Property schemas

Each property is either `Name: <type>` or a mapping:

| Key | Meaning |
|---|---|
| `type` | Required. One of `string`, `number`, `boolean`, `date` (`YYYY-MM-DD`), `datetime` (ISO 8601). |
| `enum` | List of allowed values. |
| `description` | Help text (tooltip in the GUI). |

The `[*]` heading is **not a type**: its properties belong to every type and must not be redeclared by one. It has no links and is no link target. The reserved key `$meta` holds type settings, not a property. Its keys are `color` (any CSS color string; quote hex values so YAML does not read them as comments) and `roles`.

`roles` maps the roles Plandown gives behavior to onto property names. Each named property must exist (a type sees `[*]` properties too) and have the role's type; a property plays at most one role. Roles under `[*]` apply to every type; a type's own override them one by one.

| Role | Property type | Behavior |
|---|---|---|
| `done` | boolean | Done checkbox. |
| `effort` | number | Estimated hours, summed over subtasks. |
| `spent` | number | Hours spent, summed over subtasks. |
| `timer` | datetime | Start of the running timer (needs `spent` too). Managed by the timer (GUI or MCP `track`); do not write it by hand. |
| `id` | string | Explicit task id, used in URLs and `#id` references instead of the title's slug. |

A role a type leaves unset falls back to the built-in format, whose `[*]` section declares `done`, `effort`, `spent`, `started` and `id` with roles `done`, `effort`, `spent`, `timer`, `id`: a same-named property of the matching type takes the role. A type with no property for a role lacks that feature (without `id`, a task's id always follows its title, and Plandown cannot number or pin ids).

## Link types

The link pair `Subtask` / `Parent` is built in, connects any two types, and must not be declared.

Every other link has two names, one per direction. The entry `[B] R` under `L:` of type **A** names both. Type **B** may omit the reverse (a *one-directional* link: only A-side tasks can write it; B-side tasks just see it as incoming `R`). If B declares it, the two must agree:

> If type **A** declares `L:` with entry `[B] R`, and type **B** declares `R:` with an entry for `[A]`, that entry must be `[A] L`.

A **reflexive** entry (same type and same name: `Related:` → `- [Task] Related` under `[Task]`) is always two-directional.

A link written in a task file is valid only when:

1. the source task's type declares that link name, and
2. that link's list contains the target task's type.

So `[Bug] X` → `Blocked by` → `[Task] Y` requires `Blocked by:` with `- [Task] ...` under `# [Bug]`.

## Deriving the allowed vocabulary

Before editing tasks, build this table from the format file or the `format` tool's output (mentally or in your notes):

- **Types:** every `# [<Type>]` heading.
- **Properties per type:** the `[*]` ones plus the type's own; their types, enums and roles.
- **Links per type:** for each declared `<Link>:`, the target types allowed. Plus `Subtask` and `Parent` to anything.

If a needed type, property or link is missing, **do not invent it in a task file**. Tell the user, and offer to add it to the format file (only if they agree).

## Changing the format file

When adding or editing declarations:

- One `# [<Type>]` heading per type; never declare a type twice.
- Every list needs a `<Link>:` label line above it (blank lines between are allowed). Unlabeled lists are errors here. Separate lists with their labels; a blank line alone does not end a list.
- For every non-reflexive entry you add, decide whether the target type should create the link too; if so, add the matching reverse declaration in the same change. When removing an entry, remove its reverse too.
- Do not list the same target type twice under one link.
- Renaming a type, property or link in the format file does **not** rename uses in task files. Update the task files as well, or warn the user. With MCP write tools: retype tasks with `update` `ids` and `type` (find them with `find` `type`); rename a property with a `batch` of `update` `props` patches (new key with each task's value, `null` for the old key); rename link labels with `update` `old` / `new`.

## Validation

Problems never block loading; they become diagnostics. Format file errors include: duplicate types, invalid property schemas, redeclared `[*]` properties, links under `[*]`, invalid roles, unlabeled lists, unknown target types, and contradicting reverse declarations.

After any change, run the MCP server's `check`, or `plandown check <folder>` when the CLI is available. Both print `file:line` diagnostics; the CLI exits non-zero on errors. Without it, re-check the reverse rule by hand for every entry you touched.
