import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const sourcePath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/main.js');

test('an uncertain thread stays selected when an earlier file load finishes', async () => {
  const source = await fs.readFile(sourcePath, 'utf8');
  const state = { project: 'test', file: '', tabs: [], openRequestId: 0 };
  let finish;
  const pending = new Promise((_, reject) => { finish = reject; });
  const selected = [];
  const openThread = vm.runInNewContext([
    source.slice(source.indexOf('async function openFile('), source.indexOf('async function saveFile(')),
    source.slice(source.indexOf('async function openThread('), source.indexOf('function openComposer(')),
    'openThread',
  ].join('\n'), {
    state, clearTimeout, keepPath() {}, closeDrawer() {}, activeTab: () => null, renderTabs() {}, clearNotice() {}, persistTabs() {},
    api: () => pending, fileQuery: file => file, isImageFile: () => false, isUnsupportedMedia: () => false,
    showPanel: () => selected.push(state.activeThread), updateUrl() {},
    notice: message => selected.push(message),
  });
  const first = openThread({ projectId: 'test', id: 'first', path: 'a.ts', anchor: { line: 1 } });
  await openThread({ projectId: 'test', id: 'second', path: 'b.ts', anchor: { uncertain: true } });
  finish(new Error('File no longer available'));
  await first;
  assert.deepEqual(selected, ['second']);
  assert.equal(state.activeThread, 'second');
  assert.equal(state.file, '');
});

for (const outcome of ['success', 'error']) {
  test(`delayed ${outcome} file response cannot change a tab renamed while loading`, async () => {
    const source = await fs.readFile(sourcePath, 'utf8');
    const start = source.indexOf('async function openFile(');
    const end = source.indexOf('async function saveFile(', start);
    assert.ok(start >= 0 && end > start, 'openFile source is available');

    let resolveRequest, rejectRequest, createdModels = 0, notices = 0;
    const delayedResponse = new Promise((resolve, reject) => { resolveRequest = resolve; rejectRequest = reject; });
    const state = { project: 'test', file: '', tabs: [], openRequestId: 0, loading: false };
    const openFile = vm.runInNewContext(`${source.slice(start, end)}\nopenFile`, {
      state,
      closeDrawer() {}, activeTab: () => null,
      clearTimeout: () => {},
      renderTabs: () => {},
      clearNotice: () => {},
      api: () => delayedResponse,
      fileQuery: file => `project=test&path=${file}`,
      isImageFile: () => false,
      isUnsupportedMedia: () => false,
      monaco: { editor: { createModel: () => { createdModels++; return {}; } }, Uri: { parse: value => value } },
      fileLanguage: () => 'typescript',
      notice: () => { notices++; },
    });

    const pendingOpen = openFile('a.ts');
    assert.equal(state.tabs.length, 1);
    const tab = state.tabs[0];
    assert.ok(tab.loadPromise, 'file response is pending');

    // The rename invalidates pending loads before changing the path.
    state.openRequestId++;
    tab.loadPromise = null;
    tab.path = 'b.ts';
    state.loading = true; // A newer request owns the loading indicator.

    if (outcome === 'success') resolveRequest({ content: 'old content', hash: 'old hash' });
    else rejectRequest(new Error('old path no longer exists'));
    await pendingOpen;

    assert.equal(state.file, '');
    assert.equal(state.tabs.length, 1);
    assert.equal(state.tabs[0], tab);
    assert.equal(tab.path, 'b.ts');
    assert.equal(tab.model, undefined);
    assert.equal(tab.hash, undefined);
    assert.equal(tab.savedContent, undefined);
    assert.equal(createdModels, 0);
    assert.equal(notices, 0);
    assert.equal(state.loading, true);
  });
}
