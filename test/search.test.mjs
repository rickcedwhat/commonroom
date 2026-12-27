import test from 'node:test';
import assert from 'node:assert/strict';
import { searchProject } from '../lib/search.mjs';

const tree = [{ path: 'src', children: [{ path: 'src/test.ts' }, { path: 'src/contest.ts' }] },
  { path: 'test.ts' }, { path: 'test.ts.old' }, { path: 'tests/helper.ts' }];
test('Quick Open ranks exact basenames before prefix, substring and folder hits', async () => {
  const search = async q => (await searchProject(tree, 'files', q, async () => '')).results.map(r => r.path);
  assert.deepEqual(await search('TEST.ts'), ['test.ts', 'src/test.ts', 'test.ts.old', 'src/contest.ts', 'tests/helper.ts']);
  assert.deepEqual(await search('srctst'), ['src/test.ts', 'src/contest.ts']);
  assert.deepEqual(await search('tests/h'), ['tests/helper.ts']);
});
test('literal search preserves UTF-16 columns, casing and line endings', async () => {
  const { results } = await searchProject(tree, 'text', '[a]', async path =>
    path === 'test.ts' ? 'first\r\n😀[A] [a]\rlast [a]' : undefined);
  assert.deepEqual(results.map(r => [r.line, r.column, r.match]), [[2,3,'[A]'],[2,7,'[a]'],[3,6,'[a]']]);
  assert.equal(results[0].before, '😀');
  assert.equal(results[1].after, '');
});
test('search bounds snippets and results and stops on cancellation', async () => {
  const { results, truncated } = await searchProject(tree, 'text', '.', async () => '.'.repeat(9000));
  assert.ok(truncated);
  assert.equal(results.length, 200);
  assert.ok(results.every(r => r.before.length + r.after.length < 112));
  let reads = 0;
  await searchProject(tree, 'text', 'abc', async () => { reads++; return ''; }, () => reads > 0);
  assert.equal(reads, 1);
});

test('cancelling a directory walk stops before the next subtree and ignore filtering', async t => {
  const { default: fs } = await import('node:fs/promises');
  const { projectTree } = await import('../lib/project-tree.mjs');
  const controller = new AbortController();
  const visited = [];
  t.mock.method(fs, 'readdir', async dir => {
    visited.push(dir);
    if (visited.length === 1) return ['a', 'b'].map(name => ({
      name, isDirectory: () => true, isSymbolicLink: () => false,
    }));
    controller.abort();
    return [];
  });
  await assert.rejects(projectTree({ directory: '/fixture' }, controller.signal), { name: 'AbortError' });
  assert.deepEqual(visited, ['/fixture', '/fixture/a']);
});
