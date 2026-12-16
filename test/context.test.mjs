import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { StateStore } from '../lib/state.mjs';
import { changeContext, readContext } from '../lib/context.mjs';

const project = { id: 'demo', checkout: 'original' };
const content = { title: 'Build', text: 'Use npm' };

test('legacy guidance stays active, concurrent edits serialize and history survives restart', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'commonroom-context-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  const original = { ...content, id: 'old', author: 'Helper', chatId: 'original', createdAt: '2025-01-01T00:00:00Z' };
  await fs.writeFile(file, JSON.stringify({ contexts: { demo: [original] } }));
  const store = new StateStore(file);
  await store.load();
  const current = () => readContext(store.state, project).notes;
  const [legacy] = current();
  assert.equal(legacy.status, 'active');
  const write = (target, action, text) => store.updateAtomic(state =>
    changeContext(state, project, { ...content, text, revision: target.revision }, target.id, action));
  const results = await Promise.allSettled([write(legacy, 'edit', 'Use pnpm'), write(legacy, 'supersede', 'stale')]);
  assert.equal(results[0].status, 'fulfilled');
  assert.equal(results[1].reason.status, 409);
  assert.equal(current().length, 1);
  const [edited] = current();
  assert.equal(edited.text, 'Use pnpm');
  assert.equal(edited.history, undefined);
  assert.equal(edited.author, 'Helper');
  assert.equal(edited.editedBy, 'Cedrick');
  const { note } = await write(edited, 'supersede', 'Use yarn');
  assert.deepEqual(current(), [note]);
  await write(note, 'archive');
  const restarted = new StateStore(file);
  await restarted.load();
  assert.deepEqual(readContext(restarted.state, project).notes, []);
  const [old, successor] = readContext(restarted.state, project, true).notes;
  assert.deepEqual(old.history, [legacy]);
  assert.equal(old.replacedBy, successor.id);
  assert.equal(successor.supersedes, legacy.id);
  assert.equal(successor.status, 'archived');
  assert.equal(old.status, 'superseded');
  assert.ok(old.closedAt && successor.closedAt && old.editedAt);
  await assert.rejects(write(old, 'edit', 'revive'), { status: 409 });
  assert.equal(restarted.state.events.length, 3);
});

test('ownership, revisions, sessions and size limits are checked before changing guidance', () => {
  const state = { contexts: {}, sessions: [], events: [] };
  const other = { ...project, checkout: 'different' };
  const { note } = changeContext(state, project, content);
  const input = { ...content, revision: note.revision };
  const initial = structuredClone(state);
  assert.deepEqual(readContext(state, other, true).notes, []);
  assert.throws(() => changeContext(state, other, input, note.id, 'archive'), { status: 404 });
  for (const bad of [{ title: 'a'.repeat(161) }, { text: 'x'.repeat(5001) }, { text: ' ' },
    { title: 1 }, { revision: null }]) {
    assert.throws(() => changeContext(state, project, { ...input, ...bad }, note.id, 'supersede'), { status: 400 });
  }
  assert.throws(() => changeContext(state, project, { ...input, sessionId: 'bad' }, note.id, 'edit'), { status: 403 });
  assert.deepEqual(state, initial);
});

test('a checkout-scoped legacy note uses the same revision for reading, writing and history', () => {
  const stored = { ...content, id: 'legacy', author: 'Helper', checkout: project.checkout };
  const state = { contexts: { demo: [stored] }, sessions: [], events: [] };
  const [note] = readContext(state, project).notes;
  assert.equal(note.checkout, undefined);
  changeContext(state, project, { ...content, revision: note.revision, text: 'Updated' }, note.id, 'edit');
  assert.deepEqual(readContext(state, project, true).notes[0].history, [note]);
});
