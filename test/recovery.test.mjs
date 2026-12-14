import test from 'node:test';
import assert from 'node:assert/strict';
import { mergePlan, mergeResult } from '../lib/merge.mjs';
import { recoveryDialog } from '../src/recovery.js';
import { draftStore } from '../src/drafts.js';

test('independent edits survive adjacent replacements and a second disk change', () => {
  const disk = 'agent\nsecond\nc\n';
  const plan = mergePlan('a\nb\nc\n', 'mine\nb\nc\n', disk);
  const conflicts = plan.filter(p => !Array.isArray(p));
  assert.equal(conflicts.length, 1);
  assert.throws(() => mergeResult(plan));
  conflicts[0].choice = 'mine';
  assert.equal(mergeResult(plan), 'mine\nsecond\nc\n');
  const retry = mergePlan(disk, 'manual\nsecond\nc\n', 'agent\nsecond\nthird\n');
  assert.equal(mergeResult(retry), 'manual\nsecond\nthird\n');
});

test('resolve competing insertions separately from edit versus delete', () => {
  const plan = mergePlan('one\ntwo\nthree', 'insert\none\ntwo', 'other\none\ntwo\nchanged');
  const conflicts = plan.filter(p => !Array.isArray(p));
  assert.equal(conflicts.length, 2);
  conflicts[0].choice = 'disk';
  conflicts[1].choice = 'mine';
  assert.equal(mergeResult(plan), 'other\none\ntwo');
});

test('identical edits appear once and empty files can be recovered', () => {
  assert.equal(mergeResult(mergePlan('a\nb', 'x\na\nb', 'x\na\nB')), 'x\na\nB');
  assert.equal(mergeResult(mergePlan('', 'new', '')), 'new');
  assert.equal(mergeResult(mergePlan('abc', '', 'abc')), '');
});

function memory() {
  const entries = new Map();
  return { get length() { return entries.size; }, key: i => [...entries.keys()][i],
    getItem: key => entries.get(key), setItem: (key, value) => entries.set(key, value),
    removeItem: key => entries.delete(key) };
}

test('capture newer typing and undo during a write, then clear only a saved buffer', () => {
  const storage = memory();
  const drafts = draftStore(() => storage, 'a', assert.fail);
  const reload = draftStore(() => storage, 'b', assert.fail);
  let text = 'one';
  const tab = { path: 'file', model: { getValue: () => text }, savedContent: 'base', hash: '0' };
  drafts.capture('p', tab);
  tab.writing = true;
  text = 'base';
  drafts.capture('p', tab);
  const [undo] = reload.list('p');
  const plan = mergePlan(undo.base, undo.content, 'one', undo);
  assert.throws(() => mergeResult(plan));
  plan[0].choice = 'mine';
  assert.equal(mergeResult(plan), 'base');
  assert.equal(mergeResult(mergePlan('base', 'base', 'one')), 'one');
  text = 'two';
  drafts.capture('p', tab);
  Object.assign(tab, { savedContent: 'one', hash: '1', writing: false });
  drafts.capture('p', tab);
  const [item] = reload.list('p');
  assert.deepEqual([item.base, item.content, item.hash], ['one', 'two', '1']);
  tab.savedContent = text;
  drafts.capture('p', tab);
  assert.deepEqual(reload.list('p'), []);
});

test('isolate projects and windows and refuse a stale discard', () => {
  const storage = memory();
  const [a,b,c] = ['a','b','c'].map(id => draftStore(() => storage, id, assert.fail));
  const draft = { project: 'p', path: 'file', base: '', content: 'first' };
  a.save(draft);
  const [old] = c.list('p');
  b.save({ ...draft, content: 'second' });
  a.save({ ...draft, project: 'q' });
  a.save({ ...draft, content: 'newer' });
  assert.equal(c.discard(old), false);
  assert.deepEqual(c.list('p').map(d => d.content).sort(), ['newer', 'second']);
  assert.equal(c.list('q').length, 1);
  assert.equal(c.discard(c.list('q')[0]), true);
  assert.equal(c.list('p').length, 2);
});

test('reports storage failure to the editor', () => {
  let failed = false;
  const drafts = draftStore(() => { throw new Error('Storage disabled'); }, 'owner', () => { failed = true; });
  assert.equal(drafts.save({ project: 'p', path: 'file' }), false);
  assert.ok(failed);
});

test('late comparison reads cannot replace a newer edited result or reopen a cancelled list', async t => {
  const elements = new Map();
  function element() {
    return {
      setAttribute() {},
      children: [], append(...nodes) { this.children.push(...nodes); },
      replaceChildren() { this.children = []; },
      querySelector(selector) {
        if (!elements.has(selector)) elements.set(selector, element());
        return elements.get(selector);
      },
      showModal() { this.open = true; },
      close() { this.open = false; this.onclose(); },
    };
  }
  globalThis.document = { createElement: element, body: element() };
  t.after(() => { delete globalThis.document; });
  let change, disposed = 0;
  const monaco = { editor: {
    createDiffEditor: () => ({ setModel() {}, updateOptions() {}, dispose() { disposed++; } }),
    createModel: () => ({ onDidChangeContent(fn) { change = fn; }, getValue: () => 'manual', dispose() {}, isDisposed: () => disposed > 0 }),
  } };
  const old = { path: 'a', base: '', content: 'first' };
  const newer = { path: 'b', base: '', content: 'second' };
  const actions = [];
  let resolveOld, rejectOld;
  const recovery = recoveryDialog({
    monaco, language: () => 'plaintext',
    read: item => item === old ? new Promise((resolve, reject) => { resolveOld = resolve; rejectOld = reject; }) : { content: '', hash: 'b' },
    remember(item) { actions.push('backup ' + item.path); return true; },
    forget(item) { actions.push('clear ' + item.path); },
    write(item) { actions.push('save ' + item.path); return { hash: 'saved' }; },
    applied() {},
  });
  const first = recovery.compare(old);
  recovery.list([newer]);
  await elements.get('section').children[0].children.at(-1).onclick();
  change();
  resolveOld({ content: '', hash: 'a' });
  await first;
  assert.equal(disposed, 0);
  assert.equal(elements.get('h2').textContent, 'b');
  await elements.get('footer').children.at(-1).onclick();
  assert.deepEqual(actions, ['backup b', 'save b', 'clear b']);

  const late = recovery.compare(old);
  recovery.list([newer]);
  elements.get('[data-cancel]').onclick();
  rejectOld(Object.assign(new Error('Gone'), { status: 404 }));
  await late;
  assert.equal(recovery.open, false);
});
