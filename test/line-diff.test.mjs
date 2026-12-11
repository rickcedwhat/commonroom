import test from 'node:test';
import assert from 'node:assert/strict';
import { lineDiff } from '../lib/line-diff.mjs';

test('shows added lines at their new location', () => {
  assert.deepEqual(lineDiff('a\nc', 'a\nb\nc'), [{ oldStart: 2, oldLines: 0, newStart: 2, newLines: 1, removed: [] }]);
});

test('retains removed text and anchors it before the next line', () => {
  assert.deepEqual(lineDiff('a\nb\nc', 'a\nc'), [{ oldStart: 2, oldLines: 1, newStart: 2, newLines: 0, removed: ['b'] }]);
});

test('keeps separated changes as separate hunks', () => {
  assert.deepEqual(lineDiff('a\nb\nc\nd', 'a\nB\nc\nD').map(hunk => hunk.newStart), [2, 4]);
});

test('a new file marks its first line as added', () => {
  assert.deepEqual(lineDiff('', 'first\nsecond'), [{ oldStart: 1, oldLines: 0, newStart: 1, newLines: 2, removed: [] }]);
});

test('large ambiguous regions do not claim unchanged lines changed', () => {
  const middle = Array.from({ length: 1500 }, (_, index) => `line ${index}`).join('\n');
  assert.equal(lineDiff(`old\n${middle}\nold end`, `new\n${middle}\nnew end`), null);
  assert.deepEqual(lineDiff(`old\n${middle}`, `new\n${middle.replace('line 750', 'changed 750')}`).map(hunk => hunk.newStart), [1, 752]);
});
