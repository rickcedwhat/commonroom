import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { digest } from '../lib/core.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('thread repair checks revisions and keeps messages, identity and resolution', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'commonroom-thread-test-'));
  const project = path.join(temp, 'project');
  await fs.mkdir(project);
  await fs.writeFile(path.join(project, 'a.ts'), 'a2\n');
  await fs.writeFile(path.join(project, 'b.ts'), 'b2\n');
  const config = path.join(temp, 'projects.json');
  const statePath = path.join(temp, 'state.json');
  await fs.writeFile(config, JSON.stringify({ projects: [{ id: 'thread-test', name: 'Review items', directory: project }] }));
  const port = await new Promise((resolve, reject) => { const server = net.createServer(); server.once('error', reject); server.listen(0, '127.0.0.1', () => { const value = server.address().port; server.close(() => resolve(value)); }); });
  // Queue a rollback before every write so handlers cannot rely on object
  // references captured before their turn. No timing assumptions or sleeps.
  const gate = path.join(temp, 'rollback.mjs');
  await fs.writeFile(gate, `
    import { StateStore } from '${new URL('../lib/state.mjs', import.meta.url).href}';
    const proto = StateStore.prototype;
    const atomic = proto.updateAtomic;
    for (const method of ['update', 'updateAtomic']) {
      const original = proto[method];
      proto[method] = function (fn) {
        atomic.call(this, () => { throw new Error('stale review'); }).catch(() => {});
        return original.call(this, fn);
      };
    }
  `);
  const child = spawn(process.execPath, ['--import', pathToFileURL(gate).href, path.join(root, 'server.mjs')], { cwd: root, env: { ...process.env, PORT: String(port), NODE_ENV: 'production', LOCAL_DEV_DASHBOARD_CONFIG: config, COMMONROOM_STATE_PATH: statePath }, stdio: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  const get = async route => (await (await fetch(`${base}${route}?project=thread-test`)).json());
  const post = async (route, body) => { const response = await fetch(`${base}${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: 'thread-test', ...body }) }); return { status: response.status, data: await response.json() }; };
  try {
    let ready = false;
    for (let attempt = 0; attempt < 50; attempt++) {
      try { ready = (await fetch(`${base}/api/projects`)).ok; if (ready) break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(ready, 'server started');
    const { data: { thread } } = await post('/api/threads', {
      path: 'a.ts', text: 'Why?', anchor: { kind: 'line', line: 1, revision: digest('a2\n') },
    });
    const route = '/api/threads/' + thread.id;
    const { data: { session } } = await post('/api/agent/session', { agent: 'Codex' });
    const reply = await post(route + '/reply', { sessionId: session.id, author: 'agent', text: 'Because.' });
    assert.equal(reply.data.thread.messages[1].source, 'agent');
    assert.deepEqual((await get('/api/threads')).threads[0].messages, reply.data.thread.messages);
    const ended = await post('/api/agent/session/' + session.id + '/end');
    assert.ok(ended.data.session.endedAt);
    const late = await post(route + '/reply', { sessionId: session.id, author: 'agent', text: 'Too late' });
    assert.equal(late.status, 403);
    const saved = JSON.parse(await fs.readFile(statePath, 'utf8'));
    assert.equal(saved.sessions[0].endedAt, ended.data.session.endedAt);
    await fs.writeFile(path.join(project, 'a.ts'), 'replacement\n');
    await get('/api/tree');
    assert.equal((await get('/api/agent/context')).openThreads[0].anchor.uncertain, true);
    await post(route + '/resolve');
    assert.deepEqual((await get('/api/agent/context')).openThreads, []);
    const repair = anchor => post(route + '/reattach', { path: 'b.ts', anchor });
    assert.equal((await repair(thread.anchor)).status, 409);
    const revision = digest('b2\n');
    assert.equal((await repair({ kind: 'range', line: 1, endLine: 3, revision })).status, 400);
    assert.equal((await get('/api/threads')).threads[0].path, 'a.ts');
    const fixed = (await repair({ kind: 'line', line: 1, revision })).data.thread;
    assert.equal(fixed.status, 'resolved');
    assert.equal(fixed.path, 'b.ts');
    assert.equal(fixed.anchor.uncertain, false);
    assert.equal(fixed.id, thread.id);
    assert.deepEqual(fixed.messages, reply.data.thread.messages);
    await post(route + '/reopen');
    assert.equal((await get('/api/agent/context')).openThreads[0].status, 'open');

    const latest = async () => (await get('/api/threads')).threads[0];
    const remove = async (scope, extra = {}) => post(route + '/delete', {
      scope, revision: (await latest()).revision, ...extra,
    });
    const old = await latest();
    assert.equal((await remove('thread', { project: 'commonroom' })).status, 404);
    assert.equal((await remove('message')).status, 400);
    assert.equal((await remove('thread', { messageId: old.messages[0].id })).status, 400);
    assert.equal((await remove('message', { messageId: 'unknown' })).status, 404);
    await post(route + '/reply', { text: 'Newer reply' });
    assert.equal((await remove('thread', { revision: old.revision })).status, 409);
    assert.equal((await remove('message', { revision: old.revision, messageId: old.messages[0].id })).status, 409);
    assert.equal((await remove('message', { messageId: old.messages[0].id })).status, 200);
    assert.deepEqual((await latest()).messages.map(m => m.text), ['Because.', 'Newer reply']);
    assert.equal((await latest()).openingDeleted, true);
    assert.equal((await get('/api/events')).events.find(e => e.kind === 'thread').messageDeleted, true);
    assert.equal((await get('/api/agent/context')).openThreads[0].messages.length, 2);
    await post(route + '/resolve');
    await remove('message', { messageId: old.messages[1].id });
    const last = await latest();
    assert.equal(last.status, 'resolved');
    assert.equal(last.messages.length, 1);
    assert.equal((await remove('message', { messageId: last.messages[0].id })).data.threadDeleted, true);
    assert.equal((await latest()), undefined);
    assert.deepEqual(JSON.parse(await fs.readFile(statePath, 'utf8')).threads, []);
    assert.equal((await post(route + '/reply', { text: 'Late' })).status, 404);
  } finally {
    child.kill();
    await fs.rm(temp, { recursive: true, force: true });
  }
});
