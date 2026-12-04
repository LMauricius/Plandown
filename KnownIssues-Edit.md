# Known issues: edit operations

## Full-set updates can overwrite concurrent changes

The `update` operation takes the complete property set and complete description texts. The stale-edit check in `store.ts` only protects the moment between parsing and writing; it cannot see changes made after the client read the task. A client that edits a description while the file changes elsewhere (another tab, a text editor, an agent) writes back its older copy of everything it sends, and the other change is lost.

`update` also takes a property merge patch (`patch`) and in-place text edits (`old`/`new`), planned inside `edit.ts` against the state current at write time. They narrow this to genuine conflicts, but the GUI does not use them yet.
