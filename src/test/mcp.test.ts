import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check, find, get, hostSocket, outline, parseMarkdown, parseTaskText, Plandown, taskText, tools } from '../index.js';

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

  // A changed title line renames: other occurrences follow, and the file merged with the task
  writeFileSync(join(d, 'e.md'), '# [T] E\nAbout E\n');
  await pd.reload();
  const r = await run(pd, 'update', { id: '[T] E', old: '# [T] E', new: '# [T] F' });
  assert.deepEqual(r, { id: '[T] F', files: ['e.md', 'F.md'], removed: ['[T] E'], diagnostics: [] });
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
  assert.deepEqual(find(ctx, { text: 'needle' }), { tasks: [{ id: '[T] A', match: 'Has a needle here.' }, { id: '[N] Needle' }], total: 2 });
  assert.deepEqual(find(ctx, { done: false }).tasks.map(t => t.id), ['[T] A', '[T] C', '[T] D', '[T] H'], 'types without the done role never match');
  assert.deepEqual(find(ctx, { where: { s: 'open' } }).tasks, [{ id: '[T] B' }]);
  assert.deepEqual(find(ctx, { under: '[T] B' }).tasks, [{ id: '[T] D' }]);
  assert.deepEqual(find(ctx, { under: 'g', type: 'T' }).tasks, [{ id: '[T] H' }]);
  assert.deepEqual(find(ctx, { limit: 1 }), { tasks: [{ id: '[T] A' }], total: 6 });
  assert.throws(() => find(ctx, { under: 'nope' }), /No task or tree path/);

  assert.equal(outline(ctx), '- a.md\n  - [T] A 0h/3h (+2)\n  - [N] Needle\n- g/\n  - [T] H', 'the tree: A and C are each other\'s subtasks, H merges with its file');
  assert.equal(outline(ctx, { under: '[T] A', depth: 3 }), '- [T] A 0h/3h\n  - [T] B ✓\n    - [T] D\n  - [T] C 0h/3h\n    - [T] A 0h/3h', 'a cycle stops at the repeated task');
  assert.equal(outline(ctx, { under: 'g', limit: 1 }), '- g/\n… 1 more rows');
  assert.equal(outline(ctx, { depth: 1 }), '- a.md (+2)\n- g/ (+1)');

  assert.deepEqual(get(ctx, { ids: ['[T] C', 'x'], fields: ['links', 'Parent', 'Blocked by', 'props'], props: ['done'] }), [
    { id: '[T] C', links: { Parent: ['[T] A'], 'Blocked by': ['[T] A'], Subtask: ['[T] A'] }, props: {} },
    { id: 'x', error: 'No task x' },
  ]);
  assert.deepEqual(get(ctx, { ids: ['[N] Needle'], fields: ['text', 'diagnostics'] }), [{ id: '[N] Needle', text: '# [N] Needle\n    bad: 1', diagnostics: ['2: warning: [N] does not declare property "bad"'] }]);
  assert.deepEqual(get(ctx, { ids: ['[T] C'], fields: ['Parent', 'id', 'Blocks'] }), [{ id: '[T] C', links: { Parent: ['[T] A'], id: [], Blocks: [] } }], 'link type names fill links only');
  assert.equal(get(ctx, { ids: ['[T] A'] })[0].description, 'Has a needle here.');
  assert.equal(check(ctx, { id: '[N] Needle' }), 'a.md:24: warning: [N] does not declare property "bad"');
  assert.equal(check(ctx, { file: 'g/h.md' }), 'No diagnostics');
});

test('mcp tools: write results report new diagnostics only, stale edits retry, read-only drops writes', async () => {
  const d = folder({ 'a.md': '# [Task] A\n    oops: 1\n\n## [Task] B\n' });
  const pd = await Plandown.open(d);
  assert.deepEqual(await run(pd, 'update', { id: '[Task] A', props: { effort: 1 } }), { id: '[Task] A', files: ['a.md'], diagnostics: [] }, 'the old warning is not repeated');
  assert.deepEqual(await run(pd, 'link', { from: '[Task] B', type: 'Nope', to: '[Task] A' }).catch(e => e.message), 'Link "Nope" of [Task] cannot target [Task]');
  assert.deepEqual(await run(pd, 'update', { id: '[Task] B', old: '# [Task] B', new: '# [Task] B\n    bad: x' }),
    { id: '[Task] B', files: ['a.md'], diagnostics: ['a.md:6: warning: [Task] does not declare property "bad"'] });
  assert.deepEqual(await run(pd, 'delete', { id: '[Task] A' }), { id: '[Task] A', files: ['a.md'], removed: ['[Task] A', '[Task] B'], diagnostics: [] });

  // Changed on disk after the load: refused, reloaded and planned again
  await run(pd, 'create', { type: 'Task', title: 'X' });
  writeFileSync(join(d, 'a.md'), '# [Task] X\nNote\n');
  assert.deepEqual(await run(pd, 'track', { id: '[Task] X', action: 'log', hours: 2 }), { id: '[Task] X', files: ['a.md'], diagnostics: [] });
  assert.equal(read(d, 'a.md'), '# [Task] X\n    spent: 2\n\nNote\n');
  await assert.rejects(run(pd, 'move', { id: '[Task] X' }), /Give parent/);
  await assert.rejects(run(pd, 'track', { id: '[Task] X', action: 'start', hours: 1 }), /"hours" goes with "log"/);

  assert.deepEqual(tools(pd, { readOnly: true }).map(t => t.name), ['find', 'outline', 'get', 'check', 'focus', 'open']);
  assert.equal(tools(pd).length, 14);
});

test('host sockets: the most recently active host answers; leftovers are removed; no host is an error', async () => {
  process.env.XDG_RUNTIME_DIR = mkdtempSync(join(tmpdir(), 'plandown-run-'));
  const d = folder({ 'a.md': '# [Task] A\n' }), pd = await Plandown.open(d);
  await assert.rejects(run(pd, 'focus', {}), /No VSCode window/);

  // A leftover of a crashed host (refuses connections) and two live hosts, one in another process
  const sockets = join(process.env.XDG_RUNTIME_DIR, 'plandown'), hash = createHash('sha256').update(realpathSync(d)).digest('hex').slice(0, 16);
  const opened: unknown[] = [];
  const own = await hostSocket(d, { focus: () => ({ selection: ['[Task] A'] }), open: t => { opened.push(t); } }, () => 1);
  writeFileSync(join(sockets, `${hash}-1`), '');
  const child = fork(fileURLToPath(new URL('./host-child.js', import.meta.url)), [d]);
  await new Promise(ok => child.once('message', ok));
  try {
    assert.deepEqual(await run(pd, 'focus', {}), { selection: ['[Task] B'] }, 'the child was active later');
    assert.ok(!existsSync(join(sockets, `${hash}-1`)), 'leftover removed');
    child.kill();
    await new Promise(ok => child.once('exit', ok));
    assert.deepEqual(await run(pd, 'focus', {}), { selection: ['[Task] A'] });
    assert.equal(await run(pd, 'open', { target: { id: '[Task] A' }, pin: true }), 'Opened');
    assert.deepEqual(opened, [{ id: '[Task] A' }]);
    await assert.rejects(run(pd, 'open', { target: { id: 'a', path: 'b' } }), /must be one of/);
  } finally { child.kill(); own.close(); }
  await new Promise(ok => setTimeout(ok, 50));
  assert.deepEqual(readdirSync(sockets).filter(n => n.startsWith(hash)), [], 'close removes the socket file');
});
