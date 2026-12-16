import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sharingScope } from '../lib/agent-links.mjs';
import { digest } from '../lib/core.mjs';
import { reviewBase } from '../lib/state.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('legacy review baselines require a matching checkout and before revision', () => {
  const state = { reviewBases: { demo: { 'a.ts': 'before' } } };
  const project = { id: 'demo', checkout: 'local' };
  const first = { checkout: 'local', revisions: [digest('before')] };
  assert.equal(reviewBase(state, project, 'a.ts', first), 'before');
  assert.equal(reviewBase(state, project, 'a.ts', { ...first, checkout: 'other' }), null);
  assert.equal(reviewBase(state, project, 'a.ts', { ...first, revisions: [digest('other')] }), null);
  assert.equal(reviewBase(state, project, 'a.ts', undefined), null);
});

test('file review and merged edits invalidate stale bulk reviews without losing baselines', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'commonroom-review-items-'));
  const project = path.join(temp, 'project');
  await fs.mkdir(project);
  await fs.writeFile(path.join(project, 'a.ts'), 'a2\n');
  await fs.writeFile(path.join(project, 'b.ts'), 'b2\n');
  const config = path.join(temp, 'projects.json');
  const statePath = path.join(temp, 'state.json');
  await fs.writeFile(config, JSON.stringify({ projects: [{ id: 'review-items', name: 'Review items', directory: project }] }));
  const checkout = sharingScope({ id: 'review-items' }, await fs.realpath(project));
  const edit = (id, file, before, after) => ({ id, kind: 'edit', projectId: 'review-items', path: file, actor: 'Agent', source: 'agent', beforeHash: digest(before), afterHash: digest(after), changeType: 'edit', startLine: 1, createdAt: new Date().toISOString() });
  await fs.writeFile(statePath, JSON.stringify({
    events: [edit('a1', 'a.ts', 'a0\n', 'a1\n'), edit('a2', 'a.ts', 'a1\n', 'a2\n'), edit('b1', 'b.ts', 'b1\n', 'b2\n'), ...Array.from({ length: 110 }, (_, i) => ({ ...edit(`ui-${i}`, 'filler.txt', '', ''), source: 'ui' }))],
    summaries: [{ id: 'old-summary', projectId: 'review-items', eventIds: ['a1', 'b1'], path: 'a.ts', paths: ['a.ts', 'b.ts'], title: 'Old work', description: 'Two files', actor: 'Agent', createdAt: new Date().toISOString() }],
    snapshots: { 'review-items:a.ts': { checkout, hash: digest('a2\n'), content: 'a2\n' }, 'review-items:b.ts': { checkout, hash: digest('b2\n'), content: 'b2\n' } },
    reviewBases: { 'review-items': { 'a.ts': { checkout, content: 'a0\n' }, 'b.ts': { checkout, content: 'b1\n' } } },
    scannedProjects: { 'review-items': true }, seenPaths: { 'review-items': { 'a.ts': 'seen', 'b.ts': 'seen' } },
  }));
  const port = await new Promise((resolve, reject) => { const server = net.createServer(); server.once('error', reject); server.listen(0, '127.0.0.1', () => { const value = server.address().port; server.close(() => resolve(value)); }); });
  const child = spawn(process.execPath, [path.join(root, 'server.mjs')], { cwd: root, env: { ...process.env, PORT: String(port), NODE_ENV: 'production', LOCAL_DEV_DASHBOARD_CONFIG: config, COMMONROOM_STATE_PATH: statePath }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  const get = async route => (await (await fetch(`${base}${route}?project=review-items`)).json());
  const post = async (route, body) => { const response = await fetch(`${base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: 'review-items', ...body }) }); return { status: response.status, data: await response.json() }; };
  try {
    let ready = false;
    for (let attempt = 0; attempt < 50; attempt++) {
      try { ready = (await fetch(`${base}/api/projects`)).ok; if (ready) break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(ready, 'server started');
    const snapshot = pending => ({ versions: Object.fromEntries(pending.map(e => [e.id, e.afterHash])) });
    // Same project ID and identical live text must not carry an earlier checkout's removed text.
    const other = path.join(temp, 'replacement');
    await fs.mkdir(other);
    await fs.writeFile(path.join(other, 'a.ts'), 'a2\n');
    const register = directory => fs.writeFile(config, JSON.stringify({ projects: [{ id: 'review-items', directory }] }));
    const fileDiff = async () => (await fetch(base + '/api/review/diff?project=review-items&path=a.ts')).json();
    const source = await fileDiff();
    assert.deepEqual(source.hunks[0].removed, ['a0']);
    await register(other);
    assert.equal((await fileDiff()).available, false);
    assert.deepEqual((await fileDiff()).hunks, []);
    assert.equal((await post('/api/review/threads', { path: 'a.ts', reviewCheckout: source.checkout,
      text: 'Removed a0', anchor: { line: 1, kind: 'line', revision: source.currentHash } })).status, 409);
    assert.deepEqual((await get('/api/agent/context')).openThreads, []);
    await register(project);
    const initial = snapshot((await get('/api/review')).pending);
    assert.deepEqual((await get('/api/review')).counts['a.ts'], { added: 1, removed: 1 });
    assert.equal((await post('/api/reveal', { path: 'a.ts' })).status, 403);
    const invalid = await fetch(base + '/api/reveal', { method: 'POST', headers: { Origin: base, 'X-Commonroom': 'reveal', 'Content-Type': 'application/json' }, body: JSON.stringify({ project: 'review-items', path: '../projects.json' }) });
    assert.equal(invalid.status, 400);
    const activity = await get('/api/events');
    assert.ok(!activity.events.some(item => item.id === 'a1'));
    assert.deepEqual(activity.summaries[0].events.map(item => item.id), ['a1', 'b1']);
    assert.deepEqual((await get('/api/review')).pending.map(item => item.id), ['a1', 'a2', 'b1']);
    assert.equal((await post('/api/review/items', { eventIds: ['a1'], versions: { a1: digest('a1\n') } })).status, 409);
    assert.equal((await post('/api/review/items', { eventIds: ['a1', 'a2'], versions: { a1: digest('a1\n'), a2: 'stale' } })).status, 409);
    assert.equal((await post('/api/review/items', { eventIds: ['a1', 'a2'], versions: { a1: digest('a1\n'), a2: digest('a2\n') } })).status, 201);
    assert.deepEqual((await get('/api/review')).pending.map(item => item.id), ['b1']);
    assert.equal((await post('/api/review', initial)).status, 409);
    const latest = (await get('/api/events')).events[0];
    assert.equal(latest.path, 'a.ts');
    const beforeNewFileEdit = snapshot((await get('/api/review')).pending);
    assert.deepEqual((await (await fetch(`${base}/api/review/diff?project=review-items&path=a.ts`)).json()).hunks, []);
    assert.equal((await post('/api/review/items', { eventIds: ['a1'], versions: { a1: digest('a1\n') } })).status, 409);
    await fs.writeFile(path.join(project, 'a.ts'), 'a3\n');
    await get('/api/tree');
    assert.equal((await post('/api/review/undo', { id: latest.id })).status, 409);
    const pending = (await get('/api/review')).pending;
    assert.deepEqual(pending.map(item => item.path), ['b.ts', 'a.ts']);
    assert.equal((await post('/api/review', beforeNewFileEdit)).status, 409);
    assert.equal((await post('/api/review', {})).status, 400);
    await fs.writeFile(path.join(project, 'a.ts'), 'a4\n');
    await get('/api/tree');
    const merged = (await get('/api/review')).pending;
    assert.deepEqual(merged.map(e => e.id), pending.map(e => e.id));
    assert.notEqual(merged[1].afterHash, pending[1].afterHash);
    assert.equal((await post('/api/review', snapshot(pending))).status, 409);
    assert.deepEqual((await get('/api/review')).pending, merged);
    const diff = await (await fetch(`${base}/api/review/diff?project=review-items&path=a.ts`)).json();
    assert.deepEqual(diff.hunks[0].removed, ['a2']);
    const retry = await post('/api/review', snapshot(merged));
    assert.equal(retry.status, 201);
    assert.equal((await get('/api/review')).checkpoint.id, retry.data.checkpoint.id);
    assert.ok((await get('/api/events')).events.some(e => e.id === merged[1].id));
    assert.equal((await get('/api/review')).pendingCount, 0);
    assert.equal((await post('/api/review/undo', { id: retry.data.checkpoint.id })).status, 200);
    assert.deepEqual((await get('/api/review')).pending, merged);
    assert.equal((await post('/api/review', snapshot(merged))).status, 201);
    await fs.writeFile(path.join(project, 'a.ts'), 'a5\n');
    await fs.writeFile(path.join(project, 'b.ts'), 'b3\n');
    await get('/api/tree');
    const next = (await get('/api/review')).pending;
    assert.equal(next.length, 2);
    assert.equal((await post('/api/review/items', { eventIds: next.map(e => e.id), ...snapshot(next) })).status, 201);
    assert.equal((await get('/api/review')).pendingCount, 0);
    const id = (await get('/api/events')).events[0].id;
    assert.equal((await post('/api/review/undo', { id })).status, 200);
    assert.deepEqual((await get('/api/review')).pending, next);
    assert.equal((await post('/api/review/undo', { id })).status, 409);
  } finally {
    child.kill();
    await fs.rm(temp, { recursive: true, force: true });
  }
});
