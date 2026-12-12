import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('Explorer file actions validate paths, avoid collisions, and restore deleted items', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'commonroom-fs-'));
  const project = path.join(temp, 'project');
  await fs.mkdir(project);
  await fs.writeFile(path.join(project, 'baseline.txt'), 'before\n');
  const config = path.join(temp, 'projects.json');
  const stateDir = path.join(temp, 'state');
  await fs.mkdir(stateDir);
  await fs.writeFile(config, JSON.stringify({ projects: [{ id: 'fs-test', name: 'FS test', directory: project }] }));
  const port = await new Promise((resolve, reject) => { const server = net.createServer(); server.once('error', reject); server.listen(0, '127.0.0.1', () => { const value = server.address().port; server.close(() => resolve(value)); }); });
  const child = spawn(process.execPath, [path.join(root, 'server.mjs')], {
    cwd: root, env: { ...process.env, PORT: String(port), NODE_ENV: 'production', LOCAL_DEV_DASHBOARD_CONFIG: config, COMMONROOM_STATE_PATH: path.join(stateDir, 'state.json') }, stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  const request = async (action, pathValue, extra = {}) => {
    const response = await fetch(`${base}/api/fs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: 'fs-test', action, path: pathValue, ...extra }) });
    return { status: response.status, data: await response.json() };
  };
  try {
    let ready = false;
    for (let attempt = 0; attempt < 50; attempt++) {
      try { const response = await fetch(`${base}/api/projects`); ready = response.ok; if (ready) break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(ready, 'server started');
    await fetch(`${base}/api/tree?project=fs-test`);
    await fs.writeFile(path.join(project, 'baseline.txt'), 'after\n');
    await fetch(`${base}/api/tree?project=fs-test`);
    const beforeUndo = await (await fetch(`${base}/api/review/diff?project=fs-test&path=baseline.txt`)).json();
    assert.deepEqual(beforeUndo.hunks[0].removed, ['before']);
    const deletedBaseline = await request('delete', 'baseline.txt');
    assert.equal(deletedBaseline.status, 200);
    assert.equal((await request('restore', '', { trashId: deletedBaseline.data.trashId })).status, 200);
    const afterUndo = await (await fetch(`${base}/api/review/diff?project=fs-test&path=baseline.txt`)).json();
    assert.deepEqual(afterUndo.hunks, beforeUndo.hunks);
    assert.equal((await request('create-directory', 'src')).status, 201);
    assert.equal((await request('create-file', 'src/a.ts')).status, 201);
    assert.equal((await request('create-file', 'src/a.ts')).status, 409);
    assert.equal((await request('create-file', '../escape.ts')).status, 400);
    assert.equal((await request('create-file', 'src/../escape.ts')).status, 400);
    assert.equal((await request('rename', 'src/a.ts', { newPath: 'src/b.ts' })).status, 200);
    assert.equal((await fs.readFile(path.join(project, 'src/b.ts'), 'utf8')), '');
    await fs.writeFile(path.join(project, 'src/occupied.ts'), 'keep me');
    assert.equal((await request('rename', 'src/b.ts', { newPath: 'src/occupied.ts' })).status, 409);
    assert.equal((await fs.readFile(path.join(project, 'src/occupied.ts'), 'utf8')), 'keep me');
    await fs.rename(stateDir, `${stateDir}-saved`);
    await fs.writeFile(stateDir, 'blocked');
    assert.equal((await request('delete', 'src/b.ts')).status, 500);
    assert.equal((await fs.readFile(path.join(project, 'src/b.ts'), 'utf8')), '');
    await fs.unlink(stateDir);
    await fs.rename(`${stateDir}-saved`, stateDir);
    const removed = await request('delete', 'src/b.ts');
    assert.equal(removed.status, 200);
    await assert.rejects(fs.stat(path.join(project, 'src/b.ts')));
    await fs.writeFile(path.join(project, 'src/b.ts'), 'replacement');
    assert.equal((await request('restore', '', { trashId: removed.data.trashId })).status, 409);
    assert.equal((await fs.readFile(path.join(project, 'src/b.ts'), 'utf8')), 'replacement');
    await fs.unlink(path.join(project, 'src/b.ts'));
    assert.equal((await request('restore', '', { trashId: removed.data.trashId })).status, 200);
    assert.equal((await fs.readFile(path.join(project, 'src/b.ts'), 'utf8')), '');
    assert.equal((await request('rename', 'src', { newPath: 'code' })).status, 200);
    assert.equal((await fs.readFile(path.join(project, 'code/b.ts'), 'utf8')), '');
    const nodes = (await (await fetch(`${base}/api/tree?project=fs-test`)).json()).tree;
    assert.deepEqual(nodes.map(item => item.name), ['code', 'baseline.txt']);
  } finally {
    child.kill();
    await fs.rm(temp, { recursive: true, force: true });
  }
});
