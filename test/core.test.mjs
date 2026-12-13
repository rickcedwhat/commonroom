import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { changedLines, digest, recordEdit, pendingReviewEvents } from '../lib/core.mjs';
import { StateStore } from '../lib/state.mjs';

test('immediate undo removes the activity', () => {
  const events = [];
  const base = { projectId: 'p', path: 'src/a.ts', actor: 'Cedrick', source: 'ui', sessionId: null };
  recordEdit(events, { ...base, beforeHash: digest('a'), afterHash: digest('b') }, 1000);
  recordEdit(events, { ...base, beforeHash: digest('b'), afterHash: digest('a') }, 2000);
  assert.equal(events.length, 0);
});

test('an intervening activity keeps edit and undo separate', () => {
  const events = [];
  const base = { projectId: 'p', path: 'src/a.ts', actor: 'Cedrick', source: 'ui', sessionId: null };
  recordEdit(events, { ...base, beforeHash: digest('a'), afterHash: digest('b') }, 1000);
  events.push({ id: 'comment', kind: 'thread', createdAt: new Date(1500).toISOString() });
  recordEdit(events, { ...base, beforeHash: digest('b'), afterHash: digest('a') }, 2000);
  assert.equal(events.length, 3);
});

test('consecutive saves form one activity and preserve original hash', () => {
  const events = [];
  const base = { projectId: 'p', path: 'src/a.ts', actor: 'Cedrick', source: 'ui', sessionId: null };
  recordEdit(events, { ...base, beforeHash: digest('a'), afterHash: digest('b') }, 1000);
  recordEdit(events, { ...base, beforeHash: digest('b'), afterHash: digest('c') }, 5000);
  assert.equal(events.length, 1);
  assert.equal(events[0].count, 2);
  assert.equal(events[0].beforeHash, digest('a'));
  assert.equal(events[0].afterHash, digest('c'));
});

test('merged edits retain the full changed line range', () => {
  const events = [];
  const base = { projectId: 'p', path: 'src/a.ts', actor: 'Agent', source: 'agent', sessionId: 's' };
  recordEdit(events, { ...base, beforeHash: 'a', afterHash: 'b', startLine: 8, endLine: 9 }, 1000);
  recordEdit(events, { ...base, beforeHash: 'b', afterHash: 'c', startLine: 3, endLine: 4 }, 2000);
  assert.deepEqual([events[0].startLine, events[0].endLine], [3, 9]);
});

test('changed line range reports the edited region', () => {
  assert.deepEqual(changedLines('a\nb\nc', 'a\nB\nc'), { startLine: 2, endLine: 2, oldEndLine: 2, newEndLine: 2 });
});

test('merged range follows earlier lines after an insertion above them', () => {
  const before = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n');
  const first = before.replace('line 8', 'changed line 8');
  const second = `new one\nnew two\n${first}`;
  const events = [];
  const base = { projectId: 'p', path: 'a.ts', actor: 'Agent', source: 'agent', sessionId: 's' };
  recordEdit(events, { ...base, beforeHash: digest(before), afterHash: digest(first), ...changedLines(before, first) }, 1000);
  recordEdit(events, { ...base, beforeHash: digest(first), afterHash: digest(second), ...changedLines(first, second) }, 2000);
  assert.equal(events[0].startLine, 1);
  assert.equal(events[0].endLine, 10);
});

test('review queue includes agent and unknown changes, excluding UI edits', () => {
  const events = [
    { id: 'a', kind: 'edit', source: 'agent' },
    { id: 'checkpoint', kind: 'review' },
    { id: 'b', kind: 'edit', source: 'ui' },
    { id: 'c', kind: 'edit', source: 'external' },
    { id: 'd', kind: 'edit', source: 'agent' },
  ];
  assert.deepEqual(pendingReviewEvents(events, 'checkpoint').map(e => e.id), ['c', 'd']);
});

test('first read is a baseline; a discovered new path is a creation', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'commonroom-test-'));
  try {
    const store = new StateStore(path.join(directory, 'state.json'));
    await store.observe('p', 'existing.ts', 'old');
    assert.equal(store.state.events.length, 0);
    await store.observe('p', 'existing.ts', 'changed');
    await store.observe('p', 'new.ts', 'new', 'Unknown', null, true);
    assert.deepEqual(store.state.events.map(e => e.changeType), ['edit', 'create']);
    assert.deepEqual(store.state.events.map(e => e.startLine), [1, 1]);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('pending review selection reaches past a bounded history page', () => {
  const events = [{ id: 'unknown', kind: 'edit', source: 'external' }];
  for (let i = 0; i < 101; i++) events.push({ id: `ui-${i}`, kind: 'edit', source: 'ui' });
  assert.deepEqual(pendingReviewEvents(events, null).map(e => e.id), ['unknown']);
});

test('first external edit freezes prior text and immediate undo clears it', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'commonroom-review-'));
  try {
    const store = new StateStore(path.join(directory, 'state.json'));
    await store.observe('p', 'a.ts', 'original');
    await store.observe('p', 'a.ts', 'changed');
    assert.equal(store.state.reviewBases.p['a.ts'], 'original');
    await store.observe('p', 'a.ts', 'original');
    assert.equal(store.state.reviewBases.p['a.ts'], undefined);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('review baseline survives a state reload', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'commonroom-review-'));
  try {
    const file = path.join(directory, 'state.json');
    const first = new StateStore(file);
    await first.observe('p', 'a.ts', 'before');
    await first.observe('p', 'a.ts', 'after');
    const reloaded = new StateStore(file);
    await reloaded.load();
    assert.equal(reloaded.state.reviewBases.p['a.ts'], 'before');
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('legacy pending edits remain unavailable after snapshot hydration', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'commonroom-review-'));
  try {
    const file = path.join(directory, 'state.json');
    await fs.writeFile(file, JSON.stringify({ snapshots: { 'p:a.ts': { hash: digest('changed') } }, events: [{ id: 'pending', kind: 'edit', projectId: 'p', path: 'a.ts', source: 'external' }] }));
    const store = new StateStore(file);
    await store.load();
    await store.observe('p', 'a.ts', 'changed');
    await store.observe('p', 'a.ts', 'later');
    assert.equal(store.state.reviewBases.p['a.ts'], null);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test('batch observation writes once and ignores unchanged reads', async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'commonroom-review-'));
  try {
    const file = path.join(directory, 'state.json'), store = new StateStore(file);
    await store.observeMany('p', [{ relative: 'a.ts', content: 'a' }, { relative: 'b.ts', content: 'b' }]);
    const before = (await fs.stat(file)).mtimeMs;
    await store.observe('p', 'a.ts', 'a');
    assert.equal((await fs.stat(file)).mtimeMs, before);
  } finally { await fs.rm(directory, { recursive: true, force: true }); }
});
