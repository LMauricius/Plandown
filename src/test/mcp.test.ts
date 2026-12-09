import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, find, formatText, get, hostSocket, outline, parseMarkdown, parseTaskText, Plandown, serve, taskText, tools } from '../index.js';

const read = (d: string, f: string) => readFileSync(join(d, f), 'utf8');
const folder = (files: Record<string, string>) => {
  const d = mkdtempSync(join(tmpdir(), 'plandown-'));
  for (const [f, text] of Object.entries(files)) { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), text); }
  return d;
};
const run = async (pd: Plandown, name: string, args: Record<string, unknown>): Promise<any> => tools(pd).find(t => t.name === name)!.run(args);

test('task text: the title reads as level 1, fences and property blocks never shift, writes round-trip', () => {
  for (let level = 1; level <= 6; level++) {
    const h = '#'.repeat(level), sub = '#'.repeat(level + 1);
    const disk = `${h} [T] A\n    # yaml comment\n    p: 1\n\nText\n\n${sub} Notes\n\`\`\`\n# code\n\`\`\`\n\n- [T] B\n\n${sub} [T] S\n\`\`\`yaml\n# c\n\`\`\`\n`;
    const pf = parseMarkdown('a.md', disk), node = pf.nodes[0];
    const text = taskText(pf, node);
    assert.equal(text, '# [T] A\n    # yaml comment\n    p: 1\n\nText\n\n## Notes\n```\n# code\n```\n\n- [T] B', `level ${level}`);
    assert.deepEqual(parseTaskText(text, level).lines, pf.lines.slice(node.line, node.line + text.split('\n').length), `round trip at level ${level}`);
    const s = pf.nodes.find(n => n.title === 'S')!;
    assert.equal(taskText(pf, s), '# [T] S\n```yaml\n# c\n```');
  }
  assert.throws(() => parseTaskText('Intro\n# [T] A', 1), /must start with its title/);
  assert.throws(() => parseTaskText('## [T] A', 1), /must start with its title/);
  assert.throws(() => parseTaskText('# [T] A\n# Other', 1), /Only the title/);
  assert.deepEqual(parseTaskText('# [T] B\r\n## [T] C\n\n  \n', 2), { type: 'T', title: 'B', lines: ['## [T] B', '### [T] C'] });
});

test('update: merge patch, whole description, in-place edits and renames through the title line', async () => {
  const d = folder({
    'plandown-format.md': '# [T] t\n    n: number\n    m: string\n    done: boolean\n    extra: number\n\nBlocks:\n- [T] Blocked by\n',
    'a.md': '# [T] A\n    n: 1\n    m: x\n\nIntro\n\n- [T] B\n\nMid\n\nBlocks:\n- [T] C\n\nTail\n\n## [T] S\n# [T] B\n# [T] C\n',
    'b.md': '# [T] D\n\n- [T] A\n',
  });
  const pd = await Plandown.open(d);

  await pd.apply({ op: 'update', id: '[T] A', patch: { n: null, m: '', done: true } });
  assert.deepEqual(pd.db.tasks['[T] A'].props, { done: true });
  await pd.apply({ op: 'update', id: '[T] A', patch: { x: { a: 1, b: 2 } } });
  await pd.apply({ op: 'update', id: '[T] A', patch: { x: { b: null, c: 3 } } });
  assert.deepEqual(pd.db.tasks['[T] A'].props, { done: true, x: { a: 1, c: 3 } });
  await pd.apply({ op: 'update', id: '[T] A', patch: { x: null } });

  // Parallel patches are planned one after the other against the current state: neither is lost
  await Promise.all([pd.apply({ op: 'update', id: '[T] A', patch: { n: 5 } }), pd.apply({ op: 'update', id: '[T] A', patch: { m: 'y' } })]);
  assert.deepEqual(pd.db.tasks['[T] A'].props, { done: true, n: 5, m: 'y' });

  // Whole description: text above the lists, gaps between and after them emptied, subtask sections after the lists
  await pd.apply({ op: 'update', id: '[T] A', description: 'New\n\n## Part\n\n## [T] N\nAbout N' });
  assert.equal(read(d, 'a.md'), '# [T] A\n    done: true\n    n: 5\n    m: y\n\nNew\n\n## Part\n\n- [T] B\n\nBlocks:\n- [T] C\n\n## [T] N\nAbout N\n\n## [T] S\n# [T] B\n# [T] C\n');
  assert.equal(pd.db.tasks['[T] N'].body[0], 'About N');
  await assert.rejects(pd.apply({ op: 'update', id: '[T] A', description: '# Top' }), /level-1 heading/);

  // In-place: unique match, several with `all`, none; across the property block and link lists
  await assert.rejects(pd.apply({ op: 'update', id: '[T] A', old: 'missing', new: '' }), /does not match/);
  await assert.rejects(pd.apply({ op: 'update', id: '[T] A', old: '[T] ', new: '[T]  ' }), /matches 3 times/);
  await assert.rejects(pd.apply({ op: 'update', id: '[T] A', old: 'New', new: 'x', props: {} }), /cannot be combined/);
  await pd.apply({ op: 'update', id: '[T] A', old: '    n: 5\n', new: '    n: 6\n    extra: 1\n' });
  assert.deepEqual(pd.db.tasks['[T] A'].props, { done: true, n: 6, extra: 1, m: 'y' });
  await pd.apply({ op: 'update', id: '[T] A', old: 'Blocks:\n- [T] C', new: '' });
  assert.ok(!pd.db.edges.some(e => e.type === 'Blocks'));
  await pd.apply({ op: 'update', id: '[T] N', old: 'N', new: 'M', all: true });
  assert.equal(pd.db.tasks['[T] M'].body[0], 'About M');

  // A changed title line renames: other occurrences follow, and the file merged with the task. Without an id role
  // (this format has none) the id follows the title
  writeFileSync(join(d, 'e.md'), '# [T] E\nAbout E\n');
  await pd.reload();
  const r = await run(pd, 'update', { id: 'e', old: '# [T] E', new: '# [T] F' });
  assert.deepEqual(r, { id: 'f' }, 'a renamed id is no removal');
  assert.equal(read(d, 'F.md'), '# [T] F\nAbout E\n');
  await pd.apply({ op: 'update', id: '[T] A', old: '# [T] A', new: '# [T] Z' });
  assert.equal(read(d, 'b.md'), '# [T] D\n\n- [T] Z\n');
  await assert.rejects(pd.apply({ op: 'update', id: '[T] Z', old: '# [T] Z', new: '## [T] Z' }), /level-1 task heading/);
  assert.deepEqual(pd.db.diagnostics, []);
});

test('create: properties and description in one write, into a missing subfolder', async () => {
  const d = folder({ 'a.md': '# [Task] A\n' });
  const pd = await Plandown.open(d);
  await pd.apply({ op: 'create', type: 'Task', title: 'B', file: 'x/y/b.md', props: { effort: 2, spent: null }, description: 'Hello\n\n## Notes\n\n## [Task] C' });
  assert.equal(read(d, 'x/y/b.md'), '# [Task] B\n    effort: 2\n\nHello\n\n## Notes\n\n## [Task] C\n');
  assert.ok(pd.db.edges.some(e => e.from === '[Task] B' && e.to === '[Task] C'));
  await pd.apply({ op: 'create', type: 'Task', title: 'D', parent: '[Task] A', description: '## Sub' });
  assert.equal(read(d, 'a.md'), '# [Task] A\n\n## [Task] D\n\n### Sub\n');
});

test('queries: find, outline, get and check', async () => {
  const d = folder({
    'plandown-format.md': '# [T] t\n    done: boolean\n    effort: number\n    s: string\n\nBlocks:\n- [T] Blocked by\n\n# [N] note\n',
    'a.md': '# [T] A\n    effort: 3\n\nHas a needle here.\n\n- [T] B\n- [T] C\n\nBlocks:\n- [T] C\n\n## [T] B\n    done: true\n    s: open\n\n- [T] D\n\n# [T] C\n\n- [T] A\n\n# [T] D\n# [N] Needle\n    bad: 1\n',
    'g/h.md': '# [T] H\n',
  });
  const pd = await Plandown.open(d), ctx = pd.ctx;
  assert.deepEqual(find(ctx, { text: 'needle' }), { tasks: [{ id: 'a' }, { id: 'needle' }], total: 2 });
  assert.deepEqual(find(ctx, { text: 'needle', context: 1 }).tasks, [{ id: 'a', match: 'Has a needle here.' }, { id: 'needle', match: '# [N] Needle' }]);
  assert.deepEqual(find(ctx, { text: 'needle', context: 3, limit: 1 }).tasks, [{ id: 'a', match: '\nHas a needle here.\n' }]);
  assert.deepEqual(find(ctx, { text: 'EFFORT: 3' }).tasks, [{ id: 'a' }], 'the task text as written, properties included');
  assert.deepEqual(find(ctx, { type: 'N', fields: ['type', 'title', 'props'] }).tasks, [{ id: 'needle', type: 'N', title: 'Needle', props: { bad: 1 } }]);
  assert.deepEqual(find(ctx, { done: false }).tasks.map(t => t.id), ['a', 'c', 'd', 'h'], 'types without the done role never match');
  assert.deepEqual(find(ctx, { where: { s: 'open' } }).tasks, [{ id: 'b' }]);
  assert.deepEqual(find(ctx, { under: 'b' }).tasks, [{ id: 'd' }]);
  assert.deepEqual(find(ctx, { path: 'g', type: 'T' }).tasks, [{ id: 'h' }]);
  assert.deepEqual(find(ctx, { limit: 1 }), { tasks: [{ id: 'a' }], total: 6 });
  assert.deepEqual(find(ctx, { offset: 4, limit: 1 }), { tasks: [{ id: 'needle' }], total: 6 }, 'offset pages');
  assert.equal(await run(pd, 'find', { offset: 1, limit: 2, fields: ['type', 'title'] }), 'b\tT\tB\nc\tT\tC\nrows 2-3 of 6', 'line rows');
  assert.equal(await run(pd, 'find', { type: 'N' }), 'needle');
  assert.equal(await run(pd, 'find', { offset: 9 }), 'no rows past 6');
  assert.deepEqual(await run(pd, 'find', { type: 'N', fields: ['props'] }), { tasks: [{ id: 'needle', props: { bad: 1 } }], total: 1 }, 'other fields stay JSON');
  assert.throws(() => find(ctx, { under: 'nope' }), /No task nope/);
  assert.throws(() => find(ctx, { under: '[T] A' }), /No task/, 'full forms are not ids');
  assert.throws(() => find(ctx, { path: 'nope' }), /No tree path/);

  assert.equal(outline(ctx), '- a.md\n  - a: [T] A 0h/3h (+2)\n  - needle: [N] Needle\n- g/\n  - h: [T] H', 'the tree: A and C are each other\'s subtasks, H merges with its file');
  assert.equal(outline(ctx, { under: 'a', depth: 3 }), '- a: [T] A 0h/3h\n  - b: [T] B ✓\n    - d: [T] D\n  - c: [T] C 0h/3h\n    - a: [T] A 0h/3h', 'a cycle stops at the repeated task');
  assert.equal(outline(ctx, { under: 'a', depth: 1, fields: ['id', 'done'] }), '- a\n  - b ✓ (+1)\n  - c (+1)');
  assert.equal(outline(ctx, { path: 'g', limit: 1 }), '- g/\n… 1 more rows');
  assert.equal(outline(ctx, { depth: 1 }), '- a.md (+2)\n- g/ (+1)');
  assert.throws(() => outline(ctx, { fields: ['props'] }), /Outline fields are/);
  assert.throws(() => outline(ctx, { under: 'a', path: 'g' }), /not both/);

  assert.deepEqual(get(ctx, { ids: ['c', 'x'], fields: ['links', 'Parent', 'Blocked by', 'props'], props: ['done'] }), [
    { id: 'c', links: { Parent: ['a'], 'Blocked by': ['a'], Subtask: ['a'] }, props: {} },
    { id: 'x', error: 'No task x' },
  ]);
  assert.deepEqual(get(ctx, { ids: ['needle'], fields: ['text', 'diagnostics'] }), [{ id: 'needle', text: '# [N] Needle\n    bad: 1', diagnostics: ['2: warning: [N] does not declare property "bad"'] }]);
  assert.deepEqual(get(ctx, { ids: ['c'], fields: ['Parent', 'Blocks'] }), [{ id: 'c', links: { Parent: ['a'], Blocks: [] } }], 'link type names fill links only');
  assert.deepEqual(get(ctx, { ids: ['b'], fields: ['file'] }), [{ id: 'b', file: 'a.md:12' }]);
  assert.throws(() => get(ctx, { ids: ['c'], fields: ['Blokcs'] }), /Unknown field or link type "Blokcs"; known: .*Blocked by/, 'a misspelled field fails');
  assert.throws(() => find(ctx, { type: 'X' }), /Unknown task type "X"; known: T, N/);
  assert.throws(() => find(ctx, { where: { nope: 1 } }), /Unknown property "nope"/);
  assert.deepEqual(find(ctx, { where: { bad: 1 } }).tasks, [{ id: 'needle' }], 'undeclared properties tasks carry are known');
  assert.throws(() => check(ctx, { file: 'nope.md' }), /Unknown file "nope.md"/);
  assert.deepEqual(get(ctx, { ids: ['c'], fields: ['type', 'title'] }), [{ id: 'c', type: 'T', title: 'C' }]);
  assert.equal(get(ctx, { ids: ['a'] })[0].description, 'Has a needle here.');
  assert.equal(check(ctx, { id: 'needle' }), 'a.md:24: warning: [N] does not declare property "bad"');
  assert.equal(check(ctx, { file: 'g/h.md' }), 'No diagnostics');
  assert.equal(formatText(ctx), 'Subtask/Parent link any two tasks.\n\n# [T] t\n- done: boolean, role done\n- effort: number, role effort\n- s: string\nBlocks: T (reverse: Blocked by)\n\n# [N] note');
  const f = await Plandown.open(folder({ 'plandown-format.md': '# [*] all\n    done: boolean\n\n# [A] a\n    p:\n      type: number\n      enum: [1, 2]\n      description: P\n\nRel:\n- [A] Rel\n- [B] Back\n\n# [B] b\n\nBack:\n- [A] Rel\n' }));
  assert.equal(formatText(f.ctx), 'Subtask/Parent link any two tasks.\n\n# [*]\n- done: boolean, role done\n\n# [A] a\n- p: number, one of 1, 2: P\nRel: A (reverse: Rel); B (reverse: Back)\n\n# [B] b\nBack: A (reverse: Rel)', 'shared properties once, targets grouped by reverse');
});

test('mcp tools: write results report new diagnostics only, stale edits retry, read-only drops writes', async () => {
  const d = folder({ 'a.md': '# [Task] A\n    oops: 1\n\n## [Task] B\n' });
  const pd = await Plandown.open(d);
  assert.deepEqual(await run(pd, 'update', { id: 'a', props: { effort: 1 } }), 'OK', 'the old warning is not repeated');
  assert.match(await run(pd, 'link', { from: 'b', type: 'Nope', to: 'a' }).catch(e => e.message), /^\[Task\] has no link type "Nope"; it has Subtask, Parent$/);
  assert.deepEqual(await run(pd, 'update', { id: 'b', old: '# [Task] B', new: '# [Task] B\n    bad: x' }),
    { diagnostics: ['a.md:6: warning: [Task] does not declare property "bad"'] });
  assert.deepEqual(await run(pd, 'update', { ids: ['a', 'nope', 'b'], props: { effort: 2 } }), { nope: { error: 'No task nope' } }, 'ids continue past failures');
  assert.equal(pd.db.tasks['[Task] B'].props.effort, 2);
  await assert.rejects(run(pd, 'update', { id: 'a', ids: ['b'] }), /Give "id" or "ids"/);
  assert.deepEqual(await run(pd, 'delete', { id: 'a' }), { removed: ['a', 'b'] });

  // Changed on disk after the load: refused, reloaded and planned again
  await run(pd, 'create', { type: 'Task', title: 'X' });
  writeFileSync(join(d, 'a.md'), '# [Task] X\nNote\n');
  assert.deepEqual(await run(pd, 'track', { id: 'x', action: 'log', hours: 2 }), 'OK');
  assert.equal(read(d, 'a.md'), '# [Task] X\n    spent: 2\n\nNote\n');
  await assert.rejects(run(pd, 'move', { id: 'x' }), /Give parent/);
  await assert.rejects(run(pd, 'track', { id: 'x', action: 'start', hours: 1 }), /"hours" goes with "log"/);
  await assert.rejects(run(pd, 'track', { id: '[Task] X', action: 'start' }), /No task \[Task\] X/, 'full forms are not ids');

  // A taken title is numbered apart, and links are written with the id
  assert.equal((await run(pd, 'create', { type: 'Task', title: 'x', parent: 'x' })).id, 'x-2');
  assert.equal(await run(pd, 'link', { from: 'x-2', type: 'Subtask', to: 'x' }), 'OK');
  assert.ok(read(d, 'a.md').endsWith('## [Task] x\n    id: x-2\n\n- #x [Task] X\n'));

  // Batch: in order, later ops see earlier ones; stops at the first error
  assert.deepEqual(await run(pd, 'batch', { ops: [{ tool: 'create', type: 'Task', title: 'Y' }, { tool: 'link', from: 'y', type: 'Subtask', to: 'x' }, { tool: 'find' }, { tool: 'delete', id: 'y' }] }),
    [{ id: 'y' }, 'OK', { error: 'Unknown write tool find' }]);
  assert.equal(await run(pd, 'batch', { ops: [{ tool: 'track', id: 'y', action: 'log', hours: 1 }] }), 'OK');

  assert.deepEqual(tools(pd, { readOnly: true }).map(t => t.name), ['find', 'outline', 'get', 'check', 'format', 'focus', 'open']);
  assert.equal(tools(pd).length, 16);
});

test('host sockets: the most recently active host answers; leftovers are removed; no host is an error', async () => {
  process.env.XDG_RUNTIME_DIR = mkdtempSync(join(tmpdir(), 'plandown-run-'));
  const d = folder({ 'a.md': '# [Task] A\n' }), pd = await Plandown.open(d);
  await assert.rejects(run(pd, 'focus', {}), /No VSCode window/);

  // A leftover of a crashed host (refuses connections) and two live hosts, one in another process
  const sockets = join(process.env.XDG_RUNTIME_DIR, 'plandown'), hash = createHash('sha256').update(realpathSync(d)).digest('hex').slice(0, 16);
  const opened: unknown[] = [];
  const own = await hostSocket(d, { focus: () => ({ selection: [{ id: '[Task] A' }, { path: 'a' }], at: 1 }), open: t => { opened.push(t); } });
  writeFileSync(join(sockets, `${hash}-1`), '');
  const child = fork(fileURLToPath(new URL('./host-child.js', import.meta.url)), [d]);
  await new Promise(ok => child.once('message', ok));
  try {
    assert.deepEqual(await run(pd, 'focus', {}), { selection: [{ id: '[Task] B' }] }, 'the child was active later');
    assert.ok(!existsSync(join(sockets, `${hash}-1`)), 'leftover removed');
    child.kill();
    await new Promise(ok => child.once('exit', ok));
    assert.deepEqual(await run(pd, 'focus', {}), { selection: [{ id: 'a' }, { path: 'a' }] }, 'hosts answer with task ids, agents get short ones');
    assert.equal(await run(pd, 'open', { target: { id: 'a' }, pin: true }), 'Opened');
    assert.deepEqual(opened, [{ id: '[Task] A' }]);
    await assert.rejects(run(pd, 'open', { target: { id: 'a', path: 'b' } }), /must be one of/);
  } finally { child.kill(); own.close(); }
  await new Promise(ok => setTimeout(ok, 50));
  assert.deepEqual(readdirSync(sockets).filter(n => n.startsWith(hash)), [], 'close removes the socket file');
});

test('browser focus: the page reports its view and picked rows; unknown shapes are dropped', async () => {
  const s = await serve(await Plandown.open(folder({ 'a.md': '# [Task] A\n' })), 0);
  try {
    const post = (body: unknown, header = true) => fetch(s.url + 'api/focus', { method: 'POST', headers: header ? { 'x-plandown': '1' } : {}, body: JSON.stringify(body) });
    assert.equal((await post({ selection: [] }, false)).status, 403);
    assert.equal(s.focus(), undefined);
    const before = Date.now();
    await post({ view: { id: '[Task] A', x: 1 }, selection: [{ id: '[Task] A' }, { path: 'work' }, { view: 'graph' }, 'x', null] });
    const f = s.focus()!;
    assert.deepEqual({ ...f, at: 0 }, { view: { id: '[Task] A' }, selection: [{ id: '[Task] A' }, { path: 'work' }], at: 0 });
    assert.ok(f.at >= before);
  } finally { s.close(); }
});
