import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ignoredPaths } from '../lib/git-ignore.mjs';
import { StateStore } from '../lib/state.mjs';
import { historicalFile, retain, recordText } from '../lib/history.mjs';
import { activityComparison, gitComparison, choices } from '../lib/comparisons.mjs';

async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'commonroom-compare-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('reviewed history survives restart, interleaving and eviction without changing review state', async t => {
  const path = join(await temp(t), 'state.json');
  const store = new StateStore(path);
  const agent = (value, session) => store.observe('p', 'file', value, 'Codex', session);
  await agent('A', 'one');
  await agent('B', 'one');
  await agent('C', 'two');
  await store.userEdit('p', 'file', 'C', 'D');
  await agent('E', 'one');
  await agent('F', 'one');
  const { events } = store.state;
  assert.equal(events.length, 4);
  await store.update(state => {
    state.checkpoints.p = { id: events.at(-1).id };
    state.reviewBases.p = { other: 'active' };
    state.summaries.push({ eventIds: events.map(e => e.id) });
  });
  const loaded = new StateStore(path);
  await loaded.load();
  const state = loaded.state;
  const unchanged = JSON.stringify(state);
  const result = activityComparison(state, state.events, 'session', 'one');
  assert.deepEqual(result.files.map(f => [f.before, f.after]), [['A', 'B'], ['D', 'F']]);
  assert.equal(JSON.stringify(state), unchanged);
  assert.equal(Object.keys(state.revisions['project:p']).length, 5);
  retain(state, 'p', ['ZZ'], 2);
  assert.match(activityComparison(state, state.events, 'edit', events[0].id).files[0].reason, /expired/);
  assert.equal(state.reviewBases.p.other, 'active');
  assert.match(historicalFile(state, { path: 'file' }).reason, /not recorded/);
});

test('immediate undo removes the edit, and file operations preserve their own endpoints', async t => {
  const store = new StateStore(join(await temp(t), 'state.json'));
  await store.userEdit('p', 'a', 'before', 'after');
  await store.userEdit('p', 'a', 'after', 'before');
  const { state } = store;
  assert.equal(state.events.length, 0);
  const edit = { projectId: 'p', path: 'a', actor: 'Cedrick', source: 'ui' };
  recordText(state, { ...edit, changeType: 'create', beforeHash: null, afterHash: 'x' }, undefined, 'hello');
  recordText(state, { ...edit, changeType: 'rename', path: 'b', beforeHash: 'a', afterHash: 'b' }, 'hello', 'hello');
  recordText(state, { ...edit, changeType: 'delete', path: 'b', beforeHash: 'file', afterHash: null }, 'hello');
  const files = state.events.map(event => historicalFile(state, { ...event, path: 'c' }));
  assert.deepEqual(files.map(f => [f.previousPath, f.path, f.before, f.after, f.currentPath]), [
    [undefined, 'a', '', 'hello', 'c'], ['a', 'b', 'hello', 'hello', 'c'], [undefined, 'b', 'hello', '', 'c'],
  ]);
});

test('Git comparisons handle roots, both merge parents, renames and a dirty workspace read-only', async t => {
  const dir = await temp(t);
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.com',
    '-c', 'commit.gpgsign=false', ...args], { cwd: dir, encoding: 'utf8' }).trim();
  const write = (name, text) => writeFile(join(dir, name), text);
  const compare = (mode, id, parent) => gitComparison(dir, mode, id, parent, new Set(), name => readFile(join(dir, name), 'utf8'));
  assert.equal((await choices(dir, [], [])).branches, undefined);
  git('init', '-q', '-b', 'main');
  await write('old', 'one\n');
  git('add', '.'); git('commit', '-qm', 'initial');
  const root = git('rev-parse', 'HEAD');
  const initial = await compare('commit', root);
  assert.equal(initial.from, 'Empty tree');
  assert.equal(initial.files[0].added, 1);
  assert.equal(initial.files[0].after, 'one\n');
  git('switch', '-qc', 'topic');
  await rename(join(dir, 'old'), join(dir, 'new name'));
  git('add', '-A'); git('commit', '-qm', 'rename');
  const topic = git('rev-parse', 'HEAD');
  git('switch', '-q', 'main');
  await write('other', 'two\n');
  git('add', '.'); git('commit', '-qm', 'second');
  const main = git('rev-parse', 'HEAD');
  git('merge', '-q', '--no-edit', 'topic');
  const merge = git('rev-parse', 'HEAD');
  await write('other', 'dirty\n');
  await write('untracked', 'three\n');
  await rm(join(dir, 'new name'));
  const status = () => git('status', '--porcelain=v1', '-b');
  const before = status();
  assert.deepEqual((await choices(dir, [], [])).commits.find(c => c.id === merge).parents, [main, topic]);
  const renamed = (await compare('commit', merge, main)).files[0];
  assert.deepEqual([renamed.previousPath, renamed.path, renamed.after], ['old', 'new name', 'one\n']);
  assert.equal((await compare('commit', merge, topic)).files[0].after, 'two\n');
  await assert.rejects(compare('commit', merge, root));
  git('update-ref', 'refs/remotes/origin/main', merge);
  assert.ok((await choices(dir, [], [])).branches.some(b => b.id === 'refs/remotes/origin/main'));
  const dirty = await compare('branch', 'refs/heads/main');
  assert.deepEqual((await compare('branch', 'refs/remotes/origin/main')).files, dirty.files);
  assert.deepEqual(dirty.files.map(f => [f.path, f.added, f.removed, f.after]), [
    ['new name', 0, 1, ''], ['other', 1, 1, 'dirty\n'], ['untracked', 1, 0, 'three\n'],
  ]);
  await assert.rejects(compare('branch', 'refs/heads/gone'));
  assert.equal(status(), before);

  git('rm', '-qf', 'other');
  await write('other', 'two\nextra\n');
  const replacements = async () => (await compare('branch', 'refs/heads/main')).files.filter(f => f.path === 'other');
  const changed = await replacements();
  assert.deepEqual(changed.map(f => [f.change, f.before, f.after, f.added, f.removed]), [
    ['edit', 'two\n', 'two\nextra\n', 1, 0],
  ]);
  await write('other', 'two\n');
  assert.deepEqual(await replacements(), []);
  await rm(join(dir, 'other'));
  assert.equal((await replacements())[0].change, 'delete');
  await write('.gitignore', 'other\nold\n');
  assert.deepEqual(await replacements(), []);
  assert.deepEqual((await compare('commit', root)).files, []);
  assert.deepEqual((await compare('commit', merge, main)).files, []);
});

test('lifecycle markers never coalesce, and inconsistent legacy endpoints are unavailable', async t => {
  const store = new StateStore(join(await temp(t), 'state.json'));
  const state = store.state;
  const edit = { projectId: 'p', path: 'file', actor: 'Cedrick', source: 'ui' };
  recordText(state, { ...edit, changeType: 'rename', beforeHash: 'old', afterHash: 'file' }, 'one', 'one');
  recordText(state, { ...edit, changeType: 'delete', beforeHash: 'file', afterHash: null }, 'one');
  recordText(state, { ...edit, changeType: 'restore', beforeHash: null, afterHash: 'file' }, undefined, 'two');
  const [rename, deletion, restore] = state.events;
  assert.deepEqual(state.events.map(e => e.changeType), ['rename', 'delete', 'restore']);
  assert.equal(historicalFile(state, deletion).after, '');
  assert.equal(historicalFile(state, restore).after, 'two');
  const broken = historicalFile(state, { ...rename, afterHash: null });
  assert.equal(broken.path, 'file');
  assert.ok(broken.reason);
  const merged = { ...deletion, afterHash: 'file', revisions: [deletion.revisions[0], restore.revisions[1]] };
  assert.equal(historicalFile(state, merged).after, 'two');
  await store.userEdit('p', 'file', 'two', 'three');
  const stale = { ...state.events.at(-1), afterHash: 'a'.repeat(64) };
  assert.match(historicalFile(state, stale).reason, /inconsistent/);
  assert.equal(historicalFile(state, stale).after, undefined);
});

test('strict exclusions distinguish a non-Git project from a failed Git check', async t => {
  const dir = await temp(t);
  const options = { strict: true, allowNonGit: true };
  assert.deepEqual(await ignoredPaths(dir, ['a'], options), new Set());
  await writeFile(join(dir, '.git'), 'invalid git pointer');
  await assert.rejects(ignoredPaths(dir, ['a'], options), /exclusions/);
});
