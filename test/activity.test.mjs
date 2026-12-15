import test from 'node:test';
import assert from 'node:assert/strict';
import { historyEvents, summaryFiles, describe, visibleEvents } from '../src/activity.js';
import { elapsed, timestamp } from '../src/time.js';

test('relative time uses elapsed minute and day boundaries, with exact seconds available', () => {
  const now = Date.parse('2026-12-15T00:00:01Z');
  const ago = ms => new Date(now - ms).toISOString();
  const formatted = (unit, n) => new Intl.NumberFormat(undefined, { style: 'unit', unit, unitDisplay: 'narrow' }).format(n);
  for (const [age, unit, n] of [[59999, 'second', 59], [60000, 'minute', 1], [86399999, 'hour', 23], [86400000, 'day', 1]]) {
    assert.equal(elapsed(ago(age), now), formatted(unit, n));
  }
  assert.notEqual(timestamp(ago(61000)), timestamp(ago(62000)));
  assert.equal(timestamp('bad'), '');
  assert.equal(timestamp(undefined), '');
});

test('historical replies keep the recorded location even when the thread moves or disappears', () => {
  const event = { kind: 'reply', threadId: 't', path: 'old.ts', startLine: 7, actor: 'Codex' };
  const thread = { messages: [{ text: 'Why memoize?' }], path: 'moved.ts', anchor: { line: 20 } };
  assert.deepEqual(describe(event, thread), ['Why memoize?', 'Codex · old.ts · L7 · Replied']);
  assert.match(describe(event)[1], /old.ts · L7 · Thread unavailable/);
  assert.deepEqual(describe({ kind: 'review', actor: 'Cedrick', path: 'tests/a.ts' }), ['a.ts', 'Reviewed by Cedrick · tests']);
});

test('summaries can only review paths fully covered by visible members', () => {
  const edit = { kind: 'edit', id: 'one', actor: 'Codex', path: 'a.ts', afterHash: 'hash' };
  const unknown = { ...edit, actor: 'Unknown', id: 'two' };
  const summaries = [{ id: 'group', title: 'Work', actor: 'Codex', eventIds: ['one', 'two'], events: [edit, unknown] }];
  const [group, standalone] = visibleEvents([edit, unknown], summaries);
  assert.deepEqual(group.events, [edit]);
  assert.equal(standalone, unknown);
  const pending = new Map([['a.ts', [edit, unknown]]]);
  assert.deepEqual(summaryFiles(group.events, pending, true).reviewable, []);
  pending.set('a.ts', [edit]);
  assert.deepEqual(summaryFiles(group.events, pending, true).reviewable, [edit]);
  assert.deepEqual(summaryFiles(group.events, pending, false).reviewable, []);
});

test('history includes older members once and excludes pending members', () => {
  const [old, recent, pending] = ['old', 'recent', 'pending'].map(id => ({ id }));
  const summary = { eventIds: ['old', 'recent', 'pending'], events: [old, recent, pending] };
  assert.deepEqual(historyEvents([recent, pending], [pending], [summary]), [recent, old]);
  assert.deepEqual(historyEvents([pending], [pending], [summary]), []);
});

test('timestamp identity follows the owning record across updates and duplicate times', () => {
  const time = '2026-12-15T00:00:01Z';
  const id = (key, date = time) => timestamp(date, key).match(/ id="([^"]+)"/)[1];
  const keys = ['thread:a', 'message:a:b', 'message:a:c', 'review:a', 'history:a'];
  assert.equal(new Set(keys.map(key => id(key))).size, keys.length);
  assert.equal(id('thread:a'), id('thread:a', '2026-12-15T00:02:01Z'));
  assert.ok(!id('history:a"b').includes('"'));
});
