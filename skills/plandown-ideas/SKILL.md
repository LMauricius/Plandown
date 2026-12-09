---
name: plandown-ideas
description: Ways a Plandown folder can serve a project (task management, bug tracking, note taking, knowledge graphs, improvement and brainstorming boards) and the formats and layouts that fit each. Use when starting a project or a Plandown folder, or when the user asks what Plandown could do for them.
---

# What Plandown can be used for

A Plandown folder is a typed graph of Markdown sections. The format decides what the graph means, so one tool covers very different needs. At the start of a project, or when a folder is new, ask the user which of these they want (several combine well in one folder), then propose a format and a layout. Change the format only with their consent (`plandown-format`), and create the first tasks with the MCP tools when available (`plandown-writing`).

Each idea below lists types, properties and links worth proposing; adapt names to the user's language and domain.

## Task management

Plan work as a tree of goals and steps, with estimates and time tracking.

- Types: `[Task]`, maybe `[Goal]` or `[Milestone]` above them.
- Properties: the built-in `done`, `effort`, `spent`, `started`; `Due-date: date`, `Priority` as an enum, `Assignee: string`.
- Links: `Blocks` / `Blocked by`, `Related`.
- Layout: `roadmap.md` with the top-level goals; one file (or file + folder) per large task; dated `notes/2026-12.md` files that repeat task headings to add subtasks as work happens.
- Payoff: the Time tab and `spent/effort` rollups show progress and overruns; the graph shows what blocks what.

## Bug tracking

Record defects next to the work that reveals or fixes them.

- Types: `[Bug]`, `[Hazard]` or `[Issue]` (for general issues), linked to `[Task]`.
- Properties: `Severity` and `Status` enums, `Fix-in-release: string`, `Reproducible: boolean`.
- Links: `Discovered during` / `Revealed` (one bug or task reveals another), `Fixed by` / `Fixes`, `Duplicate of`.
- Layout: `bugs.md` for small ones, a `bugs/` folder with one file per serious bug. The description holds steps to reproduce, expected and actual behavior, and the root cause once found.

## Note taking

Keep notes that stay connected to the work they explain.

- Types: `[Note]`, `[Decision]`, `[Experience]`, `[Knowledge]` (often without a done role, or with `done` meaning "resolved").
- Properties: `Date: date`, `Tags: string`, `Source: string`.
- Links: `About` / `Described by` toward tasks, `Supersedes` / `Superseded by` between decisions.
- Payoff: a task's link list shows every note and decision about it, in both GUIs.

## Knowledge graph

Map concepts, components or people and how they relate; the Graph tab draws it.

- Types: one per kind of thing (`[Concept]`, `[Component]`, `[Person]`, `[Source]`).
- Links: precise relations with distinct reverses (`Depends on` / `Used by`, `Part of` / `Contains`, `Cites` / `Cited by`, `Owns` / `Owned by`).
- The description of each node is a short article; `#id` mentions in text and link lists keep it navigable without knowing the folder.
- Fits documentation of a codebase: one `[Component]` per module, linked to the bugs and tasks touching it.

## Improvements and brainstorming

Collect ideas before deciding, and keep the reasoning after.

- Types: `[Idea]`, `[Question]`, `[Proposal]`, `[Optimization]`.
- Properties: `Status` enum (`open`, `accepted`, `rejected`), `Impact` and `Cost` enums or numbers.
- Links: `Alternative to`, `Answers` / `Answered by`, `Becomes` / `Came from` (an accepted idea turning into a task).
- Rejected ideas stay, marked as such, with the reason in the description: the next person asking the same question finds the answer.

## Combining them

Most projects mix these: tasks reveal bugs, bugs lead to decisions, decisions cite notes. One format with a few well-linked types beats several folders. Start small (two or three types), and add types, properties and links when a real need appears. Do not overcomplicate by adding types that can be expressed with existing ones.

## Getting started

1. Agree on the uses and draft `plandown-format.md` with the user.
2. Offer the tools: the VSCode extension, `plandown serve <folder>` for the browser GUI, and a `plandown-…` MCP server (with write tools if the user wants the agent to edit).
3. Seed the folder: import existing TODO lists, issues or notes as tasks, keeping their text, and link them.
4. Run `check` and fix every diagnostic.
