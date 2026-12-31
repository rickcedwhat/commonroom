import test from 'node:test';
import assert from 'node:assert/strict';
import { behaviorReview } from '../lib/behavior-review.mjs';

const pr = 'https://github.com/example/app/pull/42';
const base = 'a'.repeat(40);
const head = 'b'.repeat(40);
const files = [
  { filename: 'ui.ts', patch: '@@ -1 +1 @@\n-old()\n+pendingPreview()\n@@ -10 +10 @@\n-x\n+y', additions: 2, deletions: 2 },
  { filename: 'ui.test.ts', patch: '@@ -0,0 +1 @@\n+expect(pendingPreview).toBe(null)', additions: 1, deletions: 0 },
  { filename: 'icon.png', additions: 0, deletions: 0 },
];
function review(changes = files, sha = head) {
  return behaviorReview('.', { pr }, async path => {
    if (path === 'example/app/pulls/42') return { base: { sha: base }, head: { sha }, changed_files: files.length };
    assert.equal(path, 'example/app/compare/' + base + '...' + sha);
    return { files: changes, base_commit: { sha: base }, merge_base_commit: { sha: base } };
  });
}

test('immutable comparison covers source, tests, unmatched hunks and binary entries exactly once', async () => {
  const result = await review();
  assert.deepEqual(result.units.map(u => u.indexes), [[0, 2], [1], [3]]);
  assert.equal(result.hunks[2].test, true);
  assert.equal(result.units[1].ungrouped, true);
  assert.match(result.hunks[3].patch, /binary/);
  assert.equal(result.fingerprint, (await review()).fingerprint);
  assert.notEqual(result.fingerprint, (await review(files, 'c'.repeat(40))).fingerprint);
  assert.notEqual(result.fingerprint, (await review([{ ...files[0], filename: 'other' }, ...files.slice(1)])).fingerprint);
});

test('rejects foreign hosts and incomplete patches', async () => {
  let calls = 0;
  await assert.rejects(behaviorReview('.', { pr: 'https://other.invalid/example/app/pull/42' }, () => calls++));
  assert.equal(calls, 0);
  await assert.rejects(review(files.slice(1)));
  await assert.rejects(review([{ ...files[0], patch: '' }, ...files.slice(1)]));
});
