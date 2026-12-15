import test from 'node:test';
import assert from 'node:assert/strict';
import { bulkTargets, tabParents } from '../src/tabs.js';

test('bulk close respects order and protects pinned, busy and unsaved tabs', () => {
  const left = {}, target = {}, right = {};
  const tabs = [left, target, { pinned: true }, { writing: true }, { conflict: true },
    { loadPromise: Promise.resolve() }, { model: { getValue: () => 'new' }, savedContent: 'old' }, right];
  assert.deepEqual(bulkTargets(tabs, target, 'right'), [right]);
  assert.deepEqual(bulkTargets(tabs, target, 'others'), [left, right]);
  assert.deepEqual(bulkTargets(tabs, target, 'all'), [left, target, right]);
  assert.deepEqual(bulkTargets(tabs, tabs[2], 'all'), [left, target, right]);
  assert.deepEqual(bulkTargets(tabs, {}, 'others'), []);
});

test('duplicate names use the shortest unique directory suffix, including root and media', () => {
  const labels = (...paths) => tabParents(paths.map(path => ({ path })));
  assert.deepEqual(labels('file.ts', 'src/file.ts', 'lib/test.ts'), ['.', 'src', '']);
  assert.deepEqual(labels('a/img/x.png', 'b/img/x.png', 'img/x.png', 'c/x.png'),
    ['a/img', 'b/img', './img', 'c']);
  assert.deepEqual(labels('screens/login/boxes.json', 'screens/signup/boxes.json'), ['login', 'signup']);
  assert.deepEqual(labels('screens/signup/boxes.json'), ['']);
});
