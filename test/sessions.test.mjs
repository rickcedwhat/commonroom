import test from 'node:test';
import assert from 'node:assert/strict';
import { StateStore } from '../lib/state.mjs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { projectSessions, reportFile } from '../lib/sessions.mjs';

test('working intent expires before a stale session and a fresh report revives it', async () => {
  const project = { id: 'p', checkout: 'one', directory: process.cwd() };
  const startedAt = '2026-12-01T12:00:00Z';
  const session = { id: 'a', projectId: 'p', checkout: 'one', agent: 'Codex', startedAt,
    intent: { path: 'README.md', at: startedAt } };
  const rows = minutes => projectSessions(project, [session, { ...session, checkout: 'two' },
    { ...session, projectId: 'other' }, { ...session, endedAt: startedAt }], Date.parse(startedAt) + minutes * 60_000);
  assert.equal((await rows(1)).length, 1);
  assert.equal((await rows(1))[0].intent, 'README.md');
  assert.equal((await rows(5))[0].intent, null);
  assert.equal((await rows(29))[0].stale, false);
  assert.equal((await rows(30))[0].stale, true);
  for (let i = 0; i < 22; i++) reportFile(session, i + '.ts', '2026-12-01T12:31:00Z');
  reportFile(session, '4.ts', '2026-12-01T12:32:00Z');
  const [active] = await rows(33);
  assert.equal(active.stale, false);
  assert.equal(active.files[0].path, '4.ts');
  assert.equal(new Set(active.files.map(file => file.path)).size, 20);
  assert.equal(active.files.length, 20);
});

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'commonroom-session-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

test('a failed atomic intent update is invisible during save and after unrelated writes', async t => {
  const store = new StateStore(path.join(await fixture(t), 'state.json'));
  await store.update(state => state.sessions.push({ intent: null }));
  const save = store.save;
  store.save = async () => {
    assert.equal(store.state.sessions[0].intent, null);
    throw Error('disk full');
  };
  await assert.rejects(store.updateAtomic(state => { state.sessions[0].intent = { path: 'a' }; }), /disk full/);
  store.save = save;
  await store.update(state => state.events.push({ kind: 'context' }));
  const restarted = new StateStore(store.file);
  await restarted.load();
  assert.equal(restarted.state.sessions[0].intent, null);
});

test('loading older writes follows rename history once, including directories and reused names', async t => {
  const store = new StateStore(path.join(await fixture(t), 'state.json'));
  const checkout = 'checkout', at = '2026-12-01T12:00:00Z';
  const rename = (id, beforeHash, afterHash) => ({
    checkout, id, changeType: 'rename', beforeHash, afterHash, createdAt: '2026-12-01T12:01:00Z',
  });
  await store.update(state => {
    state.sessions.push({ checkout, intent: { path: 'old/a', at }, files: [{ path: './old/a', at }] });
    state.events.push(rename('one', 'old', 'new'), rename('two', 'new/a', 'b'));
  });
  await store.load();
  const session = store.state.sessions[0];
  assert.equal(session.files[0].path, 'b');
  assert.equal(session.intent.path, 'b');
  reportFile(session, 'old/a', at);
  await store.save();
  await store.load();
  assert.deepEqual(store.state.sessions[0].files.map(f => f.path), ['old/a', 'b']);
});

test('a legacy path beyond a symlink does not hide a different session’s reports', async t => {
  const directory = await fixture(t);
  execFileSync('git', ['init', '-q', directory]);
  await fs.mkdir(path.join(directory, 'src'));
  await fs.symlink('src', path.join(directory, 'alias'));
  const project = { id: 'p', directory, checkout: 'one' };
  const agent = (id, file) => ({ id, projectId: 'p', checkout: 'one', startedAt: new Date().toISOString(),
    agent: id, files: [{ path: file }] });
  const [good, bad] = await projectSessions(project, [agent('bad', 'alias/a'), agent('good', 'src/a')]);
  assert.equal(good.files[0].path, 'src/a');
  assert.equal(good.pathsUnavailable, false);
  assert.equal(bad.pathsUnavailable, true);
  assert.deepEqual(bad.files, []);
});
