import test from 'node:test';
import assert from 'node:assert/strict';
import { activityPanel, describe, visibleEvents } from '../src/activity.js';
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

test('summary controls match visible members and keep unavailable history inert', () => {
  const edit = { kind: 'edit', id: 'one', actor: 'Codex', path: 'a.ts', afterHash: 'hash' };
  const unknown = { ...edit, actor: 'Unknown', id: 'two' };
  const summaries = [{ id: 'group', title: 'Work', actor: 'Codex', eventIds: ['one', 'two'], events: [edit, unknown] }];
  const events = [{ kind: 'reply', threadId: 'gone', path: 'a.ts', id: 't' }];
  const state = { events, summaries, pending: [edit, unknown], showHistory: true, threads: [], tree: [] };
  assert.deepEqual(visibleEvents(state.pending, summaries)[0].events, [edit]);
  const render = (...keys) => activityPanel(state, new Set(keys), String);
  assert.doesNotMatch(render().split('activity-summary-files')[0], /data-review-ids/);
  assert.doesNotMatch(render(), /data-event-thread|data-activity-path|activity-chevron/);
  assert.match(render(), /aria-expanded="true"/);
  state.pending = [edit];
  assert.match(render('review:group'), /data-review-ids="one"/);
  assert.doesNotMatch(render('review:group'), /activity-summary-files/);
});

test('timestamp identity follows the owning record across updates and duplicate times', () => {
  const time = '2026-12-15T00:00:01Z';
  const id = (key, date = time) => timestamp(date, key).match(/ id="([^"]+)"/)[1];
  const keys = ['thread:a', 'message:a:b', 'message:a:c', 'review:a', 'history:a'];
  assert.equal(new Set(keys.map(key => id(key))).size, keys.length);
  assert.equal(id('thread:a'), id('thread:a', '2026-12-15T00:02:01Z'));
  assert.ok(!id('history:a"b').includes('"'));
});
