# Known issues: MCP server

## Windows named pipes are open to other local users

Host sockets on Unix live in a folder only the user can enter. Node cannot set an access list on a Windows named pipe, so other users of the same machine may connect to a VSCode window's pipe. A connection can only read what the user is looking at (tab, selected tree rows, editor file and line) and open tabs. A per-host token in a user-only file would close this if the risk stops being acceptable.

## A stale write is retried only if it could be planned

A write refused because a file changed on disk is planned and applied once more. A write that fails while planning, because the server's database is behind the files (for example a task created by hand a moment ago that the watcher has not loaded yet), reports its error instead of reloading. The watcher reloads within about 100 ms of a change, so a repeated call succeeds.

## Moved files repeat their diagnostics

Write results list only new diagnostics, compared by file, severity and message. When a write renames a file (renaming a task merged with its file, moving a node), every diagnostic of that file counts as new.

## Writes from two processes can still race

The stale-edit check and the rename that follows it are not atomic across processes. When the MCP server and a VSCode window write the same file within the same few milliseconds, both checks pass and the later rename wins, so the other write is lost without an error. Temp file names are unique per write, so the writes no longer corrupt each other; only a lock file would close this window.

## `open` fails when the browser GUI was used last

Agents talk to the host used most recently. When that is the GUI of `plandown serve` (which only reports its focus), `open` fails with an error even if a VSCode window shows the same folder. Switching to the VSCode window first makes it the active host. A fallback to the most recent host able to open pages would remove this.

## Long socket folders break host sockets

Unix socket paths are limited to about 108 bytes. A long `XDG_RUNTIME_DIR` (or temp folder) pushes `<folder>/plandown/<hash>-<pid>` past it, and listening fails (Node reports `EADDRINUSE`), so agents cannot reach that window or GUI. The usual `/run/user/<uid>` is far below the limit.
