import test from 'node:test';
import assert from 'node:assert/strict';
import { changedLines, digest, recordEdit } from '../lib/core.mjs';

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

test('changed line range reports the edited region', () => {
  assert.deepEqual(changedLines('a\nb\nc', 'a\nB\nc'), { startLine: 2, endLine: 2 });
});
