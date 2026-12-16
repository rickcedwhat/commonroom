import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const execFileAsync = promisify(execFile);

test('Git-ignored generated output stays out of Explorer, Activity, and review', async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'commonroom-ignore-'));
  const project = path.join(temp, 'project');
  await fs.mkdir(project);
  await execFileAsync('git', ['init', '-q', project]);
  await fs.writeFile(path.join(project, '.gitignore'), 'test-results/\n');
  await fs.writeFile(path.join(project, 'notes.txt'), 'source\n');
  const config = path.join(temp, 'projects.json');
  const statePath = path.join(temp, 'state.json');
  await fs.writeFile(config, JSON.stringify({ projects: [{ id: 'ignore-test', name: 'Ignore test', directory: project }] }));
  const event = (id, relative) => ({ id, kind: 'edit', projectId: 'ignore-test', path: relative, actor: 'Unknown', source: 'external', beforeHash: null, afterHash: id, changeType: 'create', createdAt: new Date().toISOString() });
  await fs.writeFile(statePath, JSON.stringify({
    events: [{ ...event('ignored-directory', 'test-results'), changeType: 'delete', beforeHash: 'directory' }, event('ignored-old', 'test-results/old.txt'), event('reused-file', 'test-results'), event('visible-old', 'notes.txt')],
    summaries: [{ id: 'summary-old', projectId: 'ignore-test', path: 'test-results/old.txt', paths: ['test-results/old.txt', 'notes.txt'], eventIds: ['ignored-old', 'visible-old'], title: 'Earlier work' }],
  }));
  const port = await new Promise((resolve, reject) => { const server = net.createServer(); server.once('error', reject); server.listen(0, '127.0.0.1', () => { const value = server.address().port; server.close(() => resolve(value)); }); });
  const child = spawn(process.execPath, [path.join(root, 'server.mjs')], {
    cwd: root, env: { ...process.env, PORT: String(port), NODE_ENV: 'production', LOCAL_DEV_DASHBOARD_CONFIG: config, COMMONROOM_STATE_PATH: statePath }, stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  const get = async route => (await (await fetch(`${base}${route}?project=ignore-test`)).json());
  try {
    let ready = false;
    for (let attempt = 0; attempt < 50; attempt++) {
      try { ready = (await fetch(`${base}/api/projects`)).ok; if (ready) break; } catch {}
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.ok(ready, 'server started');
    await fs.mkdir(path.join(project, 'test-results/psv-pass'), { recursive: true });
    await fs.writeFile(path.join(project, 'test-results/.last-run.json'), '{}');
    await fs.writeFile(path.join(project, 'test-results/psv-pass/trace.zip'), 'generated');
    let tree = await get('/api/tree');
    assert.deepEqual(tree.tree.map(item => item.path), ['.gitignore', 'notes.txt']);
    let activity = await get('/api/events');
    assert.deepEqual(activity.events.map(item => item.id), ['visible-old']);
    assert.deepEqual(activity.summaries[0].paths, ['notes.txt']);
    assert.deepEqual(activity.summaries[0].eventIds, ['visible-old']);
    assert.deepEqual(activity.summaries[0].events.map(item => item.id), ['visible-old']);
    assert.equal(activity.summaries[0].path, 'notes.txt');
    assert.deepEqual((await get('/api/review')).pending.map(item => item.id), ['visible-old']);
    assert.deepEqual((await get('/api/agent/context')).recentEvents.map(item => item.id), ['visible-old']);
    await fs.rm(path.join(project, 'test-results'), { recursive: true });
    activity = await get('/api/events');
    assert.deepEqual(activity.events.filter(item => item.kind === 'edit').map(item => item.id), ['visible-old', 'reused-file']);
    const reviewedFile = await fetch(`${base}/api/review/items`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ project: 'ignore-test', eventIds: ['reused-file'], versions: { 'reused-file': 'reused-file' } }) });
    assert.equal(reviewedFile.status, 201);
    await fs.writeFile(path.join(project, 'test-results'), 'visible file\n');
    activity = await get('/api/events');
    assert.deepEqual(activity.events.filter(item => item.kind === 'edit').map(item => item.id), ['visible-old', 'reused-file']);
    await fs.writeFile(path.join(project, 'new.ts'), 'export const ready = true;\n');
    tree = await get('/api/tree');
    assert.deepEqual(tree.tree.map(item => item.path), ['.gitignore', 'new.ts', 'notes.txt', 'test-results']);
    activity = await get('/api/events');
    assert.ok(activity.events.some(item => item.path === 'new.ts' && item.actor === 'Unknown'));
    assert.ok(!activity.events.some(item => item.path?.startsWith('test-results/')));
    assert.ok(activity.events.some(item => item.id === 'reused-file'));

    const created = activity.events.find(e => e.path === 'new.ts');
    const diff = () => fetch(base + '/api/comparison?project=ignore-test&mode=edit&id=' + created.id);
    assert.equal((await (await diff()).json()).files[0].after, 'export const ready = true;\n');
    const moved = await fetch(base + '/api/fs', { method: 'POST', body: JSON.stringify({
      project: 'ignore-test', action: 'rename', path: 'new.ts', newPath: 'public.ts',
    }) });
    assert.equal(moved.status, 200);
    await fs.writeFile(path.join(project, '.gitignore'), 'new.ts\n');
    assert.equal((await diff()).status, 404);
    await fs.writeFile(path.join(project, '.gitignore'), '');
    assert.equal((await diff()).status, 200);
    const other = path.join(temp, 'other');
    await fs.mkdir(other);
    await fs.writeFile(path.join(other, 'public.ts'), 'different checkout');
    await fs.writeFile(config, JSON.stringify({ projects: [{ id: 'ignore-test', directory: other }] }));
    assert.equal((await diff()).status, 404);
    await get('/api/tree');
    assert.equal((await diff()).status, 404);
    const latest = (await get('/api/events')).events.find(e => e.path === 'public.ts');
    const result = await (await fetch(base + '/api/comparison?project=ignore-test&mode=edit&id=' + latest.id)).json();
    assert.ok(result.files[0].reason);
    assert.equal(result.files[0].before, undefined);
  } finally {
    child.kill();
    await fs.rm(temp, { recursive: true, force: true });
  }
});
