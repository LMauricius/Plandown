<h1><img src="media/logo.svg" alt="Plandown" height="96"></h1>

Plandown is a task manager whose database is a folder of plain Markdown files. Headings that start with `[<Task type>]` become tasks, YAML blocks hold their properties, and lists of `[<Task type>] Title` bullets link them together. A GUI edits tasks, shows the link graph and tracks effort and time, while the files stay readable and diff-friendly.

- [Database.md](Database.md) describes the file format.
- [Usage.md](Usage.md) describes the GUI.
- [vscode/README.md](vscode/README.md) describes the VSCode extension.

## Quick start

```sh
npm install
npm run build
node dist/cli.js serve examples/demo   # GUI at http://127.0.0.1:4848/
node dist/cli.js check examples/demo   # print diagnostics
node dist/cli.js mcp examples/demo     # MCP server over stdio, for AI agents
npm test
```

## Using the library

Plandown is a standalone library; the GUI server is one front end for it.

```ts
import { Plandown } from 'plandown';

const plandown = await Plandown.open('path/to/folder');
console.log(plandown.db.tasks['[Task] Offline mode']);

await plandown.apply({ op: 'update', id: '[Task] Offline mode', props: { effort: 20 } });
await plandown.apply({ op: 'link', from: '[Task] Offline mode', type: 'Blocked by', to: '[Task] Account system' });
await plandown.apply({ op: 'start', id: '[Task] Offline mode' });

const stop = plandown.watch(() => console.log('folder changed'));
```

`plandown.db` is plain JSON: the format, all tasks, all links, time totals and diagnostics. Operations are `update`, `create`, `group`, `move` (moves a task's text under another task or into a file, or a file or folder into another folder), `delete`, `link`, `unlink`, `start`, `stop`, `lap` (adds the elapsed time to `spent` and restarts the timer) and `log` (adds `hours` to `spent`); each one validates its input, rewrites only the affected lines, and refuses to write if a file changed on disk since it was read.

## Agents (MCP)

`plandown mcp <folder> [--read-only]` serves one folder to AI agents over the Model Context Protocol (stdio). Agents find, outline and read tasks, edit them with small in-place text edits and property patches, and link, move, create or delete them. They can also see what the user is looking at and has selected, in VSCode or in the GUI of `plandown serve`, and open tabs in VSCode. The server needs the optional dependency `@modelcontextprotocol/sdk`. To register a folder with Claude Code:

```sh
claude mcp add plandown-demo -- node /path/to/plandown/dist/cli.js mcp /path/to/folder
```

With `--read-only`, the server offers no editing tools.
