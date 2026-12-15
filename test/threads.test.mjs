import test from 'node:test';
import assert from 'node:assert/strict';
import { StateStore } from '../lib/state.mjs';
import { makeAnchor } from '../lib/anchors.mjs';
import { digest, changedLines } from '../lib/core.mjs';
import { pendingRequest, threadStatus, threadViews, panelDrafts } from '../src/threads.js';

async function fixture(content, input) {
  const store = new StateStore();
  store.save = async () => {};
  await store.observe('demo', 'a', content);
  const anchor = makeAnchor(input, content, digest(content));
  store.state.threads.push({ projectId: 'demo', path: 'a', anchor });
  return { store, anchor };
}

test('ranges follow a UI insertion and an external edit inside the range', async () => {
  const text = 'before\nfirst\nlast\nafter';
  const { store, anchor } = await fixture(text, { kind: 'range', line: 2, endLine: 3 });
  const edited = 'heading\n' + text;
  await store.userEdit('demo', 'a', text, edited, changedLines(text, edited));
  assert.deepEqual([anchor.line, anchor.endLine], [3, 4]);
  const external = edited.replace('last', 'middle\nlast');
  await store.observeMany('demo', [{ relative: 'a', content: external }]);
  assert.deepEqual([anchor.line, anchor.endLine, anchor.revision, anchor.uncertain], [3, 5, digest(external), false]);
  assert.equal(anchor.snippet, 'first\nlast');
});

test('duplicate lines require distinct context and deleted targets stay uncertain', async () => {
  const { store, anchor } = await fixture('a\nx\nb\nx\nc', { kind: 'line', line: 2 });
  await store.observe('demo', 'a', 'intro\na\nx\nb\nx\nc');
  assert.equal(anchor.line, 3);
  await store.observe('demo', 'a', 'intro\na\nb\nx\nc');
  assert.equal(anchor.uncertain, true);
  await store.observe('demo', 'a', 'x');
  assert.equal(anchor.uncertain, true);
  assert.equal(anchor.snippet, 'x');
});

test('a declaration follows its unique name but never an ambiguous match', async () => {
  const { store, anchor } = await fixture('const ready = true;\nrun()', { kind: 'symbol', symbol: 'ready', line: 2 });
  assert.equal(anchor.line, 1);
  await store.observe('demo', 'a', 'run()\nconst ready = false;', 'Codex');
  assert.equal(anchor.line, 2);
  await store.observe('demo', 'a', 'const ready = true;\nconst ready = false;');
  assert.equal(anchor.uncertain, true);
  await store.observe('demo', 'a', 'const readyAgain = 1;');
  assert.equal(anchor.uncertain, true);
});

test('a human follow-up is not an agent answer and resolution wins over replies', () => {
  const thread = { status: 'open', messages: [{ author: 'Cedrick' }, { author: 'Cedrick' }] };
  assert.equal(threadStatus(thread), 'Question');
  thread.messages.push({ author: 'Codex' });
  assert.equal(threadStatus(thread), 'Answered');
  thread.status = 'resolved';
  assert.equal(threadStatus(thread), 'Resolved');
});

test('agent questions need attention until a human replies or resolves', () => {
  const thread = { status: 'open', messages: [{ source: 'agent' }] };
  assert.equal(threadStatus(thread), 'Needs you');
  thread.messages.push({ source: 'ui' });
  assert.equal(threadStatus(thread), 'Answered');
  thread.messages.push({ source: 'agent' });
  assert.equal(threadStatus(thread), 'Answered');
  thread.messages.push({ source: 'agent', requestReply: true });
  assert.equal(threadStatus(thread), 'Needs you');
  thread.status = 'resolved';
  assert.equal(threadStatus(thread), 'Resolved');
});

test('the project inbox separates pending decisions from unread messages across files', () => {
  const threads = ['a', 'b', 'c'].map(path => ({ path, status: 'open', messages: [{ source: 'agent' }] }));
  const unread = t => t.path === 'c';
  assert.equal(threadViews(threads, null, unread).needs.length, 3);
  assert.deepEqual(threadViews(threads, 'b', unread).needs, [threads[1]]);
  for (const thread of threads) thread.messages.push({ source: 'ui' }, { source: 'agent' });
  assert.deepEqual(threadViews(threads, null, unread).needs, []);
  assert.deepEqual(threadViews(threads, null, unread).unread, [threads[2]]);
  threads[1].messages.push({ source: 'agent', requestReply: true }, { source: 'agent' });
  assert.deepEqual(threadViews(threads, null, unread).needs, [threads[1]]);
  threads[1].status = 'resolved';
  assert.deepEqual(threadViews(threads, null, unread).needs, []);
  assert.deepEqual(threadViews(threads, null, unread).resolved, [threads[1]]);
});

test('panel drafts isolate targets and only clear the submitted snapshot', () => {
  const drafts = panelDrafts();
  drafts.set('p/reply/1', { text: 'first' });
  drafts.set('p/reply/2', { text: 'second' });
  drafts.set('q/context', { title: 'note', text: 'body' });
  const sent = drafts.get('p/reply/1');
  drafts.set('p/reply/1', { text: 'newer' });
  assert.equal(drafts.clear('p/reply/1', sent), false);
  assert.equal(drafts.get('p/reply/1').text, 'newer');
  assert.equal(drafts.clear('p/reply/2', drafts.get('p/reply/2')), true);
  assert.equal(drafts.get('p/reply/2'), undefined);
  assert.deepEqual(drafts.get('q/context'), { title: 'note', text: 'body' });
});

test('a remaining agent reply only requests a decision explicitly after the opener is deleted', () => {
  const thread = { openingDeleted: true, status: 'open', messages: [{ source: 'agent' }] };
  assert.equal(pendingRequest(thread), null);
  thread.messages[0].requestReply = true;
  assert.equal(pendingRequest(thread), thread.messages[0]);
});
