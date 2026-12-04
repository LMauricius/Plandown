# Known issues: edit operations

## Full-set updates can overwrite concurrent changes

The `update` operation takes the complete property set and complete description texts. The stale-edit check in `store.ts` only protects the moment between parsing and writing; it cannot see changes made after the client read the task. A client that edits a description while the file changes elsewhere (another tab, a text editor, an agent) writes back its older copy of everything it sends, and the other change is lost.

The MCP work adds a property merge patch and in-place text edits to `update`, planned inside `edit.ts` against the state current at write time. They narrow this to genuine conflicts, but the GUI does not use them yet.

## Creating a task in a missing subfolder fails with a raw error

`create` accepts a `file` such as `notes/new.md` (`checkPath` allows nested paths), but `Plandown.apply` only creates a folder for a plan's `mkdir`. When `notes/` does not exist, the temporary file write fails with `ENOENT` instead of creating the folder or reporting a clear error. Nothing is written, so no data is lost. The GUI never sends such a path, but API clients can.
