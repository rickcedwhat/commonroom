import test from 'node:test';
import assert from 'node:assert/strict';
import { folderChain, visibleParents } from '../src/explorer.js';

test('folder paths keep duplicate names, spaces and punctuation scoped to their ancestors', () => {
  assert.deepEqual(folderChain('src'), ['src']);
  assert.deepEqual(folderChain('src/a #1/src'), ['src', 'src/a #1', 'src/a #1/src']);
});

test('breadcrumbs reserve the overflow control and retain nearest folders first', () => {
  assert.equal(visibleParents([], 40, 30), 0);
  assert.equal(visibleParents([60, 75, 50], 185, 30), 0);
  assert.equal(visibleParents([60, 75, 50], 155, 30), 1);
  assert.equal(visibleParents([60, 75, 50], 80, 30), 2);
  assert.equal(visibleParents([60, 75, 50], 79, 30), 3);
});
