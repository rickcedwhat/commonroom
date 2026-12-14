import test from 'node:test';
import assert from 'node:assert/strict';
import { bulkTargets } from '../src/tabs.js';

test('bulk close respects order and protects pinned, busy and unsaved tabs', () => {
  const left = {}, target = {}, right = {};
  const tabs = [left, target, { pinned: true }, { writing: true }, { conflict: true },
    { loadPromise: Promise.resolve() }, { model: { getValue: () => 'new' }, savedContent: 'old' }, right];
  assert.deepEqual(bulkTargets(tabs, target, true), [right]);
  assert.deepEqual(bulkTargets(tabs, target, false), [left, right]);
  assert.deepEqual(bulkTargets(tabs, {}, false), []);
});
