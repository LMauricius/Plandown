# Known issues: edit operations

## Full-set updates can overwrite concurrent changes

The `update` operation takes the complete property set and complete description texts. The stale-edit check in `store.ts` only protects the moment between parsing and writing; it cannot see changes made after the client read the task. A client that edits a description while the file changes elsewhere (another tab, a text editor, an agent) writes back its older copy of everything it sends, and the other change is lost.

`update` also takes a property merge patch (`patch`) and in-place text edits (`old`/`new`), planned inside `edit.ts` against the state current at write time. They narrow this to genuine conflicts, but the GUI does not use them yet.

## Task lookups by plain property access

`need` in `edit.ts` looks tasks up with `ctx.db.tasks[id]`. An id such as `constructor` from an HTTP or webview client finds `Object.prototype.constructor` instead of nothing, and the operation then fails with a `TypeError` instead of "No task". Nothing is written, so no data is at risk, but the message is misleading. Agents are not affected: `query.ts` and `mcp.ts` resolve ids through `taskOf`, which uses `Object.hasOwn`. The fix is the same check in `need`.
