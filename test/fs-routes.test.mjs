import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const execFileAsync = promisify(execFile);

test('directory move refuses an externally created empty destination', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'commonroom-directory-race-'));
  try {
    const source = path.join(temp, 'source');
    const destination = path.join(temp, 'destination');
    await fs.mkdir(source);
    await fs.writeFile(path.join(source, 'owner.txt'), 'source');
    await fs.mkdir(destination);
    const original = await fs.stat(destination);
    await assert.rejects(execFileAsync('python3', [path.join(root, 'bin/rename-no-replace.py'), source, destination]), { code: 17 });
    assert.equal((await fs.stat(destination)).ino, original.ino);
    assert.equal(await fs.readFile(path.join(source, 'owner.txt'), 'utf8'), 'source');
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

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
    await fs.mkdir(path.join(project, 'nested'));
    const preview = await request('trash-preview', 'nested');
    assert.equal(preview.data.directory, true);
    await fs.writeFile(path.join(project, 'nested', 'new.txt'), 'later');
    assert.equal((await request('delete', 'nested', { revision: preview.data.revision })).status, 409);
    assert.equal(await fs.readFile(path.join(project, 'nested', 'new.txt'), 'utf8'), 'later');
    if (process.platform !== 'win32' && process.getuid() !== 0) {
      const locked = path.join(project, 'nested', 'node_modules');
      await fs.mkdir(locked);
      await fs.chmod(locked, 0);
      try {
        const partial = await request('trash-preview', 'nested');
        assert.equal(partial.status, 200);
        assert.equal(partial.data.restricted, 1);
        await fs.writeFile(path.join(project, 'nested', 'sibling.txt'), 'new');
        assert.equal((await request('delete', 'nested', { revision: partial.data.revision })).status, 409);
        const retry = await request('trash-preview', 'nested');
        const moved = await request('delete', 'nested', { revision: retry.data.revision });
        assert.equal(moved.status, 200);
        assert.equal((await request('restore', '', { trashId: moved.data.trashId })).status, 200);
      } finally { await fs.chmod(locked, 0o700); }
      const readable = await request('trash-preview', 'nested');
      assert.equal(readable.data.restricted, 0);
      await fs.chmod(locked, 0);
      try {
        assert.equal((await request('delete', 'nested', { revision: readable.data.revision })).status, 409);
      } finally { await fs.chmod(locked, 0o700); }
    }
    const updated = await request('trash-preview', 'nested');
    assert.equal((await request('delete', 'nested', { revision: updated.data.revision })).status, 200);
    const filePreview = await request('trash-preview', 'baseline.txt');
    const deletedBaseline = await request('delete', 'baseline.txt', { revision: filePreview.data.revision });
    assert.equal(deletedBaseline.status, 200);
    const [restoredBaseline, overlappingScan] = await Promise.all([
      request('restore', '', { trashId: deletedBaseline.data.trashId }),
      fetch(`${base}/api/tree?project=fs-test`),
    ]);
    assert.equal(restoredBaseline.status, 200);
    assert.equal(overlappingScan.status, 200);
    const afterUndo = await (await fetch(`${base}/api/review/diff?project=fs-test&path=baseline.txt`)).json();
    assert.deepEqual(afterUndo.hunks, beforeUndo.hunks);
    const events = (await (await fetch(`${base}/api/events?project=fs-test`)).json()).events;
    assert.ok(!events.some(event => event.path === 'baseline.txt' && event.actor === 'Unknown' && event.changeType === 'create'));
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
    await fs.mkdir(path.join(project, 'race-a'));
    await fs.mkdir(path.join(project, 'race-b'));
    await fs.writeFile(path.join(project, 'race-a', 'owner.txt'), 'a');
    await fs.writeFile(path.join(project, 'race-b', 'owner.txt'), 'b');
    const races = await Promise.all([
      request('rename', 'race-a', { newPath: 'winner' }),
      request('rename', 'race-b', { newPath: 'winner' }),
    ]);
    assert.deepEqual(races.map(result => result.status).sort(), [200, 409]);
    const winner = await fs.readFile(path.join(project, 'winner', 'owner.txt'), 'utf8');
    assert.ok(winner === 'a' || winner === 'b');
    assert.equal(await fs.readFile(path.join(project, winner === 'a' ? 'race-b' : 'race-a', 'owner.txt'), 'utf8'), winner === 'a' ? 'b' : 'a');
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l1sAAAAASUVORK5CYII=', 'base64');
    await fs.writeFile(path.join(project, 'preview.png'), png);
    const imageInfo = await fetch(`${base}/api/media/info?project=fs-test&path=preview.png`);
    assert.equal(imageInfo.status, 200);
    assert.equal((await imageInfo.json()).mime, 'image/png');
    const image = await fetch(`${base}/api/media?project=fs-test&path=preview.png`);
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.equal(image.headers.get('x-content-type-options'), 'nosniff');
    assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
    assert.equal((await fetch(`${base}/api/file?project=fs-test&path=preview.png`)).status, 415);
    await fs.writeFile(path.join(project, 'not-an-image.png'), 'plain text');
    assert.equal((await fetch(`${base}/api/media/info?project=fs-test&path=not-an-image.png`)).status, 415);
    await fs.writeFile(path.join(project, 'large.png'), Buffer.alloc(20_000_001));
    assert.equal((await fetch(`${base}/api/media/info?project=fs-test&path=large.png`)).status, 413);
    assert.equal((await fetch(`${base}/api/media/info?project=fs-test&path=../preview.png`)).status, 400);
    await fs.symlink(path.join(project, 'preview.png'), path.join(project, 'linked.png'));
    assert.equal((await fetch(`${base}/api/media/info?project=fs-test&path=linked.png`)).status, 400);
    const nodes = (await (await fetch(`${base}/api/tree?project=fs-test`)).json()).tree;
    assert.deepEqual(nodes.map(item => item.name), ['code', winner === 'a' ? 'race-b' : 'race-a', 'winner', 'baseline.txt', 'large.png', 'not-an-image.png', 'preview.png']);
  } finally {
    child.kill();
    await fs.rm(temp, { recursive: true, force: true });
  }
});
